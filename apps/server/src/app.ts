// SPDX-License-Identifier: AGPL-3.0-only
import metadata from '../package.json' with { type: 'json' };
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import { strFromU8, strToU8, unzipSync } from 'fflate';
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
import { BackupFolder, contentHash, fileStamp, makeArchive, MANIFEST, validateBackupSchedule, type BackupManifest, type BackupSchedule } from './backups.js';
import { BadRequestError, ConflictError, etagOf, JsonCollection, NotFoundError, writeFileAtomic, type RevisionPolicy } from './store.js';

declare module 'fastify' {
  interface FastifyInstance {
    /** The backup folder; main.ts starts its schedule. */
    backups: BackupFolder;
  }
}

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
  /** Clock for login sessions, limits, version history and backups (tests). */
  now?: () => number;
  /** Folder for scheduled backups (INKPLOT_BACKUP_DIR); defaults to `backups` in the data folder. */
  backupDir?: string;
  /** Version history limits (defaults in store.ts); mainly for tests. */
  revisions?: Partial<RevisionPolicy>;
}

export interface Settings {
  theme: 'system' | 'light' | 'dark';
  language: 'en' | 'de' | 'ja';
  defaultPrinterId: string | null;
  /** Saved pens, to add to any document. */
  pens: Pen[];
  /** Paper types to choose in Plot Studio. */
  papers: PaperType[];
  /** Scheduled backups to the backup folder. */
  backups: BackupSchedule;
}

const DEFAULT_SETTINGS: Settings = { theme: 'system', language: 'en', defaultPrinterId: null, pens: [], papers: [], backups: validateBackupSchedule(undefined, []) };

/** Settings added later; a client that leaves one out (older, or offline since) keeps the stored one. */
const SETTINGS_KEPT = ['pens', 'papers', 'backups'] as const;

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
  const backups = validateBackupSchedule(d.backups, issues);
  if (issues.length) throw new ValidationError(issues);
  return { theme: d.theme as Settings['theme'], language: d.language as Settings['language'], defaultPrinterId: d.defaultPrinterId as string | null, pens, papers, backups };
}

/** What a restore wrote, or with `check` would write. */
export interface RestoreResult {
  ok: true;
  /** Only checked: nothing was written. */
  check: boolean;
  /** When the backup was made, from its manifest. */
  createdAt: string | null;
  /** Items in the backup, per collection. */
  items: Record<string, number>;
  /** Items that are new here or differ: the ones written. */
  restored: number;
  /** Of those, items that exist here and are replaced (their current version goes to the version history). */
  replaced: number;
  /** The backup has settings, and whether they differ from the ones here. */
  settings: boolean;
  settingsChanged: boolean;
  /** The backup has a KanjiVG import, and whether it differs from the one here. */
  kanjiVg: boolean;
  kanjiVgChanged: boolean;
  /** Entries that are not InkPlot data, left out. */
  skipped: string[];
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

  const history = { ...(config.revisions ? { revisions: config.revisions } : {}), ...(config.now ? { now: config.now } : {}) };
  const documents = new JsonCollection<InkDocument, DocumentSummary>(
    config.dataDir,
    { name: 'documents', validate: validateDocument, idOf: (d) => d.id, summarize: summarizeDocument, revisions: true },
    history,
  );
  const profiles = new JsonCollection<HandwritingProfile, ProfileSummary>(
    config.dataDir,
    { name: 'profiles', validate: validateProfile, idOf: (p) => p.id, summarize: summarizeProfile, revisions: true },
    history,
  );
  const printers = new JsonCollection<PrinterProfile, PrinterSummary>(
    config.dataDir,
    { name: 'printers', validate: validatePrinterProfile, idOf: (p) => p.id, summarize: summarizePrinter, revisions: true },
    history,
  );
  // Reusable documents; "new from template" copies one into documents.
  const templates = new JsonCollection<InkDocument, DocumentSummary>(
    config.dataDir,
    { name: 'templates', validate: validateDocument, idOf: (d) => d.id, summarize: summarizeDocument, revisions: true },
    history,
  );
  // Signatures are deleted for good, never kept in the trash or a version history.
  const signatures = new JsonCollection<SignatureRecord, SignatureSummary>(config.dataDir, {
    name: 'signatures',
    validate: validateSignature,
    idOf: (s) => s.id,
    summarize: summarizeSignature,
    hardDelete: true,
  });
  const collections = { documents, templates, profiles, printers, signatures } as const;
  // eslint-disable-next-line security/detect-non-literal-regexp -- only the fixed collection keys above
  const BACKUP_ENTRY = new RegExp(`^(${Object.keys(collections).join('|')})/([A-Za-z0-9_-]{1,64})\\.json$`);
  for (const c of Object.values(collections)) await c.init();
  const settingsFile = path.join(config.dataDir, 'settings.json');
  /** The user's own copy of KanjiVG (CC BY-SA 3.0), imported in Settings; never shipped with InkPlot. */
  const kanjiVgFile = path.join(config.dataDir, 'kanjivg.json');

  app.addHook('onSend', async (req, reply, payload) => {
    // Includes lists, backup downloads and error responses. Offline copies are explicit.
    if (req.routeOptions.url?.startsWith('/api/')) reply.header('Cache-Control', 'no-store');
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
    if (err instanceof BadRequestError) return reply.code(400).send({ error: err.code, message: err.message });
    if (err instanceof ValidationError) return reply.code(422).send({ error: 'invalid', message: 'Validation failed', issues: err.issues.slice(0, 50) });
    if (err instanceof SyntaxError) return reply.code(400).send({ error: 'bad_json', message: 'Malformed JSON' });
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) return reply.code(status).send({ error: 'request', message: (err as Error).message });
    req.log.error(err);
    return reply.code(500).send({ error: 'internal', message: 'Internal server error' });
  });

  app.get('/api/health', async () => ({
    ok: true,
    version: config.version ?? metadata.version,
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
    if (!c.revisionsDir) continue;
    // Version history: list, read one, keep the stored version now, delete all.
    app.get<{ Params: { id: string } }>(`/api/${name}/:id/revisions`, async (req) => c.revisions(req.params.id));
    app.get<{ Params: { id: string; rev: string } }>(`/api/${name}/:id/revisions/:rev`, async (req, reply) => {
      const raw = await c.revision(req.params.id, req.params.rev);
      reply.type('application/json').header('Cache-Control', 'no-store');
      return raw;
    });
    app.post<{ Params: { id: string } }>(`/api/${name}/:id/revisions`, async (req) => c.keepRevision(req.params.id));
    app.delete<{ Params: { id: string } }>(`/api/${name}/:id/revisions`, async (req) => {
      await c.clearRevisions(req.params.id);
      return { ok: true };
    });
  }

  const readSettings = async (language: Settings['language'] = 'en'): Promise<Settings> => {
    try {
      return validateSettings(JSON.parse(await fs.readFile(settingsFile, 'utf8')));
    } catch {
      return { ...DEFAULT_SETTINGS, language };
    }
  };
  app.get('/api/settings', async (req, reply) => {
    // Match navigator.language on first use. Never persist a preference on a GET.
    reply.header('Vary', 'Accept-Language');
    const primary = req.headers['accept-language']?.split(/[-_,;]/, 1)[0]?.trim().toLowerCase();
    return readSettings(primary === 'ja' || primary === 'de' ? primary : 'en');
  });
  app.put('/api/settings', async (req) => {
    const s = validateSettings(req.body);
    // A client that does not know a list (an older version, or a change it saved offline before) keeps it.
    const body = req.body as Record<string, unknown>;
    if (SETTINGS_KEPT.some((k) => body[k] === undefined)) {
      const stored = await readSettings();
      for (const k of SETTINGS_KEPT) if (body[k] === undefined) Object.assign(s, { [k]: stored[k] });
    }
    await writeFileAtomic(settingsFile, JSON.stringify(s));
    return s;
  });

  app.get('/api/kanjivg/info', async () => {
    if (!existsSync(kanjiVgFile)) throw new NotFoundError('No KanjiVG import');
    const f = validateKanjiVgFont(JSON.parse(await fs.readFile(kanjiVgFile, 'utf8')));
    return { source: f.source, importedAt: f.importedAt, characters: Object.keys(f.glyphs).length, attribution: f.attribution };
  });
  /** Support explicit conditional requests without leaving imported data in the HTTP cache. */
  app.get('/api/kanjivg', async (req, reply) => {
    if (!existsSync(kanjiVgFile)) throw new NotFoundError('No KanjiVG import');
    const st = await fs.stat(kanjiVgFile);
    const etag = `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
    reply.header('ETag', etag);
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

  /** Everything a backup holds: every collection, settings and the KanjiVG import (archive path → contents). */
  const backupFiles = async (): Promise<Record<string, Uint8Array>> => {
    const files: Record<string, Uint8Array> = {};
    for (const [name, col] of Object.entries(collections)) {
      const c = col as JsonCollection<unknown, unknown>;
      for (const id of await c.ids()) {
        try {
          files[`${name}/${id}.json`] = strToU8(await c.getRaw(id));
        } catch (e) {
          // Deleted in the meantime.
          if (!(e instanceof NotFoundError)) throw e;
        }
      }
    }
    if (existsSync(settingsFile)) files['settings.json'] = await fs.readFile(settingsFile);
    if (existsSync(kanjiVgFile)) files['kanjivg.json'] = await fs.readFile(kanjiVgFile);
    return files;
  };

  /** Full backup: a zip of every collection plus settings. */
  app.get('/api/backup', async (_req, reply) => {
    const now = new Date(config.now ? config.now() : Date.now());
    const { zip } = makeArchive(await backupFiles(), now);
    reply.header('Content-Disposition', `attachment; filename="inkplot-backup-${fileStamp(now)}.zip"`);
    reply.type('application/zip');
    return Buffer.from(zip);
  });

  app.addContentTypeParser(['application/zip', 'application/octet-stream'], { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

  /**
   * Restore a backup archive. Every entry is checked before anything is written: archive limits,
   * the manifest's content hash, and each item's validation. Items that are new or differ are
   * written; a replaced item's current version is kept in its version history. With `check`
   * nothing is written: the result says what a restore would do.
   */
  const restoreArchive = async (body: unknown, check: boolean): Promise<RestoreResult> => {
    if (!(body instanceof Uint8Array)) throw new BadRequestError('Upload the backup as application/zip', 'backup-not-zip');
    let count = 0;
    let total = 0;
    let entries: Record<string, Uint8Array>;
    try {
      entries = unzipSync(new Uint8Array(body.buffer, body.byteOffset, body.byteLength), {
        filter: (f) => {
          if (f.compression === 0 && f.size !== f.originalSize) throw new BadRequestError('Invalid stored size', 'backup-damaged');
          if (++count > BACKUP_LIMITS.maxEntries) throw new BadRequestError('Backup has too many entries', 'backup-too-large');
          if (f.originalSize > BACKUP_LIMITS.maxEntryBytes) throw new BadRequestError(`Backup entry too large: ${f.name}`, 'backup-too-large');
          total += f.originalSize;
          if (total > BACKUP_LIMITS.maxTotalBytes) throw new BadRequestError('Backup expands beyond the size limit', 'backup-too-large');
          return true;
        },
      });
    } catch (e) {
      if (e instanceof BadRequestError) throw e;
      throw new BadRequestError('Not a valid zip archive', 'backup-not-zip');
    }
    let manifest: Partial<BackupManifest> | null;
    try {
      manifest = entries[MANIFEST] ? (JSON.parse(strFromU8(entries[MANIFEST])) as Partial<BackupManifest>) : null;
    } catch {
      manifest = null;
    }
    if (manifest?.format !== 'inkplot-backup') throw new BadRequestError('Not an InkPlot backup (inkplot-backup.json missing)', 'backup-not-inkplot');
    if (typeof manifest.contentHash === 'string' && manifest.contentHash !== contentHash(entries)) {
      throw new BadRequestError('The backup is damaged: its contents do not match its checksum', 'backup-damaged');
    }
    const plan: { name: string; col: JsonCollection<unknown, unknown>; id: string; data: unknown }[] = [];
    let settings: Settings | null = null;
    let kanjiVg: unknown = null;
    const skipped: string[] = [];
    for (const [name, data] of Object.entries(entries)) {
      if (name === MANIFEST) continue;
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
      if (col.spec.idOf(parsed) !== m[2]) throw new BadRequestError(`Id mismatch in ${name}`, 'backup-invalid');
      plan.push({ name: m[1]!, col, id: m[2]!, data: parsed });
    }
    const items: Record<string, number> = {};
    const writes: typeof plan = [];
    let replaced = 0;
    for (const p of plan) {
      items[p.name] = (items[p.name] ?? 0) + 1;
      const current = await p.col.getRaw(p.id).catch((e: unknown) => (e instanceof NotFoundError ? null : Promise.reject(e)));
      if (current === JSON.stringify(p.data)) continue;
      if (current !== null) replaced++;
      writes.push(p);
    }
    // Compared as checked, so a file written by an older version (without newer fields) is not "different".
    const settingsChanged = settings !== null && JSON.stringify(await readSettings()) !== JSON.stringify(settings);
    const storedKanjiVg = async (): Promise<string | null> => {
      try {
        return JSON.stringify(validateKanjiVgFont(JSON.parse(await fs.readFile(kanjiVgFile, 'utf8'))));
      } catch {
        return null; // none, or unreadable: replaced either way
      }
    };
    const kanjiVgChanged = kanjiVg !== null && (await storedKanjiVg()) !== JSON.stringify(kanjiVg);
    if (!check) {
      for (const p of writes) await p.col.put(p.id, p.data, undefined, { keepRevision: true });
      if (settings && settingsChanged) await writeFileAtomic(settingsFile, JSON.stringify(settings));
      if (kanjiVg && kanjiVgChanged) await writeFileAtomic(kanjiVgFile, JSON.stringify(kanjiVg));
    }
    const createdAt = typeof manifest.createdAt === 'string' ? manifest.createdAt : null;
    return { ok: true, check, createdAt, items, restored: writes.length, replaced, settings: !!settings, settingsChanged, kanjiVg: !!kanjiVg, kanjiVgChanged, skipped };
  };

  app.post<{ Querystring: { check?: string } }>('/api/restore', async (req) => restoreArchive(req.body, req.query.check === '1'));

  /** Scheduled backups to a folder on the server; also made on request. */
  const backups = new BackupFolder(config.backupDir ?? path.join(config.dataDir, 'backups'), {
    files: backupFiles,
    schedule: async () => (await readSettings()).backups,
    ...(config.now ? { now: config.now } : {}),
    log: app.log,
  });
  await backups.init();
  app.decorate('backups', backups);
  app.addHook('onClose', async () => backups.stop());
  app.get('/api/backups', async () => backups.status());
  app.post('/api/backups', async () => backups.create());
  app.get<{ Params: { name: string } }>('/api/backups/:name', async (req, reply) => {
    const zip = await backups.read(req.params.name);
    reply.header('Content-Disposition', `attachment; filename="${req.params.name}"`).header('Cache-Control', 'no-store');
    reply.type('application/zip');
    return zip;
  });
  app.delete<{ Params: { name: string } }>('/api/backups/:name', async (req) => {
    await backups.remove(req.params.name);
    return { ok: true };
  });
  app.post<{ Params: { name: string }; Querystring: { check?: string } }>('/api/backups/:name/restore', async (req) =>
    restoreArchive(await backups.read(req.params.name), req.query.check === '1'),
  );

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
