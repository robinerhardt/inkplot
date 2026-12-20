// SPDX-License-Identifier: AGPL-3.0-only
import {
  copyDocument,
  mergeProfiles,
  newId,
  summarizeDocument,
  summarizePrinter,
  summarizeProfile,
  summarizeSignature,
  type DocumentSummary,
  type HandwritingProfile,
  type InkDocument,
  type KanjiVgFont,
  type PaperType,
  type Pen,
  type PrinterProfile,
  type PrinterSummary,
  type ProfileSummary,
  type SignatureRecord,
  type SignatureSummary,
} from '@inkplot/core';
import type { Lang } from './i18n';
import { indexedDbStore, memoryStore, Offline, type Collection, type CollectionPolicy } from './offline';

export type { PrinterSummary };

export interface Settings {
  theme: 'system' | 'light' | 'dark';
  language: Lang;
  defaultPrinterId: string | null;
  /** Saved pens, to add to any document (absent in settings from older versions). */
  pens?: Pen[];
  /** Paper types to choose in Plot Studio (absent in settings from older versions). */
  papers?: PaperType[];
  /** Scheduled backups on the server (absent in settings from older versions). */
  backups?: BackupSchedule;
}

export interface BackupSchedule {
  every: 'off' | 'day' | 'week';
  /** How many backups the server's backup folder keeps. */
  keep: number;
}
export const DEFAULT_BACKUP_SCHEDULE: BackupSchedule = { every: 'day', keep: 7 };

/** An earlier version of an item, kept by the server (version history). */
export interface RevisionInfo {
  id: string;
  savedAt: string;
  /** Kept on request: never thinned out. */
  kept: boolean;
  size: number;
}

export interface BackupInfo {
  name: string;
  createdAt: string;
  size: number;
}
export interface BackupStatus {
  /** The backup folder on the server. */
  dir: string;
  backups: BackupInfo[];
  next: string | null;
  lastError: { at: string; message: string } | null;
}

/** What a restore wrote, or with `check` would write. */
export interface RestoreResult {
  ok: true;
  check: boolean;
  createdAt: string | null;
  items: Partial<Record<Collection, number>>;
  /** Items that are new or differ: the ones written. */
  restored: number;
  /** Of those, items that exist and are replaced (their current version goes to the version history). */
  replaced: number;
  /** The backup has settings, and whether they differ from the server's. */
  settings: boolean;
  settingsChanged: boolean;
  /** The backup has a KanjiVG import, and whether it differs from the server's. */
  kanjiVg: boolean;
  kanjiVgChanged: boolean;
  skipped: string[];
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly details?: unknown,
    /** The server's error code, such as "link-unreachable", where it sends one. */
    public readonly code?: string,
    /** Values for that code's message. */
    public readonly params?: Record<string, string | number>,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

interface Sent<T> {
  data: T;
  etag: string | null;
  status: number;
}

/** One request; 304 Not Modified comes back as a result (with no data), other non-2xx throw. */
async function send<T>(method: string, url: string, body?: unknown, headers: Record<string, string> = {}, contentType = 'application/json'): Promise<Sent<T>> {
  const init: RequestInit = { method, headers: { ...headers }, cache: 'no-store' };
  if (method === 'GET' && url.endsWith('/live')) init.signal = AbortSignal.timeout(4500);
  if (body !== undefined) {
    (init.headers as Record<string, string>)['content-type'] = contentType;
    init.body = contentType === 'application/json' ? JSON.stringify(body) : (body as BodyInit);
  }
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    offline.reached(false);
    throw new ApiError(0, 'The InkPlot server cannot be reached.');
  }
  // A reverse proxy answers these while InkPlot itself is down.
  offline.reached(res.status !== 502 && res.status !== 503 && res.status !== 504);
  const etag = res.headers.get('etag');
  if (res.status === 304) return { data: null as T, etag, status: 304 };
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (!res.ok) {
    const d = (data && typeof data === 'object' ? data : {}) as { error?: unknown; message?: unknown; issues?: unknown; params?: unknown };
    // The server asks for a login (none yet, or it ended): the app shows the login form.
    if (res.status === 401 && d.error === 'auth-required') window.dispatchEvent(new Event(AUTH_REQUIRED_EVENT));
    throw new ApiError(
      res.status,
      typeof d.message === 'string' ? d.message : `Request failed (${res.status})`,
      d.issues,
      typeof d.error === 'string' ? d.error : undefined,
      isParams(d.params) ? d.params : undefined,
    );
  }
  return { data: data as T, etag, status: res.status };
}

/** Fired when the server answers "log in first"; and once a login succeeded. */
export const AUTH_REQUIRED_EVENT = 'inkplot:auth-required';
export const AUTH_RESTORED_EVENT = 'inkplot:auth-restored';

export interface AuthStatus {
  /** The server asks for a password. */
  enabled: boolean;
  loggedIn: boolean;
}

/**
 * Logging out on a shared device: InkPlot's copies on it go, unsent changes included. Only the
 * language and the theme stay, so the login page is shown as before.
 */
export async function forgetDevice(): Promise<void> {
  await offline.forget();
  try {
    const kept = JSON.parse(localStorage.getItem('inkplot.settings') ?? '{}') as Partial<Settings>;
    localStorage.setItem('inkplot.settings', JSON.stringify({ language: kept.language, theme: kept.theme }));
  } catch {
    localStorage.removeItem('inkplot.settings');
  }
  try {
    localStorage.removeItem('inkplot.lastDocument');
  } catch {
    // Storage unavailable: nothing was kept there.
  }
}

function isParams(v: unknown): v is Record<string, string | number> {
  return !!v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every((x) => typeof x === 'string' || typeof x === 'number');
}

async function request<T>(method: string, url: string, body?: unknown, contentType = 'application/json'): Promise<T> {
  return (await send<T>(method, url, body, {}, contentType)).data;
}

const itemUrl = (c: Collection, id: string) => `api/${c}/${encodeURIComponent(id)}`;
const ifMatch = (etag: string | null): Record<string, string> => (etag ? { 'if-match': etag } : {});
const now = () => new Date().toISOString();

const documentPolicy = (prefix: string): CollectionPolicy => ({
  summarize: (d) => summarizeDocument(d as InkDocument),
  idOf: (d) => (d as InkDocument).id,
  nameOf: (d) => (d as InkDocument).name,
  copy: (d, name) => copyDocument(d as InkDocument, newId(prefix), name),
});
const renamed = <T extends { id: string; name: string; updatedAt: string }>(item: T, prefix: string, name: string): T => ({ ...structuredClone(item), id: newId(prefix), name, updatedAt: now() });

const policies: Record<Collection, CollectionPolicy> = {
  documents: documentPolicy('doc'),
  templates: documentPolicy('tpl'),
  profiles: {
    summarize: (p) => summarizeProfile(p as HandwritingProfile),
    idOf: (p) => (p as HandwritingProfile).id,
    nameOf: (p) => (p as HandwritingProfile).name,
    merge: (mine, theirs) => mergeProfiles(mine as HandwritingProfile, theirs as HandwritingProfile),
    copy: (p, name) => renamed(p as HandwritingProfile, 'prof', name),
  },
  printers: {
    summarize: (p) => summarizePrinter(p as PrinterProfile),
    idOf: (p) => (p as PrinterProfile).id,
    nameOf: (p) => (p as PrinterProfile).name,
    copy: (p, name) => renamed(p as PrinterProfile, 'printer', name),
  },
  signatures: {
    summarize: (s) => summarizeSignature(s as SignatureRecord),
    idOf: (s) => (s as SignatureRecord).id,
    nameOf: (s) => (s as SignatureRecord).name,
    copy: (s, name) => renamed(s as SignatureRecord, 'sig', name),
  },
};

const OFFLINE_KEY = 'inkplot.offline';
/** Whether this device keeps copies for offline use (Settings; on unless switched off). */
export const offlineCopiesEnabled = (): boolean => {
  try {
    return localStorage.getItem(OFFLINE_KEY) !== 'off';
  } catch {
    return false;
  }
};

/** Offline copies and sync for everything below (see offline.ts). */
export const offline = new Offline(
  offlineCopiesEnabled() ? indexedDbStore() : memoryStore(),
  {
    list: (c) => request<unknown[]>('GET', `api/${c}`),
    get: async (c, id) => {
      const r = await send<unknown>('GET', itemUrl(c, id));
      return { data: r.data, etag: r.etag };
    },
    put: async (c, id, data, base) => ({ etag: (await send<unknown>('PUT', itemUrl(c, id), data, ifMatch(base))).etag }),
    remove: async (c, id, base) => void (await send<unknown>('DELETE', itemUrl(c, id), undefined, ifMatch(base))),
    putSettings: (s) => request('PUT', 'api/settings', s),
    notFound: (c, id) => new ApiError(404, `${c}/${id} not found`),
  },
  policies,
  offlineCopiesEnabled(),
);

/** Switch this device's offline copies on, or off (which removes them; refused while changes wait). */
export async function setOfflineCopies(on: boolean): Promise<void> {
  await offline.setEnabled(on, indexedDbStore);
  try {
    if (on) localStorage.removeItem(OFFLINE_KEY);
    else localStorage.setItem(OFFLINE_KEY, 'off');
  } catch {
    // Storage unavailable: the choice lasts until the page is reloaded.
  }
}

const crud = <Full, Summary>(name: Collection) => ({
  list: () => offline.list(name) as Promise<Summary[]>,
  get: (id: string) => offline.get(name, id) as Promise<Full>,
  put: (id: string, data: Full) => offline.put(name, id, data),
  remove: (id: string) => offline.remove(name, id),
});

const KANJIVG_COPY = 'kanjivg';

/** The KanjiVG import: revalidated with its version tag, from this device's copy when offline. */
async function getKanjiVg(): Promise<KanjiVgFont> {
  const copy = await offline.getMeta<{ etag: string | null; data: KanjiVgFont }>(KANJIVG_COPY);
  try {
    const r = await send<KanjiVgFont>('GET', 'api/kanjivg', undefined, copy?.etag ? { 'if-none-match': copy.etag } : {});
    if (r.status === 304 && copy) return copy.data;
    await offline.setMeta(KANJIVG_COPY, { etag: r.etag, data: r.data });
    return r.data;
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) await offline.setMeta(KANJIVG_COPY, undefined);
    else if (e instanceof ApiError && e.status === 0 && copy) return copy.data;
    throw e;
  }
}

export type LinkKind = 'octoprint' | 'moonraker';
export interface LinkSummary {
  disabled?: boolean;
  kind: LinkKind;
  url: string;
  hasKey: boolean;
}
export interface LinkInfo {
  /** False unless the server's operator allows printer hosts (INKPLOT_PRINTER_HOSTS). */
  enabled: boolean;
  hosts: string[];
  links: Record<string, LinkSummary>;
}
export type LinkState = 'idle' | 'printing' | 'paused' | 'busy' | 'done' | 'cancelled' | 'error' | 'offline';
export interface MoonView {
  state: LinkState;
  identity: string;
  cameras: { name: string; available: boolean; stream: boolean }[];
  owned: boolean;
  live: null | {
    klipper: string;
    warning: string;
    job: string;
    file: string;
    filePosition: number | null;
    progress: number | null;
    elapsed: number | null;
    remaining: number | null;
    min: number[];
    max: number[];
    position: number[];
    homed: string;
    heaters: { name: string; temperature: number | null; target: number | null }[];
    controls: boolean;
    baseControls?: boolean;
    canDip?: boolean;
    idle: boolean;
    canHome: boolean;
    individual: boolean;
    canJog: boolean;
    canMeasure: boolean;
    reason: 'configuration' | 'heat' | 'limits' | 'axes' | 'position' | null;
  };
}
export interface LinkStatus {
  state: LinkState;
  file?: string;
  /** 0–1 of the file. */
  progress?: number;
  /** Bytes the printer has read. */
  filePosition?: number;
  /** The printer software's own words. */
  message?: string;
  /** The file InkPlot uploaded and may still start, if any. */
  uploaded: string | null;
}
const linkUrl = (printerId: string) => `api/links/${encodeURIComponent(printerId)}`;

export const api = {
  health: () => request<{ ok: boolean; version: string }>('GET', 'api/health'),
  documents: crud<InkDocument, DocumentSummary>('documents'),
  templates: crud<InkDocument, DocumentSummary>('templates'),
  signatures: crud<SignatureRecord, SignatureSummary>('signatures'),
  profiles: crud<HandwritingProfile, ProfileSummary>('profiles'),
  printers: crud<PrinterProfile, PrinterSummary>('printers'),
  /** The user's own KanjiVG copy (kanji fallback and stroke order), if imported. */
  kanjiVg: {
    get: getKanjiVg,
    put: (font: KanjiVgFont) => request<{ ok: true; characters: number }>('PUT', 'api/kanjivg', font),
    remove: async () => {
      await request<{ ok: true }>('DELETE', 'api/kanjivg');
      await offline.setMeta(KANJIVG_COPY, undefined);
    },
  },
  getSettings: () => request<Settings>('GET', 'api/settings'),
  /** Saved on this device until the server is back, if it cannot be reached. */
  putSettings: (s: Settings) => offline.putSettings(s),
  /** Optional login (INKPLOT_PASSWORD on the server). Straight to the server: never kept offline. */
  auth: {
    status: () => request<AuthStatus>('GET', 'api/auth'),
    login: (password: string) => request<null>('POST', 'api/auth/login', { password }),
    logout: () => request<null>('POST', 'api/auth/logout'),
    logoutAll: () => request<null>('POST', 'api/auth/logout-all'),
  },
  backupUrl: 'api/backup',
  /** Version history of documents, templates, handwriting profiles and printers; needs the server. */
  revisions: {
    list: (c: Collection, id: string) => request<RevisionInfo[]>('GET', `${itemUrl(c, id)}/revisions`),
    get: <T>(c: Collection, id: string, rev: string) => request<T>('GET', `${itemUrl(c, id)}/revisions/${encodeURIComponent(rev)}`),
    /** Keep the version the server has now, for good. */
    keep: (c: Collection, id: string) => request<RevisionInfo>('POST', `${itemUrl(c, id)}/revisions`),
    clear: (c: Collection, id: string) => request<{ ok: true }>('DELETE', `${itemUrl(c, id)}/revisions`),
  },
  /** The server's backup folder and its schedule. */
  backups: {
    status: () => request<BackupStatus>('GET', 'api/backups'),
    create: () => request<BackupInfo>('POST', 'api/backups'),
    url: (name: string) => `api/backups/${encodeURIComponent(name)}`,
    remove: (name: string) => request<{ ok: true }>('DELETE', `api/backups/${encodeURIComponent(name)}`),
    restore: (name: string, check: boolean) => request<RestoreResult>('POST', `api/backups/${encodeURIComponent(name)}/restore${check ? '?check=1' : ''}`),
  },
  /** Optional connections to OctoPrint / Moonraker, kept on the server (API keys never come back). */
  links: {
    list: () => request<LinkInfo>('GET', 'api/links'),
    /** apiKey: a new key, null to remove it, undefined to keep the stored one. */
    put: (printerId: string, link: { kind: LinkKind; url: string; disabled?: boolean; apiKey?: string | null }) => request<LinkSummary>('PUT', linkUrl(printerId), link),
    remove: (printerId: string) => request<{ ok: true }>('DELETE', linkUrl(printerId)),
    test: (printerId: string) => request<{ software: string; ready: boolean; detail?: string }>('POST', `${linkUrl(printerId)}/test`),
    live: (id: string) => request<MoonView>('GET', linkUrl(id) + '/live'),
    camera: (id: string, n: number) => linkUrl(id) + '/camera/' + n,
    motion: (id: string, action: 'home' | 'jog', axis: string, step: number, speed: number, clearance?:number) =>
      request('POST', linkUrl(id) + '/motion', { action, axis, step, speed, clearance, confirm: true, holderRemoved: action === 'home', once: action === 'home' }),
    setupDip: (id: string, position: readonly number[], stage: 'dot' | 'inspect', bottom: number, top: number) =>
      request('POST', linkUrl(id) + '/motion', { action: 'setup-dip', position, stage, bottom, top, confirm: true }),
    setupTarget: (id: string, position: readonly number[], target: readonly number[] | null, clearance: number,
      plan: { x: number; y: number; raiseTo: number | null }) =>
      request('POST', linkUrl(id) + '/motion', { action: 'setup-target', stage: target ? 'paper' : 'center', position,
        target, clearance, x: plan.x, y: plan.y, raiseTo: plan.raiseTo, penRemoved: target === null, confirm: true }),
    setupJog: (id: string, stage: 'insert' | 'contact' | 'lift' | 'paper', axis: string, step: number, position: readonly number[], clearance?: number) =>
      request('POST', linkUrl(id) + '/motion', { action: 'setup-jog', stage, axis, step, position, clearance, confirm: true }),
    status: (printerId: string) => request<LinkStatus>('GET', `${linkUrl(printerId)}/status`),
    /** The server checks the file against the stored printer profile; nothing starts. */
    upload: (printerId: string, name: string, gcode: string) => request<{ file: string; bytes: number; drawing: boolean }>('POST', `${linkUrl(printerId)}/upload`, { name, gcode }),
    start: (printerId: string, file: string) => request<{ ok: true; file: string }>('POST', `${linkUrl(printerId)}/start`, { file, confirmed: true }),
    control: (printerId: string, action: 'pause' | 'resume' | 'cancel') => request<{ ok: true }>('POST', `${linkUrl(printerId)}/${action}`, { confirmed: true }),
  },
  /** Restore an uploaded backup; with `check`, only say what it would do. */
  restore: (zip: Blob, check: boolean) => request<RestoreResult>('POST', `api/restore${check ? '?check=1' : ''}`, zip, 'application/zip'),
};

/** Trigger a browser download of generated content. */
export function downloadBlob(data: BlobPart, filename: string, type: string): void {
  const blob = new Blob([data], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function safeFilename(name: string, fallback = 'inkplot'): string {
  // Letters and digits of any script stay (はがき-山田様.svg); path separators, control and
  // punctuation characters go, and so do leading dots.
  const cleaned = name
    .normalize('NFC')
    .replace(/[^\p{L}\p{M}\p{N}\s._-]/gu, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/^\.+/, '');
  return Array.from(cleaned).slice(0, 80).join('') || fallback;
}
