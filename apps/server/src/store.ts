// SPDX-License-Identifier: AGPL-3.0-only
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import { createHash, randomBytes } from 'node:crypto';
import { isValidId } from '@inkplot/core';

const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

export class NotFoundError extends Error {
  constructor(what: string) {
    super(`${what} not found`);
    this.name = 'NotFoundError';
  }
}

/** The item changed since the version the client edited (If-Match did not match): HTTP 412. */
export class ConflictError extends Error {
  constructor(
    what: string,
    readonly etag: string,
  ) {
    super(`${what} was changed elsewhere`);
    this.name = 'ConflictError';
  }
}

/** Version tag of a stored item: a hash of its file, as an HTTP entity tag. */
export function etagOf(raw: string): string {
  return `"${createHash('sha256').update(raw).digest('base64url').slice(0, 22)}"`;
}

/** Whether an If-Match header names the version stored as `raw`. */
function matches(ifMatch: string, raw: string): boolean {
  const tag = etagOf(raw);
  return ifMatch.split(',').some((t) => t.trim().replace(/^W\//, '') === tag);
}

export class BadRequestError extends Error {
  constructor(
    message: string,
    /** For the app to translate (HTTP 400 `error`). */
    readonly code = 'bad_request',
  ) {
    super(message);
    this.name = 'BadRequestError';
  }
}

/** Write atomically: temp file in the same directory, fsync, rename. */
export async function writeFileAtomic(file: string, data: string | Uint8Array): Promise<void> {
  const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  const fh = await fs.open(tmp, 'w', 0o600);
  try {
    await fh.writeFile(data);
    await fh.sync();
  } finally {
    await fh.close();
  }
  await fs.rename(tmp, file);
}

export interface CollectionSpec<T, S> {
  name: string;
  validate(data: unknown): T;
  idOf(item: T): string;
  summarize(item: T): S;
  /** Delete files at once instead of moving them to the trash (signatures). */
  hardDelete?: boolean;
  /** Keep earlier versions when an item is replaced (see RevisionPolicy). */
  revisions?: boolean;
}

/**
 * Version history: when an item is replaced, the stored version is kept as a revision, at most
 * one per `every` ms of saves. Revisions of the last day all stay; older ones are thinned to one
 * per day, after `dailyFor` ms to one per week. Revisions kept on request ("kept") are never
 * thinned. Per item at most `maxCount` revisions and `maxBytes` (compressed) stay, oldest first
 * to go; the newest always stays.
 */
export interface RevisionPolicy {
  every: number;
  keepAllFor: number;
  dailyFor: number;
  maxCount: number;
  maxBytes: number;
}

const DAY = 24 * 3600_000;
export const DEFAULT_REVISION_POLICY: RevisionPolicy = { every: 10 * 60_000, keepAllFor: DAY, dailyFor: 30 * DAY, maxCount: 200, maxBytes: 100 * 1024 * 1024 };

export interface RevisionInfo {
  /** The revision's name: when the version was saved (ms), with "-kept" if kept on request. */
  id: string;
  savedAt: string;
  kept: boolean;
  /** Compressed size in bytes. */
  size: number;
}

interface StoredRevision {
  file: string;
  savedAt: number;
  kept: boolean;
  size: number;
}

const REVISION_FILE = /^(\d{1,15})(-kept)?\.json\.gz$/;
const REVISION_ID = /^(\d{1,15})(-kept)?$/;

const revisionInfo = (r: StoredRevision): RevisionInfo => ({ id: r.file.slice(0, -'.json.gz'.length), savedAt: new Date(r.savedAt).toISOString(), kept: r.kept, size: r.size });

/** Which revisions to delete, given all of an item's revisions newest first. */
export function revisionsToDrop<R extends { savedAt: number; kept: boolean; size: number }>(revs: readonly R[], now: number, policy: RevisionPolicy): R[] {
  const drop: R[] = [];
  const kept: R[] = [];
  const buckets = new Set<string>();
  for (const r of revs) {
    const age = now - r.savedAt;
    if (r.kept || age < policy.keepAllFor) {
      kept.push(r);
      continue;
    }
    const bucket = age < policy.dailyFor ? `d${Math.floor(r.savedAt / DAY)}` : `w${Math.floor(r.savedAt / (7 * DAY))}`;
    if (buckets.has(bucket)) drop.push(r);
    else {
      buckets.add(bucket);
      kept.push(r);
    }
  }
  let bytes = 0;
  let full = false;
  kept.forEach((r, i) => {
    if (i > 0 && (full || i >= policy.maxCount || bytes + r.size > policy.maxBytes)) {
      full = true;
      drop.push(r);
    } else bytes += r.size;
  });
  return drop;
}

/** A directory of `<id>.json` files. Ids are validated so they can never escape the directory. */
export class JsonCollection<T, S> {
  readonly dir: string;
  readonly trash: string;
  /** Where earlier versions are kept (one folder per item); null without version history. */
  readonly revisionsDir: string | null;
  private readonly policy: RevisionPolicy;
  private readonly now: () => number;

  constructor(
    root: string,
    readonly spec: CollectionSpec<T, S>,
    options: { revisions?: Partial<RevisionPolicy>; now?: () => number } = {},
  ) {
    this.dir = path.join(root, spec.name);
    this.trash = path.join(root, '.trash', spec.name);
    this.revisionsDir = spec.revisions ? path.join(root, '.revisions', spec.name) : null;
    this.policy = { ...DEFAULT_REVISION_POLICY, ...options.revisions };
    this.now = options.now ?? Date.now;
  }

  async init(): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
    await fs.mkdir(this.trash, { recursive: true, mode: 0o700 });
    if (this.revisionsDir) await fs.mkdir(this.revisionsDir, { recursive: true, mode: 0o700 });
  }

  private file(id: string): string {
    if (!isValidId(id)) throw new BadRequestError('Invalid id');
    const f = path.join(this.dir, `${id}.json`);
    if (path.dirname(f) !== this.dir) throw new BadRequestError('Invalid id');
    return f;
  }

  async list(): Promise<S[]> {
    const names = await fs.readdir(this.dir);
    const out: S[] = [];
    for (const n of names) {
      if (!n.endsWith('.json')) continue;
      const id = n.slice(0, -5);
      if (!isValidId(id)) continue;
      try {
        out.push(this.spec.summarize(await this.get(id)));
      } catch {
        // Skip unreadable/invalid files instead of failing the whole listing.
      }
    }
    return out;
  }

  async get(id: string): Promise<T> {
    let raw: string;
    try {
      raw = await fs.readFile(this.file(id), 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new NotFoundError(`${this.spec.name}/${id}`);
      throw e;
    }
    return this.spec.validate(JSON.parse(raw));
  }

  async getRaw(id: string): Promise<string> {
    try {
      return await fs.readFile(this.file(id), 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new NotFoundError(`${this.spec.name}/${id}`);
      throw e;
    }
  }

  private writing = new Map<string, Promise<unknown>>();

  /** Run `task` after every earlier write to this id: writes to one id run one at a time. */
  private async serial<R>(id: string, task: () => Promise<R>): Promise<R> {
    const previous = this.writing.get(id) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(task);
    this.writing.set(id, run);
    try {
      return await run;
    } finally {
      if (this.writing.get(id) === run) this.writing.delete(id);
    }
  }

  /** The stored file and when it was saved; null if there is none. */
  private async stored(file: string): Promise<{ raw: string; savedAt: number } | null> {
    try {
      const [raw, st] = await Promise.all([fs.readFile(file, 'utf8'), fs.stat(file)]);
      return { raw, savedAt: Math.floor(st.mtimeMs) };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
  }

  /**
   * Write an item. With `ifMatch` (an entity tag from an earlier read or write) the write only
   * happens if the stored item is still that version, so edits from two devices or tabs never
   * overwrite each other unseen. A missing item is written either way: edits to something
   * deleted elsewhere come back instead of being lost. Writes to one id run one at a time.
   * With version history, the replaced version becomes a revision (always with `keepRevision`).
   */
  async put(id: string, data: unknown, ifMatch?: string, options: { keepRevision?: boolean } = {}): Promise<{ item: T; etag: string }> {
    const item = this.spec.validate(data);
    if (this.spec.idOf(item) !== id) throw new BadRequestError('Id in body does not match the URL');
    const file = this.file(id);
    return this.serial(id, async () => {
      const checking = ifMatch && ifMatch !== '*';
      const current = checking || this.revisionsDir ? await this.stored(file) : null;
      if (checking && current && !matches(ifMatch, current.raw)) throw new ConflictError(`${this.spec.name}/${id}`, etagOf(current.raw));
      const raw = JSON.stringify(item);
      if (current && current.raw !== raw) await this.snapshot(id, current, options.keepRevision ?? false);
      await writeFileAtomic(file, raw);
      return { item, etag: etagOf(raw) };
    });
  }

  private revisionFolder(id: string): string {
    this.file(id); // validates the id
    if (!this.revisionsDir) throw new NotFoundError(`${this.spec.name} version history`);
    return path.join(this.revisionsDir, id);
  }

  private async storedRevisions(folder: string): Promise<StoredRevision[]> {
    let names: string[];
    try {
      names = await fs.readdir(folder);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw e;
    }
    const out: StoredRevision[] = [];
    for (const file of names) {
      const m = REVISION_FILE.exec(file);
      if (!m) continue;
      const st = await fs.stat(path.join(folder, file)).catch(() => null);
      if (st) out.push({ file, savedAt: Number(m[1]), kept: !!m[2], size: st.size });
    }
    return out.sort((a, b) => b.savedAt - a.savedAt || Number(b.kept) - Number(a.kept));
  }

  /** Keep `version` (the stored item) as a revision, unless a recent one makes it unnecessary. */
  private async snapshot(id: string, version: { raw: string; savedAt: number }, kept: boolean): Promise<StoredRevision | null> {
    if (!this.revisionsDir) return null;
    const folder = this.revisionFolder(id);
    const revs = await this.storedRevisions(folder);
    const newest = revs[0];
    if (newest && !kept && version.savedAt - newest.savedAt < this.policy.every) return null;
    // Already there (same save, or the newest revision has the same content): on request it is
    // marked kept, so it is never thinned, instead of being stored twice.
    const same = revs.find((r) => r.savedAt === version.savedAt) ?? (kept && newest && (await this.readRevision(folder, newest.file)) === version.raw ? newest : undefined);
    if (same) {
      if (!kept || same.kept) return same;
      const file = `${same.savedAt}-kept.json.gz`;
      await fs.rename(path.join(folder, same.file), path.join(folder, file));
      return { ...same, file, kept: true };
    }
    await fs.mkdir(folder, { recursive: true, mode: 0o700 });
    const data = await gzipAsync(version.raw);
    const rev: StoredRevision = { file: `${version.savedAt}${kept ? '-kept' : ''}.json.gz`, savedAt: version.savedAt, kept, size: data.length };
    await writeFileAtomic(path.join(folder, rev.file), data);
    for (const r of revisionsToDrop([rev, ...revs].sort((a, b) => b.savedAt - a.savedAt), this.now(), this.policy)) {
      await fs.rm(path.join(folder, r.file), { force: true });
    }
    return rev;
  }

  private async readRevision(folder: string, file: string): Promise<string> {
    return (await gunzipAsync(await fs.readFile(path.join(folder, file)))).toString('utf8');
  }

  /** The item's earlier versions, newest first. */
  async revisions(id: string): Promise<RevisionInfo[]> {
    const folder = this.revisionFolder(id);
    await this.getRaw(id); // 404 for a missing item
    return (await this.storedRevisions(folder)).map(revisionInfo);
  }

  /** One earlier version, as stored. */
  async revision(id: string, rev: string): Promise<string> {
    const folder = this.revisionFolder(id);
    const m = REVISION_ID.exec(rev);
    if (!m) throw new BadRequestError('Invalid revision');
    try {
      return await this.readRevision(folder, `${rev}.json.gz`);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new NotFoundError(`${this.spec.name}/${id} revision ${rev}`);
      throw e;
    }
  }

  /** Keep the stored version as a revision now, never thinned (before restoring an older one, or on request). */
  async keepRevision(id: string): Promise<RevisionInfo> {
    this.revisionFolder(id); // 404 without version history
    return this.serial(id, async () => {
      const current = await this.stored(this.file(id));
      if (!current) throw new NotFoundError(`${this.spec.name}/${id}`);
      const rev = await this.snapshot(id, current, true);
      if (!rev) throw new NotFoundError(`${this.spec.name} version history`);
      return revisionInfo(rev);
    });
  }

  /** Delete every earlier version of an item. */
  async clearRevisions(id: string): Promise<void> {
    const folder = this.revisionFolder(id);
    await this.serial(id, () => fs.rm(folder, { recursive: true, force: true }));
  }

  /**
   * Soft delete: moved to .trash/<collection>/ so accidental deletions can be recovered by hand.
   * Collections with `hardDelete` remove the file for good.
   */
  /**
   * Delete an item; with `ifMatch`, only if it is still that version (as for `put`). Its version
   * history goes with it; the item itself is kept in the trash (see above).
   */
  async remove(id: string, ifMatch?: string): Promise<void> {
    const f = this.file(id);
    await this.serial(id, async () => {
      try {
        if (ifMatch && ifMatch !== '*') {
          const current = await fs.readFile(f, 'utf8');
          if (!matches(ifMatch, current)) throw new ConflictError(`${this.spec.name}/${id}`, etagOf(current));
        }
        if (this.spec.hardDelete) await fs.unlink(f);
        else await fs.rename(f, path.join(this.trash, `${id}.${Date.now()}.json`));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new NotFoundError(`${this.spec.name}/${id}`);
        throw e;
      }
      if (this.revisionsDir) await fs.rm(path.join(this.revisionsDir, id), { recursive: true, force: true });
    });
  }

  async ids(): Promise<string[]> {
    return (await fs.readdir(this.dir)).filter((n) => n.endsWith('.json')).map((n) => n.slice(0, -5)).filter(isValidId);
  }
}
