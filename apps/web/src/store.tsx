// SPDX-License-Identifier: AGPL-3.0-only
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { kanjiVgProvider, type DocumentSummary, type FontRef, type HandwritingProfile, type KanjiVgFont, type ResourceResolver } from '@inkplot/core';
import { api, ApiError, offline, type PrinterSummary, type Settings } from './api';
import { detectLang } from './i18n';
import { isUnreachable, type OfflineStatus } from './offline';

/* ---------------- Routing (hash based, works behind any reverse proxy path) ---------------- */

export type Route =
  | { name: 'home' }
  | { name: 'editor'; id?: string }
  | { name: 'handwriting'; id?: string }
  | { name: 'letter'; id?: string }
  | { name: 'plot'; id?: string; printerId?: string }
  | { name: 'printers'; id?: string }
  | { name: 'settings' };

export function parseHash(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  const [head, id] = parts;
  switch (head) {
    case 'editor':
    case 'handwriting':
    case 'letter':
    case 'printers':
      return id ? { name: head, id } : { name: head };
    case 'plot':
      return parts[2] ? { name: 'plot', id, printerId: parts[2] } : { name: 'plot', id };
    case 'settings':
      return { name: 'settings' };
    default:
      return { name: 'home' };
  }
}

export function routeHref(r: Route): string {
  if (r.name === 'home') return '#/';
  const id = 'id' in r && r.id ? `/${encodeURIComponent(r.id)}` : '';
  const printer = r.name === 'plot' && r.id && r.printerId ? `/${encodeURIComponent(r.printerId)}` : '';
  return `#/${r.name}${id}${printer}`;
}

export function navigate(r: Route): void {
  const h = routeHref(r);
  if (location.hash !== h) location.hash = h;
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseHash(location.hash));
  useEffect(() => {
    const f = () => setRoute(parseHash(location.hash));
    window.addEventListener('hashchange', f);
    return () => window.removeEventListener('hashchange', f);
  }, []);
  return route;
}

/* ---------------- Shared data ---------------- */

interface LetterDraft { name: string; body: string; font: FontRef; vertical: boolean }

interface AppData {
  letterDraft: LetterDraft | null;
  setLetterDraft: (draft: LetterDraft | null) => void;
  /** Whether the server answered the last request; null before the first. */
  online: boolean | null;
  /** Offline copies and changes waiting for the server. */
  sync: OfflineStatus;
  settings: Settings;
  updateSettings: (patch: Partial<Settings>) => Promise<void>;
  /** Load the settings from the server again (after a restore). */
  refreshSettings: () => Promise<void>;
  documents: DocumentSummary[];
  printers: PrinterSummary[];
  /** Fully loaded handwriting profiles (needed to lay out handwritten text). */
  profiles: HandwritingProfile[];
  resolver: ResourceResolver;
  /** The imported KanjiVG copy, or null; its kanji are fallback glyphs through `resolver`. */
  kanjiVg: KanjiVgFont | null;
  refreshKanjiVg: () => Promise<void>;
  refreshDocuments: () => Promise<void>;
  refreshPrinters: () => Promise<void>;
  refreshProfiles: () => Promise<void>;
  saveProfile: (p: HandwritingProfile) => Promise<void>;
  deleteProfile: (id: string) => Promise<void>;
  lastDocumentId: string | null;
  setLastDocumentId: (id: string | null) => void;
}

const DEFAULT_SETTINGS: Settings = { theme: 'system', language: detectLang(navigator.language), defaultPrinterId: null };

const AppContext = createContext<AppData | null>(null);

export function useApp(): AppData {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp outside AppProvider');
  return ctx;
}

const LAST_DOC_KEY = 'inkplot.lastDocument';

export function AppProvider({ children }: { children: ReactNode }) {
  const [sync, setSync] = useState<OfflineStatus>(() => offline.state);
  useEffect(() => offline.subscribe(setSync), []);
  useEffect(() => offline.start(), []);
  const online = sync.reachable;
  const [settings, setSettings] = useState<Settings>(() => {
    try {
      const cached = localStorage.getItem('inkplot.settings');
      if (cached) return { ...DEFAULT_SETTINGS, ...(JSON.parse(cached) as Partial<Settings>) };
    } catch {
      /* ignore */
    }
    return DEFAULT_SETTINGS;
  });
  const [documents, setDocuments] = useState<DocumentSummary[]>([]);
  const [printers, setPrinters] = useState<PrinterSummary[]>([]);
  const [profiles, setProfiles] = useState<HandwritingProfile[]>([]);
  const [letterDraft, setLetterDraft] = useState<LetterDraft | null>(null);
  const [lastDocumentId, setLastDoc] = useState<string | null>(() => localStorage.getItem(LAST_DOC_KEY));
  const [kanjiVg, setKanjiVg] = useState<KanjiVgFont | null>(null);

  const refreshDocuments = useCallback(async () => setDocuments(await api.documents.list()), []);
  const refreshSettings = useCallback(async () => {
    const s = await api.getSettings();
    setSettings(s);
    localStorage.setItem('inkplot.settings', JSON.stringify(s));
  }, []);

  const refreshKanjiVg = useCallback(async () => {
    try {
      setKanjiVg(await api.kanjiVg.get());
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) setKanjiVg(null);
      else throw e;
    }
  }, []);
  const refreshPrinters = useCallback(async () => setPrinters(await api.printers.list()), []);
  // A refresh loads summaries and then fetches each profile. Retain edits made
  // during either step, including optimistic saves already in progress.
  const pendingProfiles = useRef(new Set<HandwritingProfile>());
  const profileRead = useRef<Set<string> | null>(null);
  const refreshProfiles = useCallback(async () => {
    const changed = new Set([...pendingProfiles.current].map(p => p.id));
    profileRead.current = changed;
    const list = await api.profiles.list();
    // Offline, only profiles this device has kept can load; the others are left out until the server is back.
    const full = await Promise.allSettled(list.map((p) => api.profiles.get(p.id)));
    if (profileRead.current !== changed) return;
    profileRead.current = null;
    const loaded = full.flatMap(r => r.status === 'fulfilled' && !changed.has(r.value.id) ? [r.value] : []);
    setProfiles(current => [...loaded, ...current.filter(p => changed.has(p.id))]);
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      // Without the server, the last settings seen here stay (they are kept in localStorage).
      const s = await api.getSettings().catch((e: unknown) => (isUnreachable(e) ? null : Promise.reject(e)));
      if (cancelled) return;
      if (s) {
        setSettings(s);
        localStorage.setItem('inkplot.settings', JSON.stringify(s));
      }
      // Each from the server, or from this device's copies while it cannot be reached.
      await Promise.allSettled([refreshDocuments(), refreshPrinters(), refreshProfiles()]);
      // Several megabytes when present; loaded after everything else.
      await refreshKanjiVg().catch(() => undefined);
    })().catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [refreshDocuments, refreshPrinters, refreshProfiles, refreshKanjiVg]);

  const updateSettings = useCallback(
    async (patch: Partial<Settings>) => {
      const next = { ...settings, ...patch };
      setSettings(next);
      localStorage.setItem('inkplot.settings', JSON.stringify(next));
      await api.putSettings(next);
    },
    [settings],
  );

  const saveProfile = useCallback(async (p: HandwritingProfile) => {
    const updated = { ...p, updatedAt: new Date().toISOString() };
    pendingProfiles.current.add(updated);
    profileRead.current?.add(p.id);
    setProfiles((list) => {
      const i = list.findIndex((x) => x.id === p.id);
      if (i < 0) return [...list, updated];
      const copy = list.slice();
      copy[i] = updated;
      return copy;
    });
    try {
      await api.profiles.put(p.id, updated);
    } finally {
      pendingProfiles.current.delete(updated);
    }
  }, []);

  const deleteProfile = useCallback(async (id: string) => {
    await api.profiles.remove(id);
    profileRead.current?.add(id);
    setProfiles((list) => list.filter((p) => p.id !== id));
  }, []);

  const setLastDocumentId = useCallback((id: string | null) => {
    setLastDoc(id);
    if (id) localStorage.setItem(LAST_DOC_KEY, id);
    else localStorage.removeItem(LAST_DOC_KEY);
  }, []);

  const fallbacks = useMemo(() => (kanjiVg ? [kanjiVgProvider(kanjiVg)] : []), [kanjiVg]);
  const resolver = useMemo<ResourceResolver>(() => {
    const map = new Map(profiles.map((p) => [p.id, p]));
    return { getStyle: (pid, sid) => map.get(pid)?.styles.find((s) => s.id === sid), fallbacks };
  }, [profiles, fallbacks]);

  const value = useMemo<AppData>(
    () => ({
      online,
      sync,
      settings,
      updateSettings,
      documents,
      printers,
      profiles,
      resolver,
      kanjiVg,
      refreshKanjiVg,
      refreshSettings,
      refreshDocuments,
      refreshPrinters,
      refreshProfiles,
      saveProfile,
      deleteProfile,
      letterDraft, setLetterDraft,
      lastDocumentId,
      setLastDocumentId,
    }),
    [letterDraft, online, sync, settings, updateSettings, documents, printers, profiles, resolver, kanjiVg, refreshKanjiVg, refreshSettings, refreshDocuments, refreshPrinters, refreshProfiles, saveProfile, deleteProfile, lastDocumentId, setLastDocumentId],
  );
  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

/** Applies the theme setting to <html data-theme>. */
/** Follow the theme setting (null: leave the page as it is). */
export function useApplyTheme(theme: Settings['theme'] | null): void {
  useEffect(() => {
    if (theme === null) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const dark = theme === 'dark' || (theme === 'system' && mq.matches);
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    };
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [theme]);
}

