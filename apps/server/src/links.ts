// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Optional connections to OctoPrint and to Moonraker (Klipper).
 *
 * Off unless the operator lists the hosts InkPlot may contact (INKPLOT_PRINTER_HOSTS). The server
 * talks to a printer only when a user asks it to (test, upload, start, pause, resume, cancel). It
 * uploads only G-code that passes checkGcodeForPrinter against the stored printer profile, and it
 * starts only the file it uploaded last for that printer, once, while that profile is unchanged.
 * API keys stay on the server: they are never sent to browsers and never included in backups.
 */
import { LinkError } from './link-error.js';
import { video } from './camera.js';
import { Monitor, fresh, guard, manual } from './klipper.js';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { checkGcodeForPrinter, type PrinterProfile } from '@inkplot/core';
import { BadRequestError, writeFileAtomic } from './store.js';

export type LinkKind = 'octoprint' | 'moonraker';

export interface StoredLink {
  disabled?: boolean;
  kind: LinkKind;
  /** Normalised: protocol, host and a path ending in "/". */
  url: string;
  apiKey?: string;
}

export interface LinkSummary {
  disabled?: boolean;
  kind: LinkKind;
  url: string;
  hasKey: boolean;
}

export interface LinkState {
  state: 'idle' | 'printing' | 'paused' | 'busy' | 'done' | 'cancelled' | 'error' | 'offline';
  /** The file the printer has loaded, as the printer names it. */
  file?: string;
  /** 0–1. */
  progress?: number;
  /** Bytes of the file read so far (the printer reads a little ahead of the pen). */
  filePosition?: number;
  /** The printer's own words, untranslated. */
  message?: string;
}

export { LinkError };
const HOST_ENTRY = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*|\[[0-9a-f:.]+\])(?::\d{1,5})?$/;

/** INKPLOT_PRINTER_HOSTS: host or host:port entries, written as in the printer's address. */
export function parsePrinterHosts(value: string | undefined): string[] {
  if (!value?.trim()) return [];
  return value
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((entry) => {
      const h = entry.toLowerCase();
      if (!HOST_ENTRY.test(h)) throw new Error(`INKPLOT_PRINTER_HOSTS: "${entry}" is not a host or host:port`);
      return new URL(`http://${h}`).host;
    });
}

/** Checks an address typed by the user and brings it into one form. */
export function normalizeLinkUrl(raw: unknown, hosts: readonly string[]): string {
  let u: URL;
  try {
    if (typeof raw !== 'string' || raw.length > 300) throw new Error();
    u = new URL(raw.trim());
  } catch {
    throw new LinkError(400, 'link-url');
  }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password || u.search || u.hash) throw new LinkError(400, 'link-url');
  const host = u.host.toLowerCase();
  if (!hosts.includes(host)) throw new LinkError(400, 'link-host', { host, hosts: hosts.join(', ') });
  return `${u.protocol}//${host}${u.pathname.endsWith('/') ? u.pathname : `${u.pathname}/`}`;
}

/** Printer file names: ASCII only, always "inkplot-….gcode". */
export function uploadName(raw: unknown): string {
  const base = typeof raw === 'string' ? raw : '';
  const clean = base
    .normalize('NFKD')
    .replace(/\.gcode$/i, '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 60);
  return `inkplot-${clean || 'plot'}.gcode`;
}

const MAX_RESPONSE_BYTES = 1024 * 1024;

async function readBytes(res: Response, host: string, limit = MAX_RESPONSE_BYTES) {
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > limit) {
      await reader.cancel();
      throw new LinkError(424, 'link-response', { host });
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/** A short, single-line reason from an error response (OctoPrint: {error}, Moonraker: {error: {message}}). */
function detailOf(text: string): string {
  let d = text;
  try {
    const j = JSON.parse(text) as { error?: unknown };
    if (typeof j.error === 'string') d = j.error;
    else if (j.error && typeof j.error === 'object' && typeof (j.error as { message?: unknown }).message === 'string') d = (j.error as { message: string }).message;
  } catch {
    // not JSON: keep the text
  }
  return d
    .replace(/\p{Cc}+/gu, ' ')
    .trim()
    .slice(0, 200);
}

export type Caller = ((method: 'GET' | 'POST', rel: string, opts?: { json?: unknown; form?: FormData; digest?: boolean; timeoutMs?: number }) => Promise<unknown>) & {
  host: string;
};

function caller(link: StoredLink, hosts: readonly string[]): Caller {
  const base = new URL(link.url);
  const host = base.host;
  const call = async (method: 'GET' | 'POST', rel: string, opts: { json?: unknown; form?: FormData; digest?: boolean; timeoutMs?: number } = {}) => {
    // Checked on every call: the operator may have changed the list since the connection was saved.
    if (!hosts.includes(host)) throw new LinkError(403, 'link-host', { host, hosts: hosts.join(', ') });
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (link.apiKey) headers['X-Api-Key'] = link.apiKey;
    let body: string | FormData | undefined;
    if (opts.json !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.json);
    } else if (opts.form) body = opts.form;
    const target = new URL(rel, base);
    if (target.host !== host) throw new LinkError(403, 'link-host', { host: target.host, hosts: hosts.join(', ') });
    let res: Response;
    try {
      res = await fetch(target, { method, headers, body, redirect: 'manual', signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000) });
    } catch {
      if (method === 'POST' && link.kind === 'moonraker') throw new LinkError(424, 'moon-uncertain');
      throw new LinkError(424, 'link-unreachable', { host });
    }
    const bytes = await readBytes(res, host, opts.digest && res.ok ? 64 * 1024 * 1024 : MAX_RESPONSE_BYTES);
    if (opts.digest && res.ok) return createHash('sha256').update(bytes).digest('hex');
    const text = bytes.toString('utf8');
    if (link.apiKey && text.includes(link.apiKey)) throw new LinkError(424, 'link-response', { host });
    // Never follow a redirect: it could lead anywhere, including hosts that are not allowed.
    if (res.status >= 300 && res.status < 400) throw new LinkError(424, 'link-redirect', { host });
    if (res.status === 401 || res.status === 403) throw new LinkError(424, 'link-auth', { host, status: res.status });
    if (res.status === 409) throw new LinkError(409, 'link-busy', { host, detail: detailOf(text) });
    if (!res.ok) throw new LinkError(424, 'link-failed', { host, status: res.status, detail: detailOf(text) });
    if (method === 'POST' && link.kind === 'moonraker' && !opts.form) {
      try {
        if (obj(JSON.parse(text)).result === 'ok') return 'ok';
      } catch {
        /* malformed acknowledgement */
      }
      throw new LinkError(424, 'moon-uncertain');
    }
    if (!text.trim()) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return text;
    }
    // Moonraker wraps most answers in {"result": …}; OctoPrint does not.
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) && 'result' in parsed ? (parsed as { result: unknown }).result : parsed;
  };
  return Object.assign(call, { host });
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

interface Backend {
  test(): Promise<{ software: string; ready: boolean; detail?: string }>;
  status(): Promise<LinkState>;
  /** Stores the file without starting it; returns its name on the printer. */
  upload(name: string, data: Uint8Array): Promise<string>;
  start(file: string): Promise<void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  cancel(): Promise<void>;
}

function octoState(s: string): LinkState['state'] {
  const t = s.toLowerCase();
  if (!t || t.startsWith('offline') || t.includes('connecting') || t.includes('detecting') || t.includes('opening serial')) return 'offline';
  if (t.startsWith('error')) return 'error';
  if (t === 'paused') return 'paused';
  if (t.startsWith('printing')) return 'printing';
  if (t === 'operational') return 'idle';
  return 'busy'; // starting, pausing, resuming, cancelling, finishing, transferring …
}

function octoprint(c: Caller): Backend {
  const status = async (): Promise<LinkState> => {
    const j = obj(await c('GET', 'api/job'));
    const raw = typeof j.state === 'string' ? j.state : '';
    const progress = obj(j.progress);
    const file = obj(obj(j.job).file);
    const name = typeof file.path === 'string' ? file.path : typeof file.name === 'string' ? file.name : undefined;
    const completion = num(progress.completion);
    const pos = num(progress.filepos);
    const error = typeof j.error === 'string' && j.error ? j.error : undefined;
    const state = octoState(raw);
    // OctoPrint's own words only where they say more than the state: errors, "Offline after error", "Cancelling" …
    const message = error ?? (state === 'offline' || state === 'error' || state === 'busy' ? raw : undefined);
    return {
      state,
      ...(name ? { file: name } : {}),
      // OctoPrint reports completion in percent.
      ...(completion !== undefined ? { progress: clamp01(completion / 100) } : {}),
      ...(pos !== undefined ? { filePosition: pos } : {}),
      ...(message ? { message: detailOf(message) } : {}),
    };
  };
  return {
    async test() {
      const v = obj(await c('GET', 'api/version'));
      if (typeof v.text !== 'string' || !/^OctoPrint\b/.test(v.text)) throw new LinkError(424, 'link-response', { host: c.host });
      const s = await status();
      return { software: detailOf(v.text), ready: s.state !== 'offline' && s.state !== 'error', ...(s.message ? { detail: s.message } : {}) };
    },
    status,
    async upload(name, data) {
      const form = new FormData();
      form.set('file', new Blob([data], { type: 'application/octet-stream' }), name);
      form.set('select', 'false');
      form.set('print', 'false');
      const r = obj(await c('POST', 'api/files/local', { form, timeoutMs: 120_000 }));
      // OctoPrint 1.x answers {files: {local: …}}, 2.x {file: …}.
      const local = obj(obj(r.files).local);
      const file = obj(r.file);
      const stored = [local.path, local.name, file.path, file.name].find((v): v is string => typeof v === 'string' && v.length > 0);
      if (!stored) throw new LinkError(424, 'link-response', { host: c.host });
      return stored;
    },
    async start(file) {
      await c('POST', `api/files/local/${file.split('/').map(encodeURIComponent).join('/')}`, { json: { command: 'select', print: true } });
    },
    async pause() {
      await c('POST', 'api/job', { json: { command: 'pause', action: 'pause' } });
    },
    async resume() {
      await c('POST', 'api/job', { json: { command: 'pause', action: 'resume' } });
    },
    async cancel() {
      await c('POST', 'api/job', { json: { command: 'cancel' } });
    },
  };
}

function moonState(s: string): LinkState['state'] {
  switch (s) {
    case 'standby':
      return 'idle';
    case 'printing':
      return 'printing';
    case 'paused':
      return 'paused';
    case 'complete':
      return 'done';
    case 'cancelled':
      return 'cancelled';
    case 'error':
      return 'error';
    default:
      return 'busy';
  }
}

function moonraker(c: Caller): Backend {
  return {
    async test() {
      const i = obj(await c('GET', 'server/info'));
      if (typeof i.klippy_state !== 'string') throw new LinkError(424, 'link-response', { host: c.host });
      const version = typeof i.moonraker_version === 'string' ? ` ${detailOf(i.moonraker_version)}` : '';
      const ready = i.klippy_state === 'ready';
      return { software: `Moonraker${version}`, ready, ...(ready ? {} : { detail: `Klipper: ${detailOf(i.klippy_state)}` }) };
    },
    async status() {
      const r = obj(await c('GET', 'printer/objects/query?print_stats&virtual_sdcard'));
      const st = obj(r.status);
      const ps = obj(st.print_stats);
      const sd = obj(st.virtual_sdcard);
      const progress = num(sd.progress);
      const pos = num(sd.file_position);
      return {
        state: moonState(typeof ps.state === 'string' ? ps.state : ''),
        ...(typeof ps.filename === 'string' && ps.filename ? { file: ps.filename } : {}),
        ...(progress !== undefined ? { progress: clamp01(progress) } : {}),
        ...(pos !== undefined ? { filePosition: pos } : {}),
        ...(typeof ps.message === 'string' && ps.message ? { message: detailOf(ps.message) } : {}),
      };
    },
    async upload(name, data) {
      const form = new FormData();
      form.set('file', new Blob([data], { type: 'application/octet-stream' }), name);
      form.set('root', 'gcodes');
      form.set('path', 'inkplot');
      const r = obj(await c('POST', 'server/files/upload', { form, timeoutMs: 120_000 }));
      const stored = obj(r.item).path;
      if (typeof stored !== 'string' || !stored) throw new LinkError(424, 'link-response', { host: c.host });
      return stored;
    },
    async start(file) {
      await c('POST', `printer/print/start?filename=${encodeURIComponent(file)}`);
    },
    async pause() {
      await c('POST', 'printer/print/pause');
    },
    async resume() {
      await c('POST', 'printer/print/resume');
    },
    async cancel() {
      await c('POST', 'printer/print/cancel');
    },
  };
}

function validateStored(data: unknown): Record<string, StoredLink> {
  // No prototype: printer ids such as "__proto__" stay ordinary keys.
  const out: Record<string, StoredLink> = Object.create(null) as Record<string, StoredLink>;
  for (const [id, v] of Object.entries(obj(data))) {
    const l = obj(v);
    if ((l.kind === 'octoprint' || l.kind === 'moonraker') && typeof l.url === 'string') {
      out[id] = {
        kind: l.kind, url: l.url,
        ...(l.disabled === undefined || l.disabled === false ? {} : { disabled: true }),
        ...(typeof l.apiKey === 'string' && l.apiKey ? { apiKey: l.apiKey } : {}),
      };
    }
  }
  return out;
}

/** API keys: printable ASCII without spaces, as OctoPrint and Moonraker generate them. */
const API_KEY = /^[\x21-\x7e]{1,200}$/;
const UPLOAD_VALID_MS = 24 * 60 * 60 * 1000;

export interface LinkOptions {
  dataDir: string;
  /** Allowed printer hosts; empty: connections are off. */
  hosts: readonly string[];
  /** The stored printer profile; throws NotFoundError for unknown ids. */
  getPrinter(id: string): Promise<PrinterProfile>;
}

export async function registerLinkRoutes(app: FastifyInstance, opts: LinkOptions): Promise<void> {
  const file = path.join(opts.dataDir, 'printer-links.json');
  const enabled = opts.hosts.length > 0;
  /** The file uploaded last per printer: the only one InkPlot will start. */
  const uploads = new Map<string, { file: string; profile: string; at: number; hash: string; pause: boolean }>();
  /** The stored profile as checked; any change to it means the file has to be checked again. */
  const profileHash = (p: PrinterProfile) => createHash('sha256').update(JSON.stringify(p)).digest('hex');

  let writing: Promise<unknown> = Promise.resolve();

  const readAll = async (): Promise<Record<string, StoredLink>> => {
    try {
      return validateStored(JSON.parse(await fs.readFile(file, 'utf8')));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw e;
    }
  };
  /** Read-modify-write, one at a time. */
  const update = (fn: (all: Record<string, StoredLink>) => void) => {
    const next = writing.then(async () => {
      const all = await readAll();
      fn(all);
      await writeFileAtomic(file, JSON.stringify(all));
    });
    writing = next.catch(() => undefined);
    return next;
  };
  const summary = (l: StoredLink): LinkSummary => ({ ...(l.disabled ? { disabled: true } : {}), kind: l.kind, url: l.url, hasKey: !!l.apiKey });
  const linkFor = async (printerId: string): Promise<StoredLink> => {
    if (!enabled) throw new LinkError(403, 'link-disabled');
    await opts.getPrinter(printerId);
    const link = (await readAll())[printerId];
    if (link?.disabled) throw new LinkError(403, 'link-disabled');
    if (!link || normalizeLinkUrl(link.url, opts.hosts) !== link.url) throw new LinkError(404, 'link-missing');
    return link;
  };
  const backend = (link: StoredLink) => (link.kind === 'octoprint' ? octoprint : moonraker)(caller(link, opts.hosts));

  app.get('/api/links', async () => {
    const all = enabled ? await readAll() : {};
    return { enabled, hosts: opts.hosts, links: Object.fromEntries(Object.entries(all).map(([id, l]) => [id, summary(l)])) };
  });

  app.put<{ Params: { printerId: string } }>('/api/links/:printerId', async (req) =>
    exclusive(async () => {
      if (!enabled) throw new LinkError(403, 'link-disabled');
      const id = req.params.printerId;
      await opts.getPrinter(id);
      const b = obj(req.body);
      if (b.kind !== 'octoprint' && b.kind !== 'moonraker') throw new BadRequestError('kind must be "octoprint" or "moonraker"');
      const kind = b.kind;
      if (b.disabled !== undefined && typeof b.disabled !== 'boolean') throw new BadRequestError('disabled must be a boolean');
      const url = normalizeLinkUrl(b.url, opts.hosts);
      // A blank form can reuse the key only on the same backend and endpoint.
      if (b.apiKey !== undefined && b.apiKey !== null && b.apiKey !== '' && (typeof b.apiKey !== 'string' || !API_KEY.test(b.apiKey)))
        throw new BadRequestError('apiKey: 1–200 printable characters without spaces');
      let saved!: StoredLink;
      await update((all) => {
        const key =
          b.apiKey === undefined ? (all[id]?.url === url && all[id]?.kind === kind ? all[id]?.apiKey : undefined) : typeof b.apiKey === 'string' && b.apiKey ? b.apiKey : undefined;
        const disabled = b.disabled ?? all[id]?.disabled;
        saved = { kind, url, ...(disabled ? { disabled: true } : {}), ...(key ? { apiKey: key } : {}) };
        all[id] = saved;
      });
      forget(id);
      return summary(saved);
    }),
  );

  app.delete<{ Params: { printerId: string } }>('/api/links/:printerId', async (req) =>
    exclusive(async () => {
      if (!enabled) throw new LinkError(403, 'link-disabled');
      await update((all) => {
        delete all[req.params.printerId];
      });
      forget(req.params.printerId);
      return { ok: true };
    }),
  );

  app.post<{ Params: { printerId: string } }>('/api/links/:printerId/test', async (req) => backend(await linkFor(req.params.printerId)).test());

  app.get<{ Params: { printerId: string } }>('/api/links/:printerId/status', async (req) => {
    const id = req.params.printerId;
    const state = await backend(await linkFor(id)).status();
    return { ...state, uploaded: uploads.get(id)?.file ?? null };
  });

  // Serialize mutations across profiles on this server (including aliases of a host).
  let busy = false;
  const exclusive = async <T>(fn: () => Promise<T>) => {
    if (busy) throw new LinkError(409, 'moon-job');
    busy = true;
    try {
      return await fn();
    } finally {
      busy = false;
    }
  };
  const monitors = new Map<string, Monitor>();
  const owned = new Map<string, { file: string; profile: string }>();
  const forget = (id: string) => {
    monitors.get(id)?.close();
    viewing.get(id)?.abort();
    owned.delete(id);
    uploads.delete(id);
  };
  app.addHook('onClose', async () => {
    for (const m of monitors.values()) m.close();
  });

  app.get<{ Params: { printerId: string } }>('/api/links/:printerId/live', async (req) => {
    const id = req.params.printerId;
    const link = await linkFor(id);
    if (link.kind !== 'moonraker') throw new LinkError(409, 'moon-configuration');
    let m = monitors.get(id);
    if (!m) {
      if (monitors.size >= 8) throw new LinkError(429, 'moon-job');
      m = new Monitor(link, caller(link, opts.hosts), () => monitors.delete(id));
      monitors.set(id, m);
    }
    const result = m.read(await opts.getPrinter(id));
    const state = result.live ? moonState(result.live.job) : 'offline';
    return { ...result, state, owned: !!result.live?.file && owned.get(id)?.file === result.live.file };
  });

  const viewing = new Map<string, AbortController>();
  app.get<{ Params: { printerId: string; index: string } }>('/api/links/:printerId/camera/:index', async (req, reply) => {
    const id = req.params.printerId;
    const link = await linkFor(id);
    const camera = monitors.get(id)?.cameras[Number(req.params.index)];
    const url = camera?.url;
    if (!url || new URL(url).origin !== new URL(link.url).origin) throw new LinkError(404, 'link-missing');
    if (!viewing.has(id) && viewing.size >= 8) throw new LinkError(429, 'moon-job');
    viewing.get(id)?.abort();
    const controller = new AbortController();
    viewing.set(id, controller);
    reply.raw.once('close', () => {
      controller.abort();
      if (viewing.get(id) === controller) viewing.delete(id);
    });
    try {
      // No cookies, API credentials, redirects or user-provided camera URLs.
      const res = await fetch(url, { redirect: 'error', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(camera.stream ? 25000 : 3500)]) });
      if (res.ok && camera.stream && res.body && res.headers.get('content-type')?.split(';')[0] === 'multipart/x-mixed-replace') {
        const v = video(res);
        return reply.type(v.type).send(v.stream);
      }
      if (res.ok && !camera.stream && res.headers.get('content-type')?.split(';')[0] === 'image/jpeg') {
        const bytes = await readBytes(res, new URL(url).host);
        if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return reply.type('image/jpeg').send(bytes);
      }
    } catch {
      /* fail closed */
    }
    controller.abort();
    throw new LinkError(424, 'link-response', { host: new URL(url).host });
  });

  app.post<{ Params: { printerId: string } }>('/api/links/:printerId/motion', { bodyLimit: 1024 }, async (req) =>
    exclusive(async () => {
      const id = req.params.printerId;
      const link = await linkFor(id);
      const p = await opts.getPrinter(id);
      if (link.kind !== 'moonraker' || p.firmware !== 'klipper') throw new LinkError(409, 'moon-configuration');
      const c = caller(link, opts.hosts);
      const script = manual(await fresh(c, p), p, obj(req.body));
      await c('POST', 'printer/gcode/script', { json: { script }, timeoutMs: 90000 });
      return { ok: true };
    }),
  );

  app.post<{ Params: { printerId: string } }>('/api/links/:printerId/upload', async (req) =>
    exclusive(async () => {
      const id = req.params.printerId;
      const link = await linkFor(id);
      const profile = await opts.getPrinter(id);
      const b = obj(req.body);
      if (typeof b.gcode !== 'string') throw new BadRequestError('gcode must be a string');
      const check = checkGcodeForPrinter(b.gcode, profile);
      if (!check.ok) throw new LinkError(422, 'gcode-rejected', { count: check.issues.length }, check.issues);
      const moon = link.kind === 'moonraker';
      if (!moon && (await backend(link).status()).state !== 'idle') throw new LinkError(409, 'moon-job');
      const pause = /^PAUSE$/m.test(b.gcode);
      if (moon) {
        const s = await fresh(caller(link, opts.hosts), profile);
        if (profile.firmware !== 'klipper') throw new LinkError(409, 'moon-configuration');
        if (!s.idle) throw new LinkError(409, 'moon-job');
        if (pause && !s.controls) throw new LinkError(409, 'moon-macros');
      }
      const name = moon ? uploadName(b.name).replace('.gcode', '-' + randomUUID() + '.gcode') : uploadName(b.name);
      const bytes = Buffer.from(b.gcode, 'utf8');
      uploads.delete(id);
      const stored = await backend(link).upload(name, bytes);
      if (moon && stored !== 'inkplot/' + name) throw new LinkError(424, 'link-response', { host: new URL(link.url).host });
      uploads.set(id, { file: stored, profile: profileHash(profile), at: Date.now(), hash: createHash('sha256').update(bytes).digest('hex'), pause });
      return { file: stored, bytes: bytes.length, drawing: check.drawing };
    }),
  );

  app.post<{ Params: { printerId: string } }>('/api/links/:printerId/start', async (req) =>
    exclusive(async () => {
      const id = req.params.printerId;
      const link = await linkFor(id);
      const profile = await opts.getPrinter(id);
      const up = uploads.get(id);
      if (!up || up.file !== obj(req.body).file || Date.now() - up.at > UPLOAD_VALID_MS) throw new LinkError(409, 'upload-unknown');
      if (up.profile !== profileHash(profile)) throw new LinkError(409, 'printer-changed');
      if (link.kind === 'moonraker') {
        if (obj(req.body).confirmed !== true) throw new LinkError(409, 'moon-motion');
        const c = caller(link, opts.hosts);
        const hash = await c('GET', 'server/files/gcodes/' + up.file, { digest: true, timeoutMs: 30000 });
        if (typeof hash !== 'string' || hash.length !== up.hash.length || !timingSafeEqual(Buffer.from(hash), Buffer.from(up.hash))) throw new LinkError(409, 'upload-unknown');
        const s = await fresh(c, profile);
        guard(s);
        if (up.pause && !s.controls) throw new LinkError(409, 'moon-macros');
        if (profileHash(await opts.getPrinter(id)) !== up.profile) throw new LinkError(409, 'printer-changed');
      } else if ((await backend(link).status()).state !== 'idle') throw new LinkError(409, 'moon-job');
      // Consume before dispatch. A timeout does not tell us whether the machine started.
      uploads.delete(id);
      await backend(link).start(up.file);
      owned.set(id, { file: up.file, profile: up.profile });
      return { ok: true, file: up.file };
    }),
  );

  for (const action of ['pause', 'resume', 'cancel'] as const) {
    app.post<{ Params: { printerId: string } }>(`/api/links/:printerId/${action}`, async (req) =>
      exclusive(async () => {
        const id = req.params.printerId;
        const link = await linkFor(id);
        if (link.kind === 'moonraker') {
          const p = await opts.getPrinter(id);
          const s = await fresh(caller(link, opts.hosts), p);
          if (!s.controls && !s.baseControls) throw new LinkError(409, 'moon-macros');
          if (
            !s.file ||
            s.file !== owned.get(id)?.file ||
            !['printing', 'paused'].includes(s.job) ||
            (action === 'resume' && s.job !== 'paused') ||
            (action === 'pause' && s.job !== 'printing')
          )
            throw new LinkError(409, 'moon-job');
          if (action === 'resume') {
            if (obj(req.body).confirmed !== true) throw new LinkError(409, 'moon-motion');
            if (profileHash(p) !== owned.get(id)?.profile) throw new LinkError(409, 'printer-changed');
            guard(s, false);
          }
          if (s.baseControls) {
            const script = { pause: 'PAUSE_BASE', resume: 'RESUME_BASE', cancel: 'CANCEL_PRINT_BASE' }[action];
            await caller(link, opts.hosts)('POST', 'printer/gcode/script', { json: { script } });
          } else await backend(link)[action]();
        } else {
          const state = await backend(link).status();
          if (!state.file || state.file !== owned.get(id)?.file || !['printing', 'paused'].includes(state.state)) throw new LinkError(409, 'moon-job');
          await backend(link)[action]();
        }
        if (action === 'cancel') owned.delete(id);
        return { ok: true };
      }),
    );
  }
}
