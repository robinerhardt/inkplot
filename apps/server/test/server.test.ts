// SPDX-License-Identifier: AGPL-3.0-only
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { strToU8, unzipSync, zipSync } from 'fflate';
import type { FastifyInstance } from 'fastify';
import { createDocument, createProfile, sidewinderX1Template } from '@inkplot/core';
import { buildApp } from '../src/app.js';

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
    expect((await app.inject('/api/settings')).json()).toEqual({ theme: 'system', language: 'en', defaultPrinterId: null, pens: [], papers: [] });
    await app.inject({ method: 'PUT', url: '/api/settings', payload: { theme: 'dark', language: 'de', defaultPrinterId: null } });
    expect((await app.inject('/api/settings')).json().language).toBe('de');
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
      'inkplot-backup.json': strToU8('{}'),
      [`documents/${good.id}.json`]: strToU8(JSON.stringify(good)),
      'documents/evil.json': strToU8(JSON.stringify({ ...createDocument(), id: 'evil', pages: [] })),
    });
    const r = await app.inject({ method: 'POST', url: '/api/restore', headers: { 'content-type': 'application/zip' }, payload: Buffer.from(zip) });
    expect(r.statusCode).toBe(422);
    expect((await app.inject('/api/documents')).json()).toEqual([]);
    const notZip = await app.inject({ method: 'POST', url: '/api/restore', headers: { 'content-type': 'application/zip' }, payload: Buffer.from('hello') });
    expect(notZip.statusCode).toBe(400);
    const traversal = zipSync({ 'inkplot-backup.json': strToU8('{}'), '../../outside.json': strToU8('{}') });
    const t = await app.inject({ method: 'POST', url: '/api/restore', headers: { 'content-type': 'application/zip' }, payload: Buffer.from(traversal) });
    expect(t.json().skipped).toEqual(['../../outside.json']);
    expect(fs.existsSync(path.join(dir, '..', '..', 'outside.json'))).toBe(false);
  });

  it('enforces decompression limits before inflating (zip bombs)', async () => {
    const restore = (a: FastifyInstance, zip: Uint8Array) =>
      a.inject({ method: 'POST', url: '/api/restore', headers: { 'content-type': 'application/zip' }, payload: Buffer.from(zip) });
    const doc = createDocument('padding');
    const zip = zipSync({ 'inkplot-backup.json': strToU8('{}'), [`documents/${doc.id}.json`]: strToU8(JSON.stringify(doc) + ' '.repeat(5000)) });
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
    expect((await app.inject('/api/settings')).json()).toEqual({ ...base, pens: [fine], papers: [] });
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
