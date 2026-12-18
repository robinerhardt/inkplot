// SPDX-License-Identifier: AGPL-3.0-only
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { strToU8, unzipSync, zipSync } from 'fflate';
import type { FastifyInstance } from 'fastify';
import { createDocument, createProfile, sidewinderX1Template, type InkDocument } from '@inkplot/core';
import { buildApp } from '../src/app.js';
import { DEFAULT_REVISION_POLICY, revisionsToDrop } from '../src/store.js';

/** The manifest every InkPlot backup has. */
const MANIFEST = strToU8(JSON.stringify({ format: 'inkplot-backup', version: 1, createdAt: '2026-12-01T00:00:00.000Z' }));
const zipRequest = (payload: Uint8Array | Buffer, url = '/api/restore') => ({ method: 'POST' as const, url, headers: { 'content-type': 'application/zip' }, payload: Buffer.from(payload) });

let dir: string;
let app: FastifyInstance;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkplot-test-'));
  app = await buildApp({ dataDir: dir });
});
afterEach(async () => {
  await app.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('storage API', () => {
  it('keeps API lists, settings and backup downloads out of browser caches', async () => {
    for (const url of ['/api/documents', '/api/profiles', '/api/settings', '/api/backup', '/api/auth']) {
      const r = await app.inject(url);
      expect(r.statusCode).toBe(200);
      expect(r.headers['cache-control']).toBe('no-store');
    }
  });

  it('rejects inconsistent sizes in stored ZIP entries', async () => {
    const zip = Buffer.from(zipSync({ 'inkplot-backup.json': MANIFEST }, { level: 0 }));
    const directory = zip.indexOf(Buffer.from([80, 75, 1, 2]));
    expect(directory).toBeGreaterThan(0);
    zip.writeUInt32LE(1, directory + 24);
    expect((await app.inject(zipRequest(zip))).statusCode).toBe(400);
  });

  it('reports health with security headers', async () => {
    const r = await app.inject('/api/health');
    expect(r.json()).toMatchObject({ ok: true, license: 'AGPL-3.0-only' });
    expect(r.json().sourceUrl).toMatch(/^https:\/\//);
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['content-security-policy']).toMatch(/default-src 'self'/);
  });

  it('creates, lists, reads and soft-deletes documents', async () => {
    const doc = createDocument('Brief');
    expect((await app.inject({ method: 'PUT', url: `/api/documents/${doc.id}`, payload: doc })).statusCode).toBe(200);
    const list = (await app.inject('/api/documents')).json();
    expect(list).toEqual([expect.objectContaining({ id: doc.id, name: 'Brief', pageCount: 1 })]);
    expect((await app.inject(`/api/documents/${doc.id}`)).json()).toEqual(doc);
    expect((await app.inject({ method: 'DELETE', url: `/api/documents/${doc.id}` })).statusCode).toBe(200);
    expect((await app.inject(`/api/documents/${doc.id}`)).statusCode).toBe(404);
    expect(fs.readdirSync(path.join(dir, '.trash', 'documents'))).toHaveLength(1);
  });

  it('tags versions and refuses writes based on an outdated one', async () => {
    const doc = createDocument('Brief');
    const first = await app.inject({ method: 'PUT', url: `/api/documents/${doc.id}`, payload: doc });
    const v1 = first.headers.etag as string;
    expect(v1).toMatch(/^"[\w-]{22}"$/);
    expect(first.json()).toEqual({ ok: true, etag: v1 });
    const got = await app.inject(`/api/documents/${doc.id}`);
    expect(got.headers.etag).toBe(v1);
    expect(got.headers['cache-control']).toBe('no-store');

    // Another device saves first; a save based on v1 is then refused and changes nothing.
    const v2 = (await app.inject({ method: 'PUT', url: `/api/documents/${doc.id}`, headers: { 'if-match': v1 }, payload: { ...doc, name: 'Brief (iPad)' } })).headers.etag as string;
    expect(v2).not.toBe(v1);
    const stale = await app.inject({ method: 'PUT', url: `/api/documents/${doc.id}`, headers: { 'if-match': v1 }, payload: { ...doc, name: 'Brief (Mac)' } });
    expect(stale.statusCode).toBe(412);
    expect(stale.json()).toMatchObject({ error: 'conflict', etag: v2 });
    expect((await app.inject(`/api/documents/${doc.id}`)).json().name).toBe('Brief (iPad)');
    expect((await app.inject({ method: 'DELETE', url: `/api/documents/${doc.id}`, headers: { 'if-match': v1 } })).statusCode).toBe(412);
    expect((await app.inject(`/api/documents/${doc.id}`)).statusCode).toBe(200);
    // Weak and listed tags match too.
    expect((await app.inject({ method: 'PUT', url: `/api/documents/${doc.id}`, headers: { 'if-match': `"x", W/${v2}` }, payload: doc })).statusCode).toBe(200);

    // Changes to an item deleted elsewhere bring it back instead of being lost.
    const v3 = (await app.inject(`/api/documents/${doc.id}`)).headers.etag as string;
    expect((await app.inject({ method: 'DELETE', url: `/api/documents/${doc.id}`, headers: { 'if-match': v3 } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'PUT', url: `/api/documents/${doc.id}`, headers: { 'if-match': v3 }, payload: doc })).statusCode).toBe(200);
    expect((await app.inject({ method: 'DELETE', url: '/api/documents/doc_missing', headers: { 'if-match': v3 } })).statusCode).toBe(404);
  });

  it('runs concurrent conditional writes to one item one at a time', async () => {
    const doc = createDocument('Brief');
    const v1 = (await app.inject({ method: 'PUT', url: `/api/documents/${doc.id}`, payload: doc })).headers.etag as string;
    const results = await Promise.all(
      ['A', 'B', 'C'].map((n) => app.inject({ method: 'PUT', url: `/api/documents/${doc.id}`, headers: { 'if-match': v1 }, payload: { ...doc, name: n } })),
    );
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 412, 412]);
  });

  it('validates bodies and ids', async () => {
    const doc = createDocument();
    const bad = await app.inject({ method: 'PUT', url: `/api/documents/${doc.id}`, payload: { ...doc, pages: [] } });
    expect(bad.statusCode).toBe(422);
    expect(bad.json().issues[0]).toMatch(/at least one page/);
    const mismatch = await app.inject({ method: 'PUT', url: '/api/documents/other_id', payload: doc });
    expect(mismatch.statusCode).toBe(400);
    const traversal = await app.inject({ method: 'GET', url: '/api/documents/..%2F..%2Fetc%2Fpasswd' });
    expect(traversal.statusCode).toBe(400);
    const malformed = await app.inject({ method: 'PUT', url: `/api/documents/${doc.id}`, headers: { 'content-type': 'application/json' }, payload: '{nope' });
    expect(malformed.statusCode).toBe(400);
  });

  it('stores profiles and printers', async () => {
    const p = createProfile('Alex Example', { confirmed: true });
    expect((await app.inject({ method: 'PUT', url: `/api/profiles/${p.id}`, payload: p })).statusCode).toBe(200);
    expect((await app.inject('/api/profiles')).json()[0].styles[0].sampleCount).toBe(0);
    const pr = sidewinderX1Template();
    expect((await app.inject({ method: 'PUT', url: `/api/printers/${pr.id}`, payload: pr })).statusCode).toBe(200);
    expect((await app.inject('/api/printers')).json()[0]).toMatchObject({ firmware: 'marlin' });
  });

  it('stores templates like documents', async () => {
    const tpl = { ...createDocument('Briefkopf'), id: 'tpl_test' };
    expect((await app.inject({ method: 'PUT', url: `/api/templates/${tpl.id}`, payload: tpl })).statusCode).toBe(200);
    expect((await app.inject('/api/templates')).json()).toEqual([expect.objectContaining({ id: 'tpl_test', name: 'Briefkopf', pageCount: 1 })]);
    expect((await app.inject({ method: 'PUT', url: `/api/templates/${tpl.id}`, payload: { ...tpl, pages: [] } })).statusCode).toBe(422);
  });

  it('stores signatures only with consent and deletes them for good', async () => {
    const sig = {
      format: 'inkplot-signature',
      version: 1,
      id: 'sig_test',
      name: 'Alex',
      createdAt: '2026-12-17T00:00:00Z',
      updatedAt: '2026-12-17T00:00:00Z',
      strokes: [{ points: [[0, 0], [10, 5]] }],
      width: 10,
      height: 5,
      consent: { basis: 'own', signer: 'Alex Example', at: '2026-12-17T00:00:00Z' },
    };
    const { consent: _, ...withoutConsent } = sig;
    expect((await app.inject({ method: 'PUT', url: '/api/signatures/sig_test', payload: withoutConsent })).statusCode).toBe(422);
    expect((await app.inject({ method: 'PUT', url: '/api/signatures/sig_test', payload: sig })).statusCode).toBe(200);
    expect((await app.inject('/api/signatures')).json()).toEqual([expect.objectContaining({ id: 'sig_test', signer: 'Alex Example', basis: 'own' })]);
    expect((await app.inject({ method: 'DELETE', url: '/api/signatures/sig_test' })).statusCode).toBe(200);
    expect((await app.inject('/api/signatures/sig_test')).statusCode).toBe(404);
    expect(fs.readdirSync(path.join(dir, '.trash', 'signatures'))).toHaveLength(0);
    expect(fs.readdirSync(path.join(dir, 'signatures'))).toHaveLength(0);
  });

  it('persists settings', async () => {
    const browser = (lang: string) => app.inject({ url: '/api/settings', headers: { 'accept-language': lang } });
    expect((await browser('ja-JP,ja;q=0.9')).json().language).toBe('ja');
    expect((await browser('de-DE')).json().language).toBe('de');
    expect((await app.inject('/api/settings')).json()).toEqual({ theme: 'system', language: 'en', defaultPrinterId: null, pens: [], papers: [], backups: { every: 'day', keep: 7 } });
    await app.inject({ method: 'PUT', url: '/api/settings', payload: { theme: 'dark', language: 'de', defaultPrinterId: null } });
    expect((await browser('ja-JP')).json().language).toBe('de');
    await app.inject({ method: 'PUT', url: '/api/settings', payload: { theme: 'dark', language: 'ja', defaultPrinterId: null } });
    expect((await app.inject('/api/settings')).json().language).toBe('ja');
    expect((await app.inject({ method: 'PUT', url: '/api/settings', payload: { theme: 'dark', language: 'fr', defaultPrinterId: null } })).statusCode).toBe(422);
    expect((await app.inject({ method: 'PUT', url: '/api/settings', payload: { theme: 'neon' } })).statusCode).toBe(422);
  });
});

describe('backup and restore', () => {
  it('round-trips all data through a zip', async () => {
    const doc = createDocument('Backup me');
    await app.inject({ method: 'PUT', url: `/api/documents/${doc.id}`, payload: doc });
    const backup = await app.inject('/api/backup');
    expect(backup.headers['content-type']).toBe('application/zip');
    const entries = unzipSync(new Uint8Array(backup.rawPayload));
    expect(Object.keys(entries)).toContain(`documents/${doc.id}.json`);
    await app.inject({ method: 'DELETE', url: `/api/documents/${doc.id}` });
    const r = await app.inject({ method: 'POST', url: '/api/restore', headers: { 'content-type': 'application/zip' }, payload: backup.rawPayload });
    expect(r.json()).toMatchObject({ ok: true, restored: 1 });
    expect((await app.inject(`/api/documents/${doc.id}`)).json().name).toBe('Backup me');
  });

  it('backs up and restores templates too', async () => {
    const tpl = { ...createDocument('Vorlage'), id: 'tpl_backup' };
    await app.inject({ method: 'PUT', url: `/api/templates/${tpl.id}`, payload: tpl });
    const backup = await app.inject('/api/backup');
    expect(Object.keys(unzipSync(new Uint8Array(backup.rawPayload)))).toContain('templates/tpl_backup.json');
    await app.inject({ method: 'DELETE', url: `/api/templates/${tpl.id}` });
    const r = await app.inject({ method: 'POST', url: '/api/restore', headers: { 'content-type': 'application/zip' }, payload: backup.rawPayload });
    expect(r.json()).toMatchObject({ ok: true, restored: 1 });
    expect((await app.inject(`/api/templates/${tpl.id}`)).statusCode).toBe(200);
  });

  it('keeps a KanjiVG import, validates it and backs it up', async () => {
    expect((await app.inject('/api/kanjivg/info')).statusCode).toBe(404);
    const font = { format: 'inkplot-kanjivg', version: 1, source: 'kanjivg-test.xml', importedAt: '2026-12-17T00:00:00.000Z', attribution: 'x', glyphs: { 口: ['M20,20L20,90', 'M20,20L90,20L90,90', 'M20,88L90,88'] } };
    const bad = await app.inject({ method: 'PUT', url: '/api/kanjivg', payload: { ...font, glyphs: { 口: ['M0,0<script>'] } } });
    expect(bad.statusCode).toBe(422);
    expect((await app.inject({ method: 'PUT', url: '/api/kanjivg', payload: font })).json()).toEqual({ ok: true, characters: 1 });
    expect((await app.inject('/api/kanjivg/info')).json()).toMatchObject({ source: 'kanjivg-test.xml', characters: 1 });
    const full = await app.inject('/api/kanjivg');
    expect(full.json().glyphs['口']).toHaveLength(3);
    const again = await app.inject({ url: '/api/kanjivg', headers: { 'if-none-match': String(full.headers.etag) } });
    expect(again.statusCode).toBe(304);
    const backup = await app.inject('/api/backup');
    expect(Object.keys(unzipSync(new Uint8Array(backup.rawPayload)))).toContain('kanjivg.json');
    await app.inject({ method: 'DELETE', url: '/api/kanjivg' });
    expect((await app.inject('/api/kanjivg')).statusCode).toBe(404);
    await app.inject({ method: 'POST', url: '/api/restore', headers: { 'content-type': 'application/zip' }, payload: backup.rawPayload });
    expect((await app.inject('/api/kanjivg/info')).json().characters).toBe(1);
  });

  it('rejects invalid backups without writing anything', async () => {
    const good = createDocument('ok');
    const zip = zipSync({
      'inkplot-backup.json': MANIFEST,
      [`documents/${good.id}.json`]: strToU8(JSON.stringify(good)),
      'documents/evil.json': strToU8(JSON.stringify({ ...createDocument(), id: 'evil', pages: [] })),
    });
    const r = await app.inject({ method: 'POST', url: '/api/restore', headers: { 'content-type': 'application/zip' }, payload: Buffer.from(zip) });
    expect(r.statusCode).toBe(422);
    expect((await app.inject('/api/documents')).json()).toEqual([]);
    const notZip = await app.inject({ method: 'POST', url: '/api/restore', headers: { 'content-type': 'application/zip' }, payload: Buffer.from('hello') });
    expect(notZip.statusCode).toBe(400);
    expect(notZip.json().error).toBe('backup-not-zip');
    // A zip with some other manifest is not an InkPlot backup.
    const other = await app.inject(zipRequest(zipSync({ 'inkplot-backup.json': strToU8('{}'), [`documents/${good.id}.json`]: strToU8(JSON.stringify(good)) })));
    expect(other.json()).toMatchObject({ error: 'backup-not-inkplot' });
    expect((await app.inject('/api/documents')).json()).toEqual([]);
    const traversal = zipSync({ 'inkplot-backup.json': MANIFEST, '../../outside.json': strToU8('{}') });
    const t = await app.inject({ method: 'POST', url: '/api/restore', headers: { 'content-type': 'application/zip' }, payload: Buffer.from(traversal) });
    expect(t.json().skipped).toEqual(['../../outside.json']);
    expect(fs.existsSync(path.join(dir, '..', '..', 'outside.json'))).toBe(false);
  });

  it('enforces decompression limits before inflating (zip bombs)', async () => {
    const restore = (a: FastifyInstance, zip: Uint8Array) =>
      a.inject({ method: 'POST', url: '/api/restore', headers: { 'content-type': 'application/zip' }, payload: Buffer.from(zip) });
    const doc = createDocument('padding');
    const zip = zipSync({ 'inkplot-backup.json': MANIFEST, [`documents/${doc.id}.json`]: strToU8(JSON.stringify(doc) + ' '.repeat(5000)) });
    const small = await buildApp({ dataDir: dir, backupLimits: { maxEntryBytes: 4096 } });
    const r1 = await restore(small, zip);
    expect(r1.statusCode).toBe(400);
    expect(r1.json().message).toMatch(/too large/);
    await small.close();
    const tight = await buildApp({ dataDir: dir, backupLimits: { maxTotalBytes: 2048 } });
    expect((await restore(tight, zip)).json().message).toMatch(/size limit/);
    await tight.close();
    const few = await buildApp({ dataDir: dir, backupLimits: { maxEntries: 1 } });
    expect((await restore(few, zip)).json().message).toMatch(/too many entries/);
    await few.close();
    // A header that claims an impossible compression ratio is rejected outright.
    const forged = zip.slice();
    const view = new DataView(forged.buffer);
    for (let i = 0; i + 4 <= forged.length; i++) if (view.getUint32(i, true) === 0x02014b50) view.setUint32(i + 24, 200 * 1024 * 1024, true);
    expect((await restore(app, forged)).statusCode).toBe(400);
    expect((await app.inject('/api/documents')).json()).toEqual([]);
  });
});

describe('restore checks', () => {
  it('says what a restore would do, writes only what differs and keeps replaced versions', async () => {
    const a = createDocument('A');
    const b = createDocument('B');
    for (const d of [a, b]) await app.inject({ method: 'PUT', url: `/api/documents/${d.id}`, payload: d });
    const backup = (await app.inject('/api/backup')).rawPayload;
    const manifest = JSON.parse(new TextDecoder().decode(unzipSync(new Uint8Array(backup))['inkplot-backup.json']));
    expect(manifest).toMatchObject({ format: 'inkplot-backup', version: 1, items: { documents: 2 } });
    expect(manifest.contentHash).toMatch(/^[0-9a-f]{64}$/);

    await app.inject({ method: 'PUT', url: `/api/documents/${a.id}`, payload: { ...a, name: 'A, changed' } });
    const check = await app.inject(zipRequest(backup, '/api/restore?check=1'));
    expect(check.json()).toMatchObject({ ok: true, check: true, items: { documents: 2 }, restored: 1, replaced: 1, settings: false, settingsChanged: false, createdAt: manifest.createdAt });
    expect((await app.inject(`/api/documents/${a.id}`)).json().name).toBe('A, changed');

    expect((await app.inject(zipRequest(backup))).json()).toMatchObject({ check: false, restored: 1, replaced: 1 });
    expect((await app.inject(`/api/documents/${a.id}`)).json().name).toBe('A');
    // The replaced version stays in the version history, kept for good.
    const revs = (await app.inject(`/api/documents/${a.id}/revisions`)).json();
    expect(revs[0]).toMatchObject({ kept: true });
    expect((await app.inject(`/api/documents/${a.id}/revisions/${revs[0].id}`)).json().name).toBe('A, changed');
    // Nothing differs any more: nothing is written.
    expect((await app.inject(zipRequest(backup))).json()).toMatchObject({ restored: 0, replaced: 0 });

    // Settings: written only when they differ.
    await app.inject({ method: 'PUT', url: '/api/settings', payload: { theme: 'dark', language: 'de', defaultPrinterId: null } });
    const withSettings = (await app.inject('/api/backup')).rawPayload;
    expect((await app.inject(zipRequest(withSettings, '/api/restore?check=1'))).json()).toMatchObject({ restored: 0, settings: true, settingsChanged: false });
    await app.inject({ method: 'PUT', url: '/api/settings', payload: { theme: 'light', language: 'de', defaultPrinterId: null } });
    expect((await app.inject(zipRequest(withSettings, '/api/restore?check=1'))).json()).toMatchObject({ settings: true, settingsChanged: true });
    expect((await app.inject('/api/settings')).json().theme).toBe('light');
    await app.inject(zipRequest(withSettings));
    expect((await app.inject('/api/settings')).json().theme).toBe('dark');
  });

  it('does not count settings saved by an older version as changed', async () => {
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ theme: 'dark', language: 'de', defaultPrinterId: null }));
    const backup = (await app.inject('/api/backup')).rawPayload;
    expect((await app.inject(zipRequest(backup, '/api/restore?check=1'))).json()).toMatchObject({ settings: true, settingsChanged: false, restored: 0 });
  });

  it('refuses a damaged backup', async () => {
    const doc = createDocument('Original');
    await app.inject({ method: 'PUT', url: `/api/documents/${doc.id}`, payload: doc });
    const entries = unzipSync(new Uint8Array((await app.inject('/api/backup')).rawPayload));
    await app.inject({ method: 'DELETE', url: `/api/documents/${doc.id}` });
    // Valid data, but not what the backup's checksum covers.
    entries[`documents/${doc.id}.json`] = strToU8(JSON.stringify({ ...doc, name: 'Swapped' }));
    const r = await app.inject(zipRequest(zipSync(entries)));
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBe('backup-damaged');
    expect((await app.inject('/api/documents')).json()).toEqual([]);
  });
});

describe('version history', () => {
  const put = (a: FastifyInstance, doc: InkDocument) => a.inject({ method: 'PUT', url: `/api/documents/${doc.id}`, payload: doc });

  it('keeps replaced versions of documents, on request too, and deletes them with the document', async () => {
    const quick = await buildApp({ dataDir: dir, revisions: { every: 0 } });
    try {
      const doc = createDocument('v1');
      await put(quick, doc);
      expect((await quick.inject(`/api/documents/${doc.id}/revisions`)).json()).toEqual([]);
      await put(quick, { ...doc, name: 'v2' });
      await put(quick, { ...doc, name: 'v2' }); // unchanged: nothing to keep
      let revs = (await quick.inject(`/api/documents/${doc.id}/revisions`)).json();
      expect(revs).toEqual([expect.objectContaining({ kept: false, id: expect.stringMatching(/^\d+$/) })]);
      expect((await quick.inject(`/api/documents/${doc.id}/revisions/${revs[0].id}`)).json()).toEqual(doc);

      // Kept on request: the stored version, marked so it is never thinned; asking twice keeps it once.
      const kept = (await quick.inject({ method: 'POST', url: `/api/documents/${doc.id}/revisions` })).json();
      expect(kept).toMatchObject({ kept: true, id: expect.stringMatching(/^\d+-kept$/) });
      expect((await quick.inject({ method: 'POST', url: `/api/documents/${doc.id}/revisions` })).json().id).toBe(kept.id);
      revs = (await quick.inject(`/api/documents/${doc.id}/revisions`)).json();
      expect(revs.map((r: { kept: boolean }) => r.kept)).toEqual([true, false]);
      expect((await quick.inject(`/api/documents/${doc.id}/revisions/${kept.id}`)).json().name).toBe('v2');

      expect((await quick.inject(`/api/documents/${doc.id}/revisions/..%2F..%2Fsettings`)).statusCode).toBe(400);
      expect((await quick.inject(`/api/documents/${doc.id}/revisions/123`)).statusCode).toBe(404);
      expect((await quick.inject('/api/documents/nope/revisions')).statusCode).toBe(404);

      expect((await quick.inject({ method: 'DELETE', url: `/api/documents/${doc.id}/revisions` })).json()).toEqual({ ok: true });
      expect((await quick.inject(`/api/documents/${doc.id}/revisions`)).json()).toEqual([]);
      await put(quick, { ...doc, name: 'v3' });
      expect(fs.readdirSync(path.join(dir, '.revisions', 'documents', doc.id))).toHaveLength(1);
      await quick.inject({ method: 'DELETE', url: `/api/documents/${doc.id}` });
      expect(fs.existsSync(path.join(dir, '.revisions', 'documents', doc.id))).toBe(false);
    } finally {
      await quick.close();
    }
  });

  it('keeps at most one automatic version per ten minutes of saves', async () => {
    const doc = createDocument('v1');
    await put(app, doc);
    for (const name of ['v2', 'v3', 'v4']) await put(app, { ...doc, name });
    const list = async () => (await app.inject(`/api/documents/${doc.id}/revisions`)).json() as { id: string }[];
    expect(await list()).toHaveLength(1);
    // The stored version was saved eleven minutes after the kept one: the next save keeps it.
    const file = path.join(dir, 'documents', `${doc.id}.json`);
    const later = new Date(Date.now() + 11 * 60_000);
    fs.utimesSync(file, later, later);
    await put(app, { ...doc, name: 'v5' });
    const revs = await list();
    expect(revs).toHaveLength(2);
    expect((await app.inject(`/api/documents/${doc.id}/revisions/${revs[0]!.id}`)).json().name).toBe('v4');
  });

  it('has none for signatures, which are deleted for good', async () => {
    expect((await app.inject('/api/signatures/sig_1/revisions')).statusCode).toBe(404);
    expect(fs.existsSync(path.join(dir, '.revisions', 'signatures'))).toBe(false);
  });

  it('thins older versions and stays within its limits', () => {
    const hour = 3600_000;
    const day = 24 * hour;
    // Days are calendar days (UTC): noon, so "3 days ago" and an hour before that share one.
    const now = 400 * day + 12 * hour;
    const rev = (ago: number, kept = false, size = 10) => ({ savedAt: now - ago, kept, size });
    const recent = [rev(hour), rev(2 * hour), rev(20 * hour)];
    const days = [rev(3 * day), rev(3 * day + hour), rev(5 * day)];
    const weeks = [rev(100 * day), rev(101 * day), rev(200 * day, true)];
    const all = [...recent, ...days, ...weeks].sort((a, b) => b.savedAt - a.savedAt);
    const dropped = revisionsToDrop(all, now, DEFAULT_REVISION_POLICY);
    // The last day stays whole; one a day after that; one a week after 30 days; kept ones always stay.
    expect(dropped).toEqual([all.find((r) => r.savedAt === now - 3 * day - hour), all.find((r) => r.savedAt === now - 101 * day)].sort((a, b) => b!.savedAt - a!.savedAt));
    // Count and size limits drop the oldest first, but never the newest.
    expect(revisionsToDrop(all, now, { ...DEFAULT_REVISION_POLICY, maxCount: 2 }).length).toBe(all.length - 2);
    expect(revisionsToDrop([rev(hour, false, 500)], now, { ...DEFAULT_REVISION_POLICY, maxBytes: 100 })).toEqual([]);
  });
});

describe('backup folder', () => {
  let clock: number;
  let timed: FastifyInstance;
  const hour = 3600_000;
  beforeEach(async () => {
    clock = Date.parse('2026-12-01T08:00:00.000Z');
    timed = await buildApp({ dataDir: dir, now: () => clock });
  });
  afterEach(async () => {
    await timed.close();
  });
  const names = async () => ((await timed.inject('/api/backups')).json().backups as { name: string }[]).map((b) => b.name);

  it('backs up on schedule, only when something changed', async () => {
    const doc = createDocument('Daily');
    await timed.inject({ method: 'PUT', url: `/api/documents/${doc.id}`, payload: doc });
    expect((await timed.backups.runIfDue())?.name).toBe('inkplot-backup-2026-12-01-08-00-00.zip');
    expect(await timed.backups.runIfDue()).toBeNull(); // not due yet
    clock += 25 * hour;
    expect(await timed.backups.runIfDue()).toBeNull(); // due, but nothing changed
    await timed.inject({ method: 'PUT', url: `/api/documents/${doc.id}`, payload: { ...doc, name: 'Changed' } });
    clock += 5 * hour;
    expect(await timed.backups.runIfDue()).toBeNull(); // a day after the last look
    clock += 20 * hour;
    expect((await timed.backups.runIfDue())?.name).toBe('inkplot-backup-2026-12-03-10-00-00.zip');
    const status = (await timed.inject('/api/backups')).json();
    expect(status).toMatchObject({ dir: path.join(dir, 'backups'), lastError: null, next: '2026-12-04T10:00:00.000Z' });
    expect(status.backups.map((b: { name: string }) => b.name)).toEqual(['inkplot-backup-2026-12-03-10-00-00.zip', 'inkplot-backup-2026-12-01-08-00-00.zip']);

    await timed.inject({ method: 'PUT', url: '/api/settings', payload: { theme: 'system', language: 'en', defaultPrinterId: null, backups: { every: 'off', keep: 7 } } });
    clock += 30 * 24 * hour;
    await timed.inject({ method: 'PUT', url: `/api/documents/${doc.id}`, payload: { ...doc, name: 'Again' } });
    expect(await timed.backups.runIfDue()).toBeNull();
    expect((await timed.inject('/api/backups')).json().next).toBeNull();
  });

  it('keeps the newest backups, serves, restores and deletes them', async () => {
    const doc = createDocument('Kept');
    await timed.inject({ method: 'PUT', url: `/api/documents/${doc.id}`, payload: doc });
    await timed.inject({ method: 'PUT', url: '/api/settings', payload: { theme: 'system', language: 'en', defaultPrinterId: null, backups: { every: 'week', keep: 2 } } });
    for (let i = 0; i < 3; i++) {
      expect((await timed.inject({ method: 'POST', url: '/api/backups' })).statusCode).toBe(200);
      clock += hour;
    }
    const kept = await names();
    expect(kept).toEqual(['inkplot-backup-2026-12-01-10-00-00.zip', 'inkplot-backup-2026-12-01-09-00-00.zip']);
    // Two in the same second get different names.
    clock -= hour;
    await timed.inject({ method: 'POST', url: '/api/backups' });
    expect((await names())[0]).toBe('inkplot-backup-2026-12-01-10-00-00-2.zip');

    const zip = await timed.inject(`/api/backups/${kept[0]}`);
    expect(zip.headers['content-type']).toBe('application/zip');
    expect(Object.keys(unzipSync(new Uint8Array(zip.rawPayload)))).toContain(`documents/${doc.id}.json`);
    await timed.inject({ method: 'DELETE', url: `/api/documents/${doc.id}` });
    expect((await timed.inject({ method: 'POST', url: `/api/backups/${kept[0]}/restore?check=1` })).json()).toMatchObject({ check: true, restored: 1, replaced: 0 });
    expect((await timed.inject(`/api/documents/${doc.id}`)).statusCode).toBe(404);
    expect((await timed.inject({ method: 'POST', url: `/api/backups/${kept[0]}/restore` })).json()).toMatchObject({ check: false, restored: 1 });
    expect((await timed.inject(`/api/documents/${doc.id}`)).json().name).toBe('Kept');

    expect((await timed.inject('/api/backups/..%2Fsettings.json')).statusCode).toBe(400);
    expect((await timed.inject('/api/backups/inkplot-backup-2020-01-01-00-00-00.zip')).statusCode).toBe(404);
    expect((await timed.inject({ method: 'DELETE', url: `/api/backups/${kept[0]}` })).json()).toEqual({ ok: true });
    expect(await names()).not.toContain(kept[0]);
    // Other files in the folder are left alone.
    fs.writeFileSync(path.join(dir, 'backups', 'notes.txt'), 'mine');
    await timed.inject({ method: 'POST', url: '/api/backups' });
    expect(fs.readFileSync(path.join(dir, 'backups', 'notes.txt'), 'utf8')).toBe('mine');
  });

  it('reports a failed backup and tries again at the next look', async () => {
    // A folder where a document file should be: reading it fails.
    fs.mkdirSync(path.join(dir, 'documents', 'broken.json'));
    expect(await timed.backups.runIfDue()).toBeNull();
    expect((await timed.inject('/api/backups')).json().lastError).toMatchObject({ at: '2026-12-01T08:00:00.000Z', message: expect.any(String) });
    fs.rmdirSync(path.join(dir, 'documents', 'broken.json'));
    clock += 15 * 60_000;
    expect(await timed.backups.runIfDue()).not.toBeNull();
    expect((await timed.inject('/api/backups')).json().lastError).toBeNull();
  });

  it('checks the schedule and writes to the folder it is given', async () => {
    const bad = (backups: unknown) => timed.inject({ method: 'PUT', url: '/api/settings', payload: { theme: 'system', language: 'en', defaultPrinterId: null, backups } });
    expect((await bad({ every: 'hourly', keep: 7 })).statusCode).toBe(422);
    expect((await bad({ every: 'day', keep: 0 })).statusCode).toBe(422);
    expect((await bad({ every: 'day', keep: 1.5 })).statusCode).toBe(422);
    const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'inkplot-backups-'));
    const other = await buildApp({ dataDir: dir, backupDir: elsewhere });
    try {
      other.backups.start(20, 5);
      for (let i = 0; i < 100 && !fs.readdirSync(elsewhere).some((n) => n.endsWith('.zip')); i++) await new Promise((r) => setTimeout(r, 20));
      expect(fs.readdirSync(elsewhere).filter((n) => n.endsWith('.zip'))).toHaveLength(1);
    } finally {
      await other.close();
      fs.rmSync(elsewhere, { recursive: true, force: true });
    }
  });
});

describe('requests from other sites', () => {
  it('refuses changes that a browser marks as coming from another site', async () => {
    const put = (headers: Record<string, string>) => app.inject({ method: 'PUT', url: '/api/settings', headers, payload: { theme: 'dark', language: 'de', defaultPrinterId: null } });
    expect((await put({ 'sec-fetch-site': 'cross-site' })).statusCode).toBe(403);
    expect((await put({ 'sec-fetch-site': 'same-site' })).statusCode).toBe(403);
    expect((await put({ 'sec-fetch-site': 'same-origin' })).statusCode).toBe(200);
    expect((await put({ origin: 'http://evil.example' })).statusCode).toBe(403);
    expect((await put({ origin: 'null' })).statusCode).toBe(403);
    expect((await put({ origin: 'http://localhost:80', host: 'localhost:80' })).statusCode).toBe(200);
    expect((await put({})).statusCode).toBe(200);
    // Reading is not affected.
    expect((await app.inject({ url: '/api/settings', headers: { 'sec-fetch-site': 'cross-site' } })).statusCode).toBe(200);
    // The router decodes "%61" to "a": the check must not depend on how the path is written.
    const encoded = await app.inject({ method: 'PUT', url: '/%61pi/settings', headers: { 'sec-fetch-site': 'cross-site' }, payload: { theme: 'dark', language: 'de', defaultPrinterId: null } });
    expect(encoded.statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/api/restore', headers: { 'sec-fetch-site': 'cross-site', 'content-type': 'application/zip' }, payload: Buffer.from('PK') })).statusCode).toBe(403);
  });
});

describe('saved pens', () => {
  const base = { theme: 'dark', language: 'de', defaultPrinterId: null };
  const fine = { id: 'pen_fine', name: 'Fineliner', color: '#1a2b3c', width: 0.3 };

  it('keeps a validated pen library with the settings', async () => {
    expect((await app.inject('/api/settings')).json().pens).toEqual([]);
    const saved = await app.inject({ method: 'PUT', url: '/api/settings', payload: { ...base, pens: [fine] } });
    expect(saved.json().pens).toEqual([fine]);
    expect((await app.inject('/api/settings')).json()).toEqual({ ...base, pens: [fine], papers: [], backups: { every: 'day', keep: 7 } });
    // An older client without the field keeps the library; an empty list clears it.
    expect((await app.inject({ method: 'PUT', url: '/api/settings', payload: { ...base, theme: 'light' } })).json().pens).toEqual([fine]);
    expect((await app.inject({ method: 'PUT', url: '/api/settings', payload: { ...base, pens: [] } })).json().pens).toEqual([]);
    for (const bad of [[{ ...fine, color: 'red' }], [fine, fine], [{ ...fine, width: 0 }], [{ ...fine, id: '../x' }], Array.from({ length: 65 }, (_, i) => ({ ...fine, id: `p${i}` }))]) {
      expect((await app.inject({ method: 'PUT', url: '/api/settings', payload: { ...base, pens: bad } })).statusCode).toBe(422);
    }
  });

  it('keeps paper types the same way', async () => {
    const card = { id: 'paper_card', name: 'Card', thickness: 0.35, drawSpeed: 15 };
    await app.inject({ method: 'PUT', url: '/api/settings', payload: { ...base, pens: [fine], papers: [card] } });
    expect((await app.inject({ method: 'PUT', url: '/api/settings', payload: { ...base, pens: [] } })).json()).toMatchObject({ pens: [], papers: [card] });
    expect((await app.inject({ method: 'PUT', url: '/api/settings', payload: base })).json()).toMatchObject({ pens: [], papers: [card] });
    const bad = await app.inject({ method: 'PUT', url: '/api/settings', payload: { ...base, papers: [{ ...card, thickness: 9 }] } });
    expect(bad.statusCode).toBe(422);
    expect((await app.inject('/api/settings')).json().papers).toEqual([card]);
  });

  it('goes into backups and comes back', async () => {
    await app.inject({ method: 'PUT', url: '/api/settings', payload: { ...base, pens: [fine] } });
    const zip = new Uint8Array((await app.inject('/api/backup')).rawPayload);
    await app.inject({ method: 'PUT', url: '/api/settings', payload: { ...base, pens: [] } });
    expect((await app.inject({ method: 'POST', url: '/api/restore', headers: { 'content-type': 'application/zip' }, payload: Buffer.from(zip) })).statusCode).toBe(200);
    expect((await app.inject('/api/settings')).json().pens).toEqual([fine]);
  });
});
