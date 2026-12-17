// SPDX-License-Identifier: AGPL-3.0-only
import type { DocumentSummary, HandwritingProfile, InkDocument, KanjiVgFont, PrinterProfile, ProfileSummary, SignatureRecord, SignatureSummary } from '@inkplot/core';
import type { Lang } from './i18n';

export interface PrinterSummary {
  id: string;
  name: string;
  firmware: string;
  updatedAt: string;
}

export interface Settings {
  theme: 'system' | 'light' | 'dark';
  language: Lang;
  defaultPrinterId: string | null;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function request<T>(method: string, url: string, body?: unknown, contentType = 'application/json'): Promise<T> {
  const init: RequestInit = { method, headers: {} };
  if (body !== undefined) {
    (init.headers as Record<string, string>)['content-type'] = contentType;
    init.body = contentType === 'application/json' ? JSON.stringify(body) : (body as BodyInit);
  }
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    throw new ApiError(0, 'The InkPlot server cannot be reached.');
  }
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
    const d = data as { message?: string; issues?: unknown } | null;
    throw new ApiError(res.status, d?.message ?? `Request failed (${res.status})`, d?.issues);
  }
  return data as T;
}

type Collection = 'documents' | 'templates' | 'profiles' | 'printers' | 'signatures';

const crud = <Full, Summary>(name: Collection) => ({
  list: () => request<Summary[]>('GET', `api/${name}`),
  get: (id: string) => request<Full>('GET', `api/${name}/${encodeURIComponent(id)}`),
  put: (id: string, data: Full) => request<{ ok: true }>('PUT', `api/${name}/${encodeURIComponent(id)}`, data),
  remove: (id: string) => request<{ ok: true }>('DELETE', `api/${name}/${encodeURIComponent(id)}`),
});

export const api = {
  health: () => request<{ ok: boolean; version: string }>('GET', 'api/health'),
  documents: crud<InkDocument, DocumentSummary>('documents'),
  templates: crud<InkDocument, DocumentSummary>('templates'),
  signatures: crud<SignatureRecord, SignatureSummary>('signatures'),
  profiles: crud<HandwritingProfile, ProfileSummary>('profiles'),
  printers: crud<PrinterProfile, PrinterSummary>('printers'),
  /** The user's own KanjiVG copy (kanji fallback and stroke order), if imported. */
  kanjiVg: {
    get: () => request<KanjiVgFont>('GET', 'api/kanjivg'),
    put: (font: KanjiVgFont) => request<{ ok: true; characters: number }>('PUT', 'api/kanjivg', font),
    remove: () => request<{ ok: true }>('DELETE', 'api/kanjivg'),
  },
  getSettings: () => request<Settings>('GET', 'api/settings'),
  putSettings: (s: Settings) => request<Settings>('PUT', 'api/settings', s),
  backupUrl: 'api/backup',
  restore: (zip: Blob) => request<{ ok: true; restored: number; skipped: string[] }>('POST', 'api/restore', zip, 'application/zip'),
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
