// SPDX-License-Identifier: AGPL-3.0-only
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import {
  summarizeDocument,
  summarizePrinter,
  summarizeProfile,
  summarizeSignature,
  validateDocument,
  validateKanjiVgFont,
  validatePrinterProfile,
  validateProfile,
  validatePaperTypes,
  validateSavedPens,
  validateSignature,
  ValidationError,
  type DocumentSummary,
  type HandwritingProfile,
  type InkDocument,
  type PaperType,
  type Pen,
  type PrinterProfile,
  type PrinterSummary,
  type ProfileSummary,
  type SignatureRecord,
  type SignatureSummary,
} from '@inkplot/core';
import { LinkError, registerLinkRoutes } from './links.js';
import { registerAuth } from './auth.js';
import { BadRequestError, ConflictError, etagOf, JsonCollection, NotFoundError, writeFileAtomic } from './store.js';

export interface AppConfig {
  dataDir: string;
  /** Built web app directory; omitted in API-only/dev mode. */
  webDir?: string;
  /** Max request body in bytes. */
  bodyLimit?: number;
  logger?: boolean;
  version?: string;
  /** Where users can obtain the Corresponding Source (AGPL-3.0 §13). Operators of modified versions must point this at their source. */
  sourceUrl?: string;
  /** Limits for restoring backups (defaults below); mainly for tests. */
  backupLimits?: Partial<BackupLimits>;
  /** Hosts of OctoPrint / Moonraker servers InkPlot may contact (INKPLOT_PRINTER_HOSTS); empty or absent: printer connections are off. */
  printerHosts?: readonly string[];
  /** Login password (INKPLOT_PASSWORD / INKPLOT_PASSWORD_FILE); null or absent: no login. */
  password?: string | null;
  /** Proxies whose X-Forwarded-* headers are believed (INKPLOT_TRUST_PROXY); none by default. */
  trustProxy?: boolean | readonly string[];
  /** Clock for login sessions and limits (tests). */
  now?: () => number;
}

export interface Settings {
  theme: 'system' | 'light' | 'dark';
  language: 'en' | 'de' | 'ja';
  defaultPrinterId: string | null;
  /** Saved pens, to add to any document. */
  pens: Pen[];
  /** Paper types to choose in Plot Studio. */
  papers: PaperType[];
}

const DEFAULT_SETTINGS: Settings = { theme: 'system', language: 'en', defaultPrinterId: null, pens: [], papers: [] };

/** Lists kept with the settings; a client that leaves one out keeps the stored one. */
const SETTINGS_LISTS = ['pens', 'papers'] as const;

function validateSettings(data: unknown): Settings {
  if (typeof data !== 'object' || data === null) throw new ValidationError(['$: expected object']);
  const d = data as Record<string, unknown>;
  const issues: string[] = [];
  if (!['system', 'light', 'dark'].includes(d.theme as string)) issues.push('$.theme: invalid');
  if (!['en', 'de', 'ja'].includes(d.language as string)) issues.push('$.language: invalid');
  if (d.defaultPrinterId !== null && (typeof d.defaultPrinterId !== 'string' || d.defaultPrinterId.length > 64)) issues.push('$.defaultPrinterId: invalid');
  const list = <T>(v: unknown, validate: (v: unknown) => T[]): T[] => {
    if (v === undefined) return [];
    try {
      return validate(v);
    } catch (e) {
      if (!(e instanceof ValidationError)) throw e;
      issues.push(...e.issues);
      return [];
    }
  };
  const pens = list(d.pens, validateSavedPens);
  const papers = list(d.papers, validatePaperTypes);
  if (issues.length) throw new ValidationError(issues);
  return { theme: d.theme as Settings['theme'], language: d.language as Settings['language'], defaultPrinterId: d.defaultPrinterId as string | null, pens, papers };
}

export interface BackupLimits {
  maxEntries: number;
  maxEntryBytes: number;
  maxTotalBytes: number;
}
/**
 * Decompression limits for restores. They are checked against the sizes declared in the
 * archive before anything is inflated; fflate additionally rejects impossible compression
 * ratios and never writes more than the declared size, so a lying header cannot exceed them.
 */
export const DEFAULT_BACKUP_LIMITS: BackupLimits = { maxEntries: 20_000, maxEntryBytes: 128 * 1024 * 1024, maxTotalBytes: 1024 * 1024 * 1024 };

/** Whether an Origin header names this server, default ports ignored ("null" and garbage never do). */
function sameOrigin(origin: string, host: string): boolean {
  try {
    const o = new URL(origin);
    return !!o.host && o.host === new URL(`${o.protocol}//${host}`).host;
  } catch {
    return false;
  }
}

export const DEFAULT_SOURCE_URL = 'https://github.com/robinerhardt/inkplot';

export async function buildApp(config: AppConfig): Promise<FastifyInstance> {
  const BACKUP_LIMITS: BackupLimits = { ...DEFAULT_BACKUP_LIMITS, ...config.backupLimits };
  const app = Fastify({
    logger: config.logger ?? false,
    bodyLimit: config.bodyLimit ?? 64 * 1024 * 1024,
    // Behind a reverse proxy the client's address and scheme come from X-Forwarded-*, which any
    // client can send: only proxies named in INKPLOT_TRUST_PROXY are believed.
    trustProxy: typeof config.trustProxy === 'boolean' ? config.trustProxy : config.trustProxy?.length ? [...config.trustProxy] : false,
  });
  await fs.mkdir(config.dataDir, { recursive: true, mode: 0o700 });

  const documents = new JsonCollection<InkDocument, DocumentSummary>(config.dataDir, {
    name: 'documents',
    validate: validateDocument,
    idOf: (d) => d.id,
    summarize: summarizeDocument,
  });
  const profiles = new JsonCollection<HandwritingProfile, ProfileSummary>(config.dataDir, {
    name: 'profiles',
    validate: validateProfile,
    idOf: (p) => p.id,
    summarize: summarizeProfile,
  });
  const printers = new JsonCollection<PrinterProfile, PrinterSummary>(config.dataDir, {
    name: 'printers',
    validate: validatePrinterProfile,
    idOf: (p) => p.id,
    summarize: summarizePrinter,
  });
  // Reusable documents; "new from template" copies one into documents.
  const templates = new JsonCollection<InkDocument, DocumentSummary>(config.dataDir, {
    name: 'templates',
    validate: validateDocument,
    idOf: (d) => d.id,
    summarize: summarizeDocument,
  });
  // Signatures are deleted for good, never kept in the trash.
  const signatures = new JsonCollection<SignatureRecord, SignatureSummary>(config.dataDir, {
    name: 'signatures',
    validate: validateSignature,
    idOf: (s) => s.id,
    summarize: summarizeSignature,
    hardDelete: true,
  });
  const collections = { documents, templates, profiles, printers, signatures } as const;
  const BACKUP_ENTRY = new RegExp(`^(${Object.keys(collections).join('|')})/([A-Za-z0-9_-]{1,64})\\.json$`);
  for (const c of Object.values(collections)) await c.init();
  const settingsFile = path.join(config.dataDir, 'settings.json');
  /** The user's own copy of KanjiVG (CC BY-SA 3.0), imported in Settings; never shipped with InkPlot. */
  const kanjiVgFile = path.join(config.dataDir, 'kanjivg.json');

  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('Cross-Origin-Opener-Policy', 'same-origin');
    reply.header(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; worker-src 'self' blob:; connect-src 'self'; object-src 'none'; frame-ancestors 'self'; base-uri 'self'",
    );
    return payload;
  });

  // Cross-site request forgery: browsers say where a request comes from. Changes must come from
  // InkPlot's own pages; another site open in the same browser must not be able to start a plot.
  // Clients that send neither header (scripts, curl) are not browsers acting for another site.
  // Every path: the router decodes "/%61pi/…" to "/api/…", so a prefix test could be sidestepped.
  app.addHook('onRequest', async (req, reply) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return;
    const site = req.headers['sec-fetch-site'];
    if (site !== undefined) {
      if (site === 'same-origin' || site === 'none') return;
      return reply.code(403).send({ error: 'cross-site', message: 'Changes are only accepted from InkPlot itself' });
    }
    const origin = req.headers.origin;
    if (origin === undefined) return;
    if (!sameOrigin(origin, req.host)) return reply.code(403).send({ error: 'cross-site', message: 'Changes are only accepted from InkPlot itself' });
  });

  // Optional login; before any route, so every /api/ route is covered.
  await registerAuth(app, { dataDir: config.dataDir, password: config.password ?? null, ...(config.now ? { now: config.now } : {}) });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof LinkError) return reply.code(err.status).send({ error: err.code, params: err.params, message: err.message, ...(err.issues ? { issues: err.issues } : {}) });
    if (err instanceof NotFoundError) return reply.code(404).send({ error: 'not_found', message: err.message });
    if (err instanceof ConflictError) return reply.code(412).header('ETag', err.etag).send({ error: 'conflict', message: err.message, etag: err.etag });
    if (err instanceof BadRequestError) return reply.code(400).send({ error: 'bad_request', message: err.message });
    if (err instanceof ValidationError) return reply.code(422).send({ error: 'invalid', message: 'Validation failed', issues: err.issues.slice(0, 50) });
    if (err instanceof SyntaxError) return reply.code(400).send({ error: 'bad_json', message: 'Malformed JSON' });
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) return reply.code(status).send({ error: 'request', message: (err as Error).message });
    req.log.error(err);
    return reply.code(500).send({ error: 'internal', message: 'Internal server error' });
  });

  app.get('/api/health', async () => ({
    ok: true,
    version: config.version ?? '0.1.0',
    license: 'AGPL-3.0-only',
    sourceUrl: config.sourceUrl ?? DEFAULT_SOURCE_URL,
  }));

  for (const [name, col] of Object.entries(collections)) {
    const c = col as JsonCollection<unknown, unknown>;
    app.get(`/api/${name}`, async () => c.list());
    app.get<{ Params: { id: string } }>(`/api/${name}/:id`, async (req, reply) => {
      const raw = await c.getRaw(req.params.id);
      reply.type('application/json').header('ETag', etagOf(raw)).header('Cache-Control', 'no-store');
      return raw;
    });
    app.put<{ Params: { id: string } }>(`/api/${name}/:id`, async (req, reply) => {
      const { etag } = await c.put(req.params.id, req.body, req.headers['if-match']);
      reply.header('ETag', etag);
      return { ok: true, etag };
    });
    // Soft delete: the file is moved to .trash/<collection>/ and can be recovered by hand.
    app.delete<{ Params: { id: string } }>(`/api/${name}/:id`, async (req) => {
      await c.remove(req.params.id, req.headers['if-match']);
      return { ok: true };
    });
  }

  const readSettings = async (): Promise<Settings> => {
    try {
      return validateSettings(JSON.parse(await fs.readFile(settingsFile, 'utf8')));
    } catch {
      return DEFAULT_SETTINGS;
    }
  };
  app.get('/api/settings', readSettings);
  app.put('/api/settings', async (req) => {
    const s = validateSettings(req.body);
    // A client that does not know a list (an older version, or a change it saved offline before) keeps it.
    const body = req.body as Record<string, unknown>;
    if (SETTINGS_LISTS.some((k) => body[k] === undefined)) {
      const stored = await readSettings();
      for (const k of SETTINGS_LISTS) if (body[k] === undefined) (s[k] as unknown[]) = stored[k];
    }
    await writeFileAtomic(settingsFile, JSON.stringify(s));
    return s;
  });

  app.get('/api/kanjivg/info', async () => {
    if (!existsSync(kanjiVgFile)) throw new NotFoundError('No KanjiVG import');
    const f = validateKanjiVgFont(JSON.parse(await fs.readFile(kanjiVgFile, 'utf8')));
    return { source: f.source, importedAt: f.importedAt, characters: Object.keys(f.glyphs).length, attribution: f.attribution };
  });
  /** Several megabytes: browsers revalidate it with If-None-Match instead of loading it on every start. */
  app.get('/api/kanjivg', async (req, reply) => {
    if (!existsSync(kanjiVgFile)) throw new NotFoundError('No KanjiVG import');
    const st = await fs.stat(kanjiVgFile);
    const etag = `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
    reply.header('ETag', etag).header('Cache-Control', 'no-cache');
    if (req.headers['if-none-match'] === etag) return reply.code(304).send();
    reply.type('application/json');
    return fs.readFile(kanjiVgFile);
  });
  app.put('/api/kanjivg', async (req) => {
    const f = validateKanjiVgFont(req.body);
    await writeFileAtomic(kanjiVgFile, JSON.stringify(f));
    return { ok: true, characters: Object.keys(f.glyphs).length };
  });
  app.delete('/api/kanjivg', async () => {
    await fs.rm(kanjiVgFile, { force: true });
    return { ok: true };
  });

  /** Full backup: a zip of every collection plus settings. */
  app.get('/api/backup', async (_req, reply) => {
    const files: Record<string, Uint8Array> = {};
    for (const [name, col] of Object.entries(collections)) {
      const c = col as JsonCollection<unknown, unknown>;
      for (const id of await c.ids()) files[`${name}/${id}.json`] = strToU8(await c.getRaw(id));
    }
    if (existsSync(settingsFile)) files['settings.json'] = await fs.readFile(settingsFile);
    if (existsSync(kanjiVgFile)) files['kanjivg.json'] = await fs.readFile(kanjiVgFile);
    files['inkplot-backup.json'] = strToU8(JSON.stringify({ format: 'inkplot-backup', version: 1, createdAt: new Date().toISOString() }));
    const zip = zipSync(files, { level: 6 });
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    reply.header('Content-Disposition', `attachment; filename="inkplot-backup-${stamp}.zip"`);
    reply.type('application/zip');
    return Buffer.from(zip);
  });

  app.addContentTypeParser(['application/zip', 'application/octet-stream'], { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

  /** Restore: validates every entry before writing anything; existing items with the same id are overwritten. */
  app.post('/api/restore', async (req) => {
    const body = req.body;
    if (!(body instanceof Buffer)) throw new BadRequestError('Upload the backup as application/zip');
    let count = 0;
    let total = 0;
    let entries: Record<string, Uint8Array>;
    try {
      entries = unzipSync(new Uint8Array(body), {
        filter: (f) => {
          if (++count > BACKUP_LIMITS.maxEntries) throw new BadRequestError('Backup has too many entries');
          if (f.originalSize > BACKUP_LIMITS.maxEntryBytes) throw new BadRequestError(`Backup entry too large: ${f.name}`);
          total += f.originalSize;
          if (total > BACKUP_LIMITS.maxTotalBytes) throw new BadRequestError('Backup expands beyond the size limit');
          return true;
        },
      });
    } catch (e) {
      if (e instanceof BadRequestError) throw e;
      throw new BadRequestError('Not a valid zip archive');
    }
    if (!entries['inkplot-backup.json']) throw new BadRequestError('Not an InkPlot backup (inkplot-backup.json missing)');
    const plan: { col: JsonCollection<unknown, unknown>; id: string; data: unknown }[] = [];
    let settings: Settings | null = null;
    let kanjiVg: unknown = null;
    const skipped: string[] = [];
    for (const [name, data] of Object.entries(entries)) {
      if (name === 'inkplot-backup.json') continue;
      if (name === 'settings.json') {
        settings = validateSettings(JSON.parse(strFromU8(data)));
        continue;
      }
      if (name === 'kanjivg.json') {
        kanjiVg = validateKanjiVgFont(JSON.parse(strFromU8(data)));
        continue;
      }
      const m = BACKUP_ENTRY.exec(name);
      if (!m) {
        skipped.push(name);
        continue;
      }
      const col = collections[m[1] as keyof typeof collections] as JsonCollection<unknown, unknown>;
      const parsed = col.spec.validate(JSON.parse(strFromU8(data)));
      if (col.spec.idOf(parsed) !== m[2]) throw new BadRequestError(`Id mismatch in ${name}`);
      plan.push({ col, id: m[2]!, data: parsed });
    }
    for (const p of plan) await p.col.put(p.id, p.data);
    if (settings) await writeFileAtomic(settingsFile, JSON.stringify(settings));
    if (kanjiVg) await writeFileAtomic(kanjiVgFile, JSON.stringify(kanjiVg));
    return { ok: true, restored: plan.length, skipped };
  });

  await registerLinkRoutes(app, { dataDir: config.dataDir, hosts: config.printerHosts ?? [], getPrinter: (id) => printers.get(id) });

  if (config.webDir && existsSync(config.webDir)) {
    await app.register(fastifyStatic, { root: config.webDir, prefix: '/', index: ['index.html'] });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'not_found', message: 'Unknown API route' });
      return reply.sendFile('index.html');
    });
  } else {
    app.setNotFoundHandler((_req, reply) => reply.code(404).send({ error: 'not_found', message: 'Not found' }));
  }
  return app;
}
