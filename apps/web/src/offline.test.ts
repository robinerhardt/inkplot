// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { isUnreachable, memoryStore, Offline, type Collection, type CollectionPolicy, type SyncReport, type Transport } from './offline';

interface Item {
  id: string;
  name: string;
  samples?: { id: string }[];
}

class HttpError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
  }
}

/** A server that stores items with version tags and can be switched off. */
class FakeServer {
  items = new Map<string, { data: Item; etag: string }>();
  settings: unknown = null;
  up = true;
  /** Status to refuse every write with (validation), when set. */
  refuse: number | null = null;
  private version = 0;

  private check() {
    if (!this.up) throw new HttpError(0);
  }

  /** A change made on another device, straight to the server. */
  edit(c: Collection, data: Item) {
    this.items.set(`${c}/${data.id}`, { data: structuredClone(data), etag: `"v${++this.version}"` });
  }

  read(c: Collection, id: string): Item | undefined {
    return this.items.get(`${c}/${id}`)?.data;
  }

  transport: Transport = {
    list: async (c) => {
      this.check();
      return [...this.items].filter(([k]) => k.startsWith(`${c}/`)).map(([, v]) => ({ id: v.data.id, name: v.data.name }));
    },
    get: async (c, id) => {
      this.check();
      const v = this.items.get(`${c}/${id}`);
      if (!v) throw new HttpError(404);
      return { data: structuredClone(v.data), etag: v.etag };
    },
    put: async (c, id, data, ifMatch) => {
      this.check();
      if (this.refuse) throw new HttpError(this.refuse);
      const cur = this.items.get(`${c}/${id}`);
      if (ifMatch && cur && cur.etag !== ifMatch) throw new HttpError(412);
      const etag = `"v${++this.version}"`;
      this.items.set(`${c}/${id}`, { data: structuredClone(data as Item), etag });
      return { etag };
    },
    remove: async (c, id, ifMatch) => {
      this.check();
      const cur = this.items.get(`${c}/${id}`);
      if (!cur) throw new HttpError(404);
      if (ifMatch && cur.etag !== ifMatch) throw new HttpError(412);
      this.items.delete(`${c}/${id}`);
    },
    putSettings: async (s) => {
      this.check();
      this.settings = s;
      return s;
    },
    notFound: () => new HttpError(404),
  };
}

let copies = 0;
const copyPolicy: CollectionPolicy = {
  summarize: (d) => ({ id: (d as Item).id, name: (d as Item).name }),
  idOf: (d) => (d as Item).id,
  nameOf: (d) => (d as Item).name,
  copy: (d, name) => ({ ...(d as Item), id: `copy${++copies}`, name }),
};
const mergePolicy: CollectionPolicy = {
  ...copyPolicy,
  merge: (mine, theirs) => {
    const a = mine as Item;
    const have = new Set(a.samples?.map((s) => s.id));
    return { ...a, samples: [...(a.samples ?? []), ...((theirs as Item).samples ?? []).filter((s) => !have.has(s.id))] };
  },
};
const policies: Record<Collection, CollectionPolicy> = { documents: copyPolicy, templates: copyPolicy, profiles: mergePolicy, printers: copyPolicy, signatures: copyPolicy };

function device(server: FakeServer, enabled = true) {
  const o = new Offline(memoryStore(), server.transport, policies, enabled);
  o.copyName = (name) => `${name} (other version)`;
  const reports: SyncReport[] = [];
  o.onReport((r) => reports.push(r));
  return { o, reports };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe('offline copies and sync', () => {
  it('reads copies while the server cannot be reached', async () => {
    const server = new FakeServer();
    server.edit('documents', { id: 'd1', name: 'Letter' });
    const { o } = device(server);
    expect(await o.get('documents', 'd1')).toEqual({ id: 'd1', name: 'Letter' });
    expect(await o.list('documents')).toEqual([{ id: 'd1', name: 'Letter' }]);
    server.up = false;
    expect(await o.get('documents', 'd1')).toEqual({ id: 'd1', name: 'Letter' });
    expect(await o.list('documents')).toEqual([{ id: 'd1', name: 'Letter' }]);
    expect(o.state.reachable).toBe(false);
    // Never read on this device: not available offline.
    await expect(o.get('documents', 'd2')).rejects.toMatchObject({ status: 0 });
  });

  it('keeps changes made offline and sends them when the server is back', async () => {
    const server = new FakeServer();
    server.edit('documents', { id: 'd1', name: 'Letter' });
    server.edit('documents', { id: 'd3', name: 'Old' });
    const { o } = device(server);
    await o.get('documents', 'd1');
    await o.list('documents');
    server.up = false;
    await o.put('documents', 'd1', { id: 'd1', name: 'Letter (edited)' });
    await o.put('documents', 'd2', { id: 'd2', name: 'New' });
    await o.remove('documents', 'd3');
    await o.putSettings({ theme: 'dark' });
    expect(o.state).toMatchObject({ pending: 4, failed: 0 });
    expect(await o.get('documents', 'd1')).toEqual({ id: 'd1', name: 'Letter (edited)' });
    expect(await o.list('documents')).toEqual([
      { id: 'd1', name: 'Letter (edited)' },
      { id: 'd2', name: 'New' },
    ]);
    await expect(o.get('documents', 'd3')).rejects.toMatchObject({ status: 404 });
    expect(server.read('documents', 'd1')?.name).toBe('Letter');

    server.up = true;
    await o.sync();
    expect(server.read('documents', 'd1')?.name).toBe('Letter (edited)');
    expect(server.read('documents', 'd2')?.name).toBe('New');
    expect(server.read('documents', 'd3')).toBeUndefined();
    expect(server.settings).toEqual({ theme: 'dark' });
    expect(o.state).toMatchObject({ pending: 0, reachable: true, syncing: false });
  });

  it('keeps both versions of a document changed here (offline) and elsewhere', async () => {
    const server = new FakeServer();
    server.edit('documents', { id: 'd1', name: 'Letter' });
    const { o, reports } = device(server);
    await o.get('documents', 'd1');
    server.up = false;
    await o.put('documents', 'd1', { id: 'd1', name: 'Letter (iPad)' });
    server.up = true;
    server.edit('documents', { id: 'd1', name: 'Letter (Mac)' });
    await o.sync();
    expect(server.read('documents', 'd1')?.name).toBe('Letter (iPad)');
    const copy = [...server.items.values()].find((v) => v.data.id !== 'd1')!.data;
    expect(copy.name).toBe('Letter (Mac) (other version)');
    expect(reports).toEqual([{ kind: 'copied', collection: 'documents', id: 'd1', name: 'Letter (iPad)', copyName: 'Letter (Mac) (other version)' }]);
    // The page's next save is based on what it shows: no second conflict.
    await o.put('documents', 'd1', { id: 'd1', name: 'Letter (iPad) 2' });
    expect(reports).toHaveLength(1);
    expect(server.read('documents', 'd1')?.name).toBe('Letter (iPad) 2');
  });

  it('never overwrites a save from another device or tab unseen, online too', async () => {
    const server = new FakeServer();
    server.edit('documents', { id: 'd1', name: 'Letter' });
    const a = device(server);
    const b = device(server);
    await a.o.get('documents', 'd1');
    await b.o.get('documents', 'd1');
    await a.o.put('documents', 'd1', { id: 'd1', name: 'From A' });
    await b.o.put('documents', 'd1', { id: 'd1', name: 'From B' });
    expect(server.read('documents', 'd1')?.name).toBe('From B');
    expect([...server.items.values()].map((v) => v.data.name).sort()).toEqual(['From A (other version)', 'From B']);
    expect(b.reports[0]).toMatchObject({ kind: 'copied' });
  });

  it('joins handwriting profiles changed apart, and keeps joining stale saves', async () => {
    const server = new FakeServer();
    server.edit('profiles', { id: 'p1', name: 'Mine', samples: [{ id: 's1' }] });
    const { o, reports } = device(server);
    await o.get('profiles', 'p1');
    server.up = false;
    await o.put('profiles', 'p1', { id: 'p1', name: 'Mine', samples: [{ id: 's1' }, { id: 's2' }] });
    server.up = true;
    server.edit('profiles', { id: 'p1', name: 'Mine', samples: [{ id: 's1' }, { id: 's3' }] });
    await o.sync();
    expect(server.read('profiles', 'p1')?.samples?.map((s) => s.id)).toEqual(['s1', 's2', 's3']);
    expect(reports.map((r) => r.kind)).toEqual(['merged']);
    // The page still shows s1, s2 and adds s4 before it reloads the joined profile: s3 must survive.
    await o.put('profiles', 'p1', { id: 'p1', name: 'Mine', samples: [{ id: 's1' }, { id: 's2' }, { id: 's4' }] });
    expect(server.read('profiles', 'p1')?.samples?.map((s) => s.id)).toEqual(['s1', 's2', 's4', 's3']);
    // After reading it again, saves are based on the joined version.
    const fresh = (await o.get('profiles', 'p1')) as Item;
    await o.put('profiles', 'p1', { ...fresh, name: 'Renamed' });
    expect(server.read('profiles', 'p1')).toMatchObject({ name: 'Renamed' });
    expect(reports).toHaveLength(2);
  });

  it('does not delete what was changed elsewhere after an offline delete', async () => {
    const server = new FakeServer();
    server.edit('documents', { id: 'd1', name: 'Letter' });
    const { o, reports } = device(server);
    await o.get('documents', 'd1');
    server.up = false;
    await o.remove('documents', 'd1');
    server.up = true;
    server.edit('documents', { id: 'd1', name: 'Letter (Mac)' });
    await o.sync();
    expect(server.read('documents', 'd1')?.name).toBe('Letter (Mac)');
    expect(reports).toEqual([{ kind: 'kept', collection: 'documents', id: 'd1', name: 'Letter (Mac)' }]);
    expect(await o.get('documents', 'd1')).toEqual({ id: 'd1', name: 'Letter (Mac)' });
  });

  it('forgets an item made and deleted offline without telling the server', async () => {
    const server = new FakeServer();
    const { o } = device(server);
    server.up = false;
    await o.put('documents', 'd9', { id: 'd9', name: 'Scratch' });
    await o.remove('documents', 'd9');
    expect(o.state.pending).toBe(0);
    server.up = true;
    await o.sync();
    expect(server.items.size).toBe(0);
  });

  it('keeps a change the server refuses, reports it once and tries again later', async () => {
    const server = new FakeServer();
    const { o, reports } = device(server);
    server.up = false;
    await o.put('documents', 'd1', { id: 'd1', name: 'Letter' });
    server.up = true;
    server.refuse = 422;
    await o.sync();
    await o.sync();
    expect(reports.map((r) => r.kind)).toEqual(['refused']);
    expect(o.state).toMatchObject({ pending: 1, failed: 1 });
    expect(await o.get('documents', 'd1')).toEqual({ id: 'd1', name: 'Letter' });
    server.refuse = null;
    await o.sync();
    expect(o.state).toMatchObject({ pending: 0, failed: 0 });
    expect(server.read('documents', 'd1')?.name).toBe('Letter');
  });

  it('with copies switched off, needs the server as before', async () => {
    const server = new FakeServer();
    server.edit('documents', { id: 'd1', name: 'Letter' });
    const { o } = device(server, false);
    await o.get('documents', 'd1');
    server.up = false;
    await expect(o.get('documents', 'd1')).rejects.toMatchObject({ status: 0 });
    await expect(o.put('documents', 'd1', { id: 'd1', name: 'x' })).rejects.toMatchObject({ status: 0 });
    expect(await o.count()).toBe(0);
  });

  it('removes the copies when switched off, but not while changes wait', async () => {
    const server = new FakeServer();
    server.edit('documents', { id: 'd1', name: 'Letter' });
    const { o } = device(server);
    await o.get('documents', 'd1');
    expect(await o.count()).toBe(1);
    server.up = false;
    await o.put('documents', 'd1', { id: 'd1', name: 'Edited' });
    await expect(o.setEnabled(false, memoryStore)).rejects.toThrow(/waiting/);
    server.up = true;
    await o.sync();
    await o.setEnabled(false, memoryStore);
    expect(await o.count()).toBe(0);
    expect(o.state.enabled).toBe(false);
  });

  it('serialises a save with a sync of the same item', async () => {
    const server = new FakeServer();
    server.edit('documents', { id: 'd1', name: 'Letter' });
    const { o, reports } = device(server);
    await o.get('documents', 'd1');
    server.up = false;
    await o.put('documents', 'd1', { id: 'd1', name: 'Offline edit' });
    server.up = true;
    // The page saves again while the waiting change is being sent: neither is taken for a conflict.
    await Promise.all([o.sync(), o.put('documents', 'd1', { id: 'd1', name: 'Later edit' })]);
    await tick();
    expect(reports).toEqual([]);
    expect(server.read('documents', 'd1')?.name).toBe('Later edit');
  });

  it('forgets copies of items deleted elsewhere, but not changes made here', async () => {
    const server = new FakeServer();
    server.edit('documents', { id: 'd1', name: 'Gone' });
    server.edit('documents', { id: 'd2', name: 'Kept' });
    const { o } = device(server);
    await o.get('documents', 'd1');
    await o.get('documents', 'd2');
    server.up = false;
    await o.put('documents', 'd3', { id: 'd3', name: 'Made offline' });
    server.up = true;
    server.items.delete('documents/d1');
    // Listing before the waiting change is sent: d3 is not on the server yet but must stay.
    expect((await o.list('documents')).map((s) => (s as Item).id).sort()).toEqual(['d2', 'd3']);
    expect(await o.count()).toBe(2);
    server.up = false;
    await expect(o.get('documents', 'd1')).rejects.toMatchObject({ status: 0 });
  });

  it('treats proxy errors like an unreachable server', () => {
    expect([0, 502, 503, 504].every((status) => isUnreachable({ status }))).toBe(true);
    expect([200, 404, 412, 422, 500].some((status) => isUnreachable({ status }))).toBe(false);
  });
});
