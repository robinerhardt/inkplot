// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Offline copies and sync.
 *
 * Items the app reads or writes (documents, templates, handwriting profiles, printers,
 * signatures) are also kept in this device's browser storage (IndexedDB). When the server cannot
 * be reached, reads come from those copies and changes wait there ("pending") until it is back.
 * Every copy remembers which server version (ETag) it is based on, and writes carry it
 * (If-Match), so a change made elsewhere in the meantime is never overwritten unseen: the server
 * refuses the write (412) and the conflict is resolved without losing either side.
 *
 *   - Handwriting profiles: both versions are joined (mergeProfiles: no capture is lost).
 *   - Everything else: this device's version stays, the other one is kept beside it as a copy.
 *
 * The copies can be switched off per device (Settings); then nothing is stored and changes
 * need the server, as before.
 */

export type Collection = 'documents' | 'templates' | 'profiles' | 'printers' | 'signatures';

export interface Entry {
  /** `${collection}/${id}` */
  key: string;
  collection: Collection;
  id: string;
  /** The item: the server's copy, or this device's change while one is pending; null for a delete. */
  data: unknown;
  /** The server version this copy is based on; null if the server has never had the item. */
  etag: string | null;
  /** A change on this device that the server does not have yet. */
  pending?: 'put' | 'delete';
  /** When the copy was stored or the change made (ms since 1970). */
  changedAt: number;
  /** Why the server refused the pending change last time; it is kept and tried again. */
  error?: string;
}

export interface OfflineStore {
  get(key: string): Promise<Entry | undefined>;
  set(entry: Entry): Promise<void>;
  delete(key: string): Promise<void>;
  pendingEntries(): Promise<Entry[]>;
  keys(): Promise<string[]>;
  count(): Promise<number>;
  getMeta<T>(key: string): Promise<T | undefined>;
  setMeta(key: string, value: unknown): Promise<void>;
  deleteMeta(key: string): Promise<void>;
  clear(): Promise<void>;
}

/** An error with the HTTP status of the answer; 0 when the server could not be reached. */
export interface StatusError {
  status: number;
  message: string;
}

export interface Transport {
  list(c: Collection): Promise<unknown[]>;
  get(c: Collection, id: string): Promise<{ data: unknown; etag: string | null }>;
  put(c: Collection, id: string, data: unknown, ifMatch: string | null): Promise<{ etag: string | null }>;
  remove(c: Collection, id: string, ifMatch: string | null): Promise<void>;
  putSettings(settings: unknown): Promise<unknown>;
  /** The error a read of a deleted item gives (so callers see the same as from the server). */
  notFound(c: Collection, id: string): Error;
}

export interface CollectionPolicy {
  /** The list entry for an item (as the server's list gives it). */
  summarize(item: unknown): unknown;
  idOf(item: unknown): string;
  nameOf(item: unknown): string;
  /** Join two versions changed apart; without it, the other version is kept as a copy. */
  merge?(mine: unknown, theirs: unknown): unknown;
  /** The other version under a new id and the given name. */
  copy(theirs: unknown, name: string): unknown;
}

export type SyncReport =
  /** Changed here and elsewhere: the other version is now `copyName`. */
  | { kind: 'copied'; collection: Collection; id: string; name: string; copyName: string }
  /** Changed here and elsewhere: both were joined. */
  | { kind: 'merged'; collection: Collection; id: string; name: string }
  /** Deleted here but changed elsewhere: the other version was kept. */
  | { kind: 'kept'; collection: Collection; id: string; name: string }
  /** The server refused a change made offline; it stays on this device. */
  | { kind: 'refused'; collection: Collection; id: string; name: string; message: string };

export interface OfflineStatus {
  /** Whether the last request reached the server; null before the first one. */
  reachable: boolean | null;
  /** Changes waiting for the server (including refused ones). */
  pending: number;
  /** Changes the server refused. */
  failed: number;
  syncing: boolean;
  /** Whether copies are kept on this device. */
  enabled: boolean;
}

export const isUnreachable = (e: unknown): boolean => {
  const s = (e as Partial<StatusError> | null)?.status;
  return s === 0 || s === 502 || s === 503 || s === 504;
};
const statusOf = (e: unknown): number | undefined => (e as Partial<StatusError> | null)?.status;
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Keeps everything in memory: for tests, and while copies are switched off. */
export function memoryStore(): OfflineStore {
  const items = new Map<string, Entry>();
  const meta = new Map<string, unknown>();
  const copy = <T>(v: T): T => structuredClone(v);
  return {
    get: async (k) => (items.has(k) ? copy(items.get(k)!) : undefined),
    set: async (e) => void items.set(e.key, copy(e)),
    delete: async (k) => void items.delete(k),
    pendingEntries: async () => [...items.values()].filter((e) => e.pending).map(copy),
    keys: async () => [...items.keys()],
    count: async () => items.size,
    getMeta: async <T>(k: string) => (meta.has(k) ? (copy(meta.get(k)) as T) : undefined),
    setMeta: async (k, v) => void meta.set(k, copy(v)),
    deleteMeta: async (k) => void meta.delete(k),
    clear: async () => {
      items.clear();
      meta.clear();
    },
  };
}

const DB_NAME = 'inkplot-offline';

/** The browser's IndexedDB; falls back to memory where it cannot be opened (some private modes). */
export function indexedDbStore(): OfflineStore {
  const fallback = memoryStore();
  let opened: Promise<IDBDatabase | null> | null = null;
  const db = () =>
    (opened ??= new Promise<IDBDatabase | null>((resolve) => {
      try {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          const items = req.result.createObjectStore('items', { keyPath: 'key' });
          // Only entries with a pending change have the field, so only they are in the index.
          items.createIndex('pending', 'pending');
          req.result.createObjectStore('meta');
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
        req.onblocked = () => resolve(null);
      } catch {
        resolve(null);
      }
    }));
  const run = async <T>(name: 'items' | 'meta', mode: IDBTransactionMode, f: (s: IDBObjectStore) => IDBRequest): Promise<T> => {
    const d = (await db())!;
    return new Promise<T>((resolve, reject) => {
      const tx = d.transaction(name, mode);
      const req = f(tx.objectStore(name));
      tx.oncomplete = () => resolve(req.result as T);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    });
  };
  const either =
    <A extends unknown[], R>(f: (...a: A) => Promise<R>, g: (...a: A) => Promise<R>) =>
    async (...a: A): Promise<R> =>
      (await db()) ? f(...a) : g(...a);
  return {
    get: either((k: string) => run<Entry | undefined>('items', 'readonly', (s) => s.get(k)), fallback.get),
    set: either((e: Entry) => run<void>('items', 'readwrite', (s) => s.put(e)).then(() => undefined), fallback.set),
    delete: either((k: string) => run<void>('items', 'readwrite', (s) => s.delete(k)).then(() => undefined), fallback.delete),
    pendingEntries: either(() => run<Entry[]>('items', 'readonly', (s) => s.index('pending').getAll()), fallback.pendingEntries),
    keys: either(() => run<string[]>('items', 'readonly', (s) => s.getAllKeys()), fallback.keys),
    count: either(() => run<number>('items', 'readonly', (s) => s.count()), fallback.count),
    getMeta: either(<T>(k: string) => run<T | undefined>('meta', 'readonly', (s) => s.get(k)), fallback.getMeta) as OfflineStore['getMeta'],
    setMeta: either((k: string, v: unknown) => run<void>('meta', 'readwrite', (s) => s.put(v, k)).then(() => undefined), fallback.setMeta),
    deleteMeta: either((k: string) => run<void>('meta', 'readwrite', (s) => s.delete(k)).then(() => undefined), fallback.deleteMeta),
    clear: either(async () => {
      await run('items', 'readwrite', (s) => s.clear());
      await run('meta', 'readwrite', (s) => s.clear());
    }, fallback.clear),
  };
}

const SETTINGS_KEY = 'settings-pending';

export class Offline {
  /** The server version each item had when this tab last read or wrote it. */
  private seen = new Map<string, string | null>();
  private locks = new Map<string, Promise<unknown>>();
  private running: Promise<void> | null = null;
  private status: OfflineStatus;
  private statusListeners = new Set<(s: OfflineStatus) => void>();
  private reportListeners = new Set<(r: SyncReport) => void>();
  /** Name for the copy of a version changed elsewhere; the app sets a translated one. */
  copyName: (name: string) => string = (name) => `${name} (2)`;

  constructor(
    private store: OfflineStore,
    private readonly transport: Transport,
    private readonly policies: Record<Collection, CollectionPolicy>,
    enabled = true,
    private readonly makeMemoryStore: () => OfflineStore = memoryStore,
  ) {
    this.status = { reachable: null, pending: 0, failed: 0, syncing: false, enabled };
  }

  get state(): OfflineStatus {
    return this.status;
  }

  subscribe(f: (s: OfflineStatus) => void): () => void {
    this.statusListeners.add(f);
    return () => void this.statusListeners.delete(f);
  }

  onReport(f: (r: SyncReport) => void): () => void {
    this.reportListeners.add(f);
    return () => void this.reportListeners.delete(f);
  }

  /** Keep copies on this device, or stop and remove them (only when nothing is waiting). */
  async setEnabled(on: boolean, store: () => OfflineStore): Promise<void> {
    if (on === this.status.enabled) return;
    if (!on) {
      if (this.status.pending) throw new Error('Changes are still waiting for the server.');
      await this.store.clear();
      this.store = this.makeMemoryStore();
    } else this.store = store();
    this.update({ enabled: on });
  }

  /** Remove everything kept on this device, changes not yet sent included (logging out). */
  async forget(): Promise<void> {
    await this.store.clear();
    this.seen.clear();
    await this.countPending();
  }

  /** How many items are kept on this device. */
  count(): Promise<number> {
    return this.store.count();
  }

  async list(c: Collection): Promise<unknown[]> {
    let list: unknown[] | undefined;
    try {
      list = await this.transport.list(c);
      this.reached(true);
      if (this.status.enabled) {
        await this.store.setMeta(`list/${c}`, list);
        await this.prune(c, new Set(list.map((s) => (s as { id: string }).id)));
      }
    } catch (e) {
      if (!isUnreachable(e) || !this.status.enabled) throw this.failed(e);
      this.reached(false);
      list = await this.store.getMeta<unknown[]>(`list/${c}`);
      if (!list) throw e;
    }
    const pending = (await this.store.pendingEntries()).filter((e) => e.collection === c);
    if (!pending.length) return list;
    const policy = this.policies[c];
    const byId = new Map(list.map((s) => [(s as { id: string }).id, s]));
    for (const e of pending) {
      if (e.pending === 'delete') byId.delete(e.id);
      else byId.set(e.id, policy.summarize(e.data));
    }
    return [...byId.values()];
  }

  async get(c: Collection, id: string): Promise<unknown> {
    const key = `${c}/${id}`;
    const local = await this.store.get(key);
    if (local?.pending) {
      // This device's change has not reached the server yet: it is the newest version here.
      this.seen.set(key, local.etag);
      this.syncSoon();
      if (local.pending === 'delete') throw this.transport.notFound(c, id);
      return local.data;
    }
    try {
      const { data, etag } = await this.transport.get(c, id);
      this.reached(true);
      this.seen.set(key, etag);
      if (this.status.enabled) await this.store.set({ key, collection: c, id, data, etag, changedAt: Date.now() });
      return data;
    } catch (e) {
      if (statusOf(e) === 404) {
        this.reached(true);
        this.seen.delete(key);
        await this.store.delete(key);
      } else if (isUnreachable(e) && this.status.enabled && local) {
        this.reached(false);
        this.seen.set(key, local.etag);
        return local.data;
      }
      throw this.failed(e);
    }
  }

  /** Save an item: to the server, or on this device until it is back. */
  put(c: Collection, id: string, data: unknown): Promise<void> {
    const key = `${c}/${id}`;
    return this.locked(key, async () => {
      const local = await this.store.get(key);
      const base = local?.pending ? local.etag : this.seen.has(key) ? this.seen.get(key)! : (local?.etag ?? null);
      try {
        await this.send(c, id, data, base);
      } catch (e) {
        if (!isUnreachable(e) || !this.status.enabled) throw this.failed(e);
        this.reached(false);
        await this.store.set({ key, collection: c, id, data, etag: base, pending: 'put', changedAt: Date.now() });
        await this.countPending();
      }
    });
  }

  remove(c: Collection, id: string): Promise<void> {
    const key = `${c}/${id}`;
    return this.locked(key, async () => {
      const local = await this.store.get(key);
      if (local?.pending === 'put' && local.etag === null) {
        // Made on this device and never sent: nothing to delete on the server.
        await this.store.delete(key);
        await this.countPending();
        return;
      }
      // Only a version this tab has read is a reason to refuse: the list it deleted from is current.
      const base = local?.pending ? local.etag : (this.seen.get(key) ?? null);
      try {
        await this.transport.remove(c, id, base);
        this.reached(true);
      } catch (e) {
        if (statusOf(e) === 404) this.reached(true);
        else if (isUnreachable(e) && this.status.enabled) {
          this.reached(false);
          await this.store.set({ key, collection: c, id, data: null, etag: base, pending: 'delete', changedAt: Date.now() });
          await this.countPending();
          return;
        } else throw this.failed(e);
      }
      this.seen.delete(key);
      await this.store.delete(key);
      await this.countPending();
    });
  }

  async putSettings(settings: unknown): Promise<void> {
    try {
      await this.transport.putSettings(settings);
      this.reached(true);
      await this.store.deleteMeta(SETTINGS_KEY);
    } catch (e) {
      if (!isUnreachable(e) || !this.status.enabled) throw this.failed(e);
      this.reached(false);
      await this.store.setMeta(SETTINGS_KEY, settings);
    }
    await this.countPending();
  }

  /** A copy of something besides the collections (the KanjiVG import), if copies are kept. */
  getMeta<T>(key: string): Promise<T | undefined> {
    return this.store.getMeta<T>(key);
  }

  async setMeta(key: string, value: unknown | undefined): Promise<void> {
    if (value === undefined) await this.store.deleteMeta(key);
    else if (this.status.enabled) await this.store.setMeta(key, value);
  }

  /** Note how a request outside this class went. */
  reached(ok: boolean): void {
    const was = this.status.reachable;
    if (was !== ok) this.update({ reachable: ok });
    if (ok && was !== true && this.status.pending) this.syncSoon();
  }

  /** Send every pending change to the server, oldest first. */
  sync(): Promise<void> {
    this.running ??= this.runSync().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private timer: ReturnType<typeof setTimeout> | null = null;
  private syncSoon(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.sync();
    }, 0);
  }

  /**
   * Sync now, when the connection or the app comes back, and every half minute while changes
   * wait (changes the server refused are tried again only on those events).
   */
  start(): () => void {
    const kick = () => void this.sync();
    const visible = () => {
      if (document.visibilityState === 'visible') kick();
    };
    window.addEventListener('online', kick);
    document.addEventListener('visibilitychange', visible);
    const interval = setInterval(() => {
      if (this.status.pending > this.status.failed) kick();
    }, 30_000);
    kick();
    return () => {
      window.removeEventListener('online', kick);
      document.removeEventListener('visibilitychange', visible);
      clearInterval(interval);
    };
  }

  private async runSync(): Promise<void> {
    const entries = (await this.store.pendingEntries()).sort((a, b) => a.changedAt - b.changedAt);
    const settings = await this.store.getMeta(SETTINGS_KEY);
    if (!entries.length && settings === undefined) return this.countPending();
    this.update({ syncing: true });
    try {
      for (const e of entries) {
        try {
          await this.locked(e.key, () => this.push(e.key));
        } catch (err) {
          if (isUnreachable(err)) {
            this.reached(false);
            return;
          }
          // The login ended: nothing was refused; everything is tried again after the next login.
          if (statusOf(err) === 401) return;
          const message = messageOf(err);
          const current = await this.store.get(e.key);
          if (current?.pending) await this.store.set({ ...current, error: message });
          if (e.error !== message) this.report({ kind: 'refused', collection: e.collection, id: e.id, name: this.nameOf(e.collection, e.data), message });
        }
      }
      if (settings !== undefined) await this.putSettings(settings);
    } finally {
      await this.countPending();
      this.update({ syncing: false });
    }
  }

  private async push(key: string): Promise<void> {
    const e = await this.store.get(key);
    if (!e?.pending) return;
    if (e.pending === 'put') return this.send(e.collection, e.id, e.data, e.etag);
    try {
      await this.transport.remove(e.collection, e.id, e.etag);
      this.reached(true);
    } catch (err) {
      if (statusOf(err) === 412) {
        // Deleted here, changed elsewhere: the other version stays.
        this.reached(true);
        const theirs = await this.transport.get(e.collection, e.id);
        this.seen.set(key, theirs.etag);
        await this.store.set({ key, collection: e.collection, id: e.id, data: theirs.data, etag: theirs.etag, changedAt: Date.now() });
        this.report({ kind: 'kept', collection: e.collection, id: e.id, name: this.nameOf(e.collection, theirs.data) });
        return;
      }
      if (statusOf(err) !== 404) throw err;
      this.reached(true);
    }
    this.seen.delete(key);
    await this.store.delete(key);
  }

  /**
   * Write `data` (what the page shows, or its last change made offline) based on version `base`.
   * A refusal because the item changed elsewhere is resolved by the collection's policy.
   */
  private async send(c: Collection, id: string, data: unknown, base: string | null): Promise<void> {
    const key = `${c}/${id}`;
    try {
      const { etag } = await this.transport.put(c, id, data, base);
      this.reached(true);
      this.seen.set(key, etag);
      await this.keep({ key, collection: c, id, data, etag, changedAt: Date.now() });
    } catch (e) {
      if (statusOf(e) !== 412) throw e;
      this.reached(true);
      await this.resolve(c, id, data);
    }
  }

  private async resolve(c: Collection, id: string, mine: unknown, attempt = 0): Promise<void> {
    const key = `${c}/${id}`;
    const policy = this.policies[c];
    let theirs: { data: unknown; etag: string | null };
    try {
      theirs = await this.transport.get(c, id);
    } catch (e) {
      // Deleted elsewhere in the meantime: this version comes back.
      if (statusOf(e) === 404) return this.send(c, id, mine, null);
      throw e;
    }
    let result = mine;
    if (policy.merge) result = policy.merge(mine, theirs.data);
    else {
      const copyName = this.copyName(policy.nameOf(theirs.data));
      const copy = policy.copy(theirs.data, copyName);
      const copyId = policy.idOf(copy);
      const { etag } = await this.transport.put(c, copyId, copy, null);
      await this.keep({ key: `${c}/${copyId}`, collection: c, id: copyId, data: copy, etag, changedAt: Date.now() });
      this.report({ kind: 'copied', collection: c, id, name: policy.nameOf(mine), copyName });
    }
    let etag: string | null;
    try {
      ({ etag } = await this.transport.put(c, id, result, theirs.etag));
    } catch (e) {
      // Changed once more in between: start over (a few times at most).
      if (statusOf(e) === 412 && attempt < 3) return this.resolve(c, id, mine, attempt + 1);
      throw e;
    }
    // A joined version differs from what the page shows. The page's old base stays, so its next
    // save is joined again instead of dropping what came from elsewhere; reading the item again
    // (the app does after a join) moves the base on.
    if (!policy.merge) this.seen.set(key, etag);
    await this.keep({ key, collection: c, id, data: result, etag, changedAt: Date.now() });
    if (policy.merge) this.report({ kind: 'merged', collection: c, id, name: policy.nameOf(result) });
  }

  /** Forget copies of items the server no longer has (deleted elsewhere), unless changed here. */
  private async prune(c: Collection, onServer: ReadonlySet<string>): Promise<void> {
    for (const key of await this.store.keys()) {
      if (!key.startsWith(`${c}/`) || onServer.has(key.slice(c.length + 1))) continue;
      const e = await this.store.get(key);
      if (e && !e.pending) {
        await this.store.delete(key);
        this.seen.delete(key);
      }
    }
  }

  /** Store the server's version, unless copies are off and nothing needs it. */
  private async keep(entry: Entry): Promise<void> {
    if (this.status.enabled) await this.store.set(entry);
    else await this.store.delete(entry.key);
  }

  private async locked<T>(key: string, f: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(key) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(f);
    this.locks.set(key, run);
    try {
      return await run;
    } finally {
      if (this.locks.get(key) === run) this.locks.delete(key);
    }
  }

  private nameOf(c: Collection, data: unknown): string {
    try {
      return data ? this.policies[c].nameOf(data) : '';
    } catch {
      return '';
    }
  }

  private failed(e: unknown): unknown {
    if (isUnreachable(e)) this.reached(false);
    return e;
  }

  private async countPending(): Promise<void> {
    const entries = await this.store.pendingEntries();
    const settings = (await this.store.getMeta(SETTINGS_KEY)) !== undefined ? 1 : 0;
    const failed = entries.filter((e) => e.error).length;
    if (entries.length + settings !== this.status.pending || failed !== this.status.failed) this.update({ pending: entries.length + settings, failed });
  }

  private update(patch: Partial<OfflineStatus>): void {
    this.status = { ...this.status, ...patch };
    for (const f of this.statusListeners) f(this.status);
  }

  private report(r: SyncReport): void {
    for (const f of this.reportListeners) f(r);
  }
}
