// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useMemo, useReducer } from 'react';
import type { InkDocument } from '@inkplot/core';

const MAX_HISTORY = 200;
const COALESCE_MS = 900;

interface Snapshot {
  doc: InkDocument;
  selection: string[];
  pageIndex: number;
}

export interface EditorState {
  doc: InkDocument;
  pageIndex: number;
  layerId: string;
  selection: string[];
  past: Snapshot[];
  future: Snapshot[];
  /** Document state before an ongoing drag/draw gesture (changes during the gesture are transient). */
  gestureBase: Snapshot | null;
  lastKey: string | null;
  lastTime: number;
  /** Increments on every document change (autosave trigger). */
  revision: number;
}

export interface ChangeOptions {
  selection?: string[];
  pageIndex?: number;
  layerId?: string;
  /** Consecutive changes with the same key within a short time form one undo step (typing, nudging). */
  key?: string;
}

type Action =
  | { type: 'change'; recipe: (doc: InkDocument, s: EditorState) => InkDocument; opts: ChangeOptions; time: number }
  | { type: 'begin' }
  | { type: 'end' }
  | { type: 'cancel' }
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'select'; ids: string[] }
  | { type: 'page'; index: number }
  | { type: 'layer'; id: string }
  | { type: 'load'; doc: InkDocument };

function topLayerId(doc: InkDocument, pageIndex: number): string {
  const layers = doc.pages[pageIndex]?.layers ?? [];
  return layers[layers.length - 1]?.id ?? '';
}

function fixLayer(doc: InkDocument, pageIndex: number, layerId: string): string {
  const page = doc.pages[pageIndex];
  return page?.layers.some((l) => l.id === layerId) ? layerId : topLayerId(doc, pageIndex);
}

function existing(doc: InkDocument, pageIndex: number, ids: string[]): string[] {
  const page = doc.pages[pageIndex];
  if (!page) return [];
  const all = new Set(page.layers.flatMap((l) => l.objects.map((o) => o.id)));
  return ids.filter((id) => all.has(id));
}

function reducer(s: EditorState, a: Action): EditorState {
  switch (a.type) {
    case 'change': {
      const doc = a.recipe(s.doc, s);
      const pageIndex = Math.min(Math.max(0, a.opts.pageIndex ?? s.pageIndex), doc.pages.length - 1);
      const selection = existing(doc, pageIndex, a.opts.selection ?? s.selection);
      const layerId = fixLayer(doc, pageIndex, a.opts.layerId ?? s.layerId);
      if (doc === s.doc) return { ...s, selection, pageIndex, layerId };
      const snap: Snapshot = { doc: s.doc, selection: s.selection, pageIndex: s.pageIndex };
      const next = { ...s, doc, selection, pageIndex, layerId, future: [], revision: s.revision + 1 };
      if (s.gestureBase) return next; // committed at gesture end
      const coalesce = a.opts.key !== undefined && a.opts.key === s.lastKey && a.time - s.lastTime < COALESCE_MS;
      return {
        ...next,
        past: coalesce ? s.past : [...s.past, snap].slice(-MAX_HISTORY),
        lastKey: a.opts.key ?? null,
        lastTime: a.time,
      };
    }
    case 'begin':
      return s.gestureBase ? s : { ...s, gestureBase: { doc: s.doc, selection: s.selection, pageIndex: s.pageIndex }, lastKey: null };
    case 'end': {
      if (!s.gestureBase) return s;
      if (s.gestureBase.doc === s.doc) return { ...s, gestureBase: null };
      return { ...s, past: [...s.past, s.gestureBase].slice(-MAX_HISTORY), future: [], gestureBase: null };
    }
    case 'cancel': {
      if (!s.gestureBase) return s;
      return { ...s, doc: s.gestureBase.doc, selection: s.gestureBase.selection, gestureBase: null, revision: s.revision + 1 };
    }
    case 'undo': {
      const prev = s.past[s.past.length - 1];
      if (!prev || s.gestureBase) return s;
      return {
        ...s,
        doc: prev.doc,
        selection: prev.selection,
        pageIndex: Math.min(prev.pageIndex, prev.doc.pages.length - 1),
        layerId: fixLayer(prev.doc, prev.pageIndex, s.layerId),
        past: s.past.slice(0, -1),
        future: [{ doc: s.doc, selection: s.selection, pageIndex: s.pageIndex }, ...s.future],
        lastKey: null,
        revision: s.revision + 1,
      };
    }
    case 'redo': {
      const next = s.future[0];
      if (!next || s.gestureBase) return s;
      return {
        ...s,
        doc: next.doc,
        selection: next.selection,
        pageIndex: Math.min(next.pageIndex, next.doc.pages.length - 1),
        layerId: fixLayer(next.doc, next.pageIndex, s.layerId),
        past: [...s.past, { doc: s.doc, selection: s.selection, pageIndex: s.pageIndex }],
        future: s.future.slice(1),
        lastKey: null,
        revision: s.revision + 1,
      };
    }
    case 'select':
      return { ...s, selection: existing(s.doc, s.pageIndex, a.ids) };
    case 'page': {
      const index = Math.min(Math.max(0, a.index), s.doc.pages.length - 1);
      if (index === s.pageIndex) return s;
      return { ...s, pageIndex: index, selection: [], layerId: topLayerId(s.doc, index) };
    }
    case 'layer':
      return { ...s, layerId: fixLayer(s.doc, s.pageIndex, a.id) };
    case 'load':
      return initState(a.doc);
  }
}

function initState(doc: InkDocument): EditorState {
  return {
    doc,
    pageIndex: 0,
    layerId: topLayerId(doc, 0),
    selection: [],
    past: [],
    future: [],
    gestureBase: null,
    lastKey: null,
    lastTime: 0,
    revision: 0,
  };
}

export interface EditorApi {
  state: EditorState;
  change: (recipe: (doc: InkDocument, s: EditorState) => InkDocument, opts?: ChangeOptions) => void;
  begin: () => void;
  end: () => void;
  cancel: () => void;
  undo: () => void;
  redo: () => void;
  select: (ids: string[]) => void;
  setPage: (i: number) => void;
  setLayer: (id: string) => void;
}

export function useEditorState(initial: InkDocument): EditorApi {
  const [state, dispatch] = useReducer(reducer, initial, initState);
  const change = useCallback(
    (recipe: (doc: InkDocument, s: EditorState) => InkDocument, opts: ChangeOptions = {}) => dispatch({ type: 'change', recipe, opts, time: Date.now() }),
    [],
  );
  const api = useMemo(
    () => ({
      change,
      begin: () => dispatch({ type: 'begin' }),
      end: () => dispatch({ type: 'end' }),
      cancel: () => dispatch({ type: 'cancel' }),
      undo: () => dispatch({ type: 'undo' }),
      redo: () => dispatch({ type: 'redo' }),
      select: (ids: string[]) => dispatch({ type: 'select', ids }),
      setPage: (index: number) => dispatch({ type: 'page', index }),
      setLayer: (id: string) => dispatch({ type: 'layer', id }),
    }),
    [change],
  );
  return { state, ...api };
}

export const __test = { reducer, initState };
