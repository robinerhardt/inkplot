// SPDX-License-Identifier: AGPL-3.0-only
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react';
import { Maximize, Minus, Plus } from 'lucide-react';
import {
  identityTransform,
  isEmptyBounds,
  newId,
  type Bounds,
  type DocObject,
  type FontRef,
  type InkDocument,
  type InkObject,
  type InkPoint,
  type Page,
  type Pen,
  type PlotPath,
  type ResourceResolver,
  type Vec2,
} from '@inkplot/core';
import { useT } from '../i18n';
import { matrixAttr, objectBounds, objectGeometry, ObjectView, PageBackdrop, polylinesToD, selectionBounds } from '../components/render';
import type { EditorApi } from './history';
import { isComposing } from '../keys';
import { capturePointer, isPalm, penExtras } from '../pen';
import {
  addObjects,
  editableIds,
  mapObjects,
  moveObject,
  needsUniformScale,
  polylineHit,
  rotateObject,
  scaleObject,
  selectedObjects,
  toLocal,
  updatePage,
  boundsIntersect,
  boundsFromPoints,
} from './model';

export type Tool = 'select' | 'pan' | 'pen' | 'line' | 'rect' | 'ellipse' | 'text';

export interface CanvasHandle {
  zoomBy: (factor: number) => void;
  fit: () => void;
}

interface View {
  x: number;
  y: number;
  zoom: number; // screen px per mm
}

type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

type Drag =
  | { kind: 'pan'; sx: number; sy: number; view: View }
  | { kind: 'move'; start: Vec2; orig: Map<string, DocObject>; bounds: Bounds; targets: Bounds[]; moved: boolean }
  | { kind: 'scale'; handle: Handle; bounds: Bounds; orig: Map<string, DocObject>; uniform: boolean }
  | { kind: 'rotate'; pivot: Vec2; startAngle: number; orig: Map<string, DocObject> }
  | { kind: 'marquee'; start: Vec2; additive: boolean; base: string[] }
  | { kind: 'draw'; points: number[][]; t0: number; pointerType: string }
  | { kind: 'shape'; tool: 'line' | 'rect' | 'ellipse'; start: Vec2 }
  | { kind: 'guide'; axis: 'x' | 'y'; index: number | null };

interface Live {
  marquee?: Bounds;
  draw?: Vec2[];
  shape?: { tool: 'line' | 'rect' | 'ellipse'; a: Vec2; b: Vec2 };
  guide?: { axis: 'x' | 'y'; pos: number; remove: boolean };
  snap?: { x: number[]; y: number[] };
  rotation?: number;
}

const RULER = 20;
const MIN_ZOOM = 0.2;
const MAX_ZOOM = 80;

export interface CanvasProps {
  ed: EditorApi;
  tool: Tool;
  setTool: (t: Tool) => void;
  resolver: ResourceResolver;
  showGrid: boolean;
  gridSize: number;
  snap: boolean;
  showRulers: boolean;
  plot: { paths: PlotPath[]; pens: Pen[] } | null;
  activePenId: string | null;
  defaultFont: FontRef;
  onContextMenu: (x: number, y: number) => void;
  onEditText: (id: string) => void;
  handleRef?: Ref<CanvasHandle>;
}

function hitTest(page: Page, p: Vec2, zoom: number, resolver: ResourceResolver): DocObject | null {
  const tolPx = 6;
  for (let li = page.layers.length - 1; li >= 0; li--) {
    const layer = page.layers[li]!;
    if (!layer.visible || layer.locked) continue;
    for (let oi = layer.objects.length - 1; oi >= 0; oi--) {
      const o = layer.objects[oi]!;
      if (o.hidden || o.locked) continue;
      const g = objectGeometry(o, resolver);
      const s = Math.max(1e-6, Math.hypot(o.transform.scaleX, 0) || 1);
      const tol = tolPx / zoom / s;
      const lp = toLocal(o, p);
      const b = g.bounds;
      const inBounds = !isEmptyBounds(b) && lp[0] >= b.minX - tol && lp[0] <= b.maxX + tol && lp[1] >= b.minY - tol && lp[1] <= b.maxY + tol;
      const byBounds = o.type === 'ink' || o.type === 'text' || o.type === 'image' || o.type === 'group' || ('fill' in o && o.fill?.mode === 'hatch');
      if (byBounds ? inBounds : inBounds && polylineHit(g.polys, lp, tol)) return o;
    }
  }
  return null;
}

function niceStep(zoom: number): number {
  for (const s of [1, 2, 5, 10, 20, 50, 100, 200, 500]) if (s * zoom >= 48) return s;
  return 1000;
}

export function Canvas(props: CanvasProps) {
  const { ed, tool, resolver, showGrid, gridSize, snap, showRulers, plot } = props;
  const t = useT();
  const { doc, pageIndex, selection, layerId } = ed.state;
  const page = doc.pages[pageIndex]!;
  const wrapRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [view, setView] = useState<View>({ x: 40, y: 40, zoom: 2 });
  const viewRef = useRef(view);
  useLayoutEffect(() => {
    viewRef.current = view;
  }, [view]);
  const [size, setSize] = useState({ w: 800, h: 600 });
  const [live, setLive] = useState<Live>({});
  const drag = useRef<Drag | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number; type: string }>());
  const pinch = useRef<{ dist: number; cx: number; cy: number; view: View } | null>(null);
  const spaceDown = useRef(false);
  const lastInk = useRef<{ id: string; time: number; bounds: Bounds } | null>(null);
  const stateRef = useRef(ed.state);
  useLayoutEffect(() => {
    stateRef.current = ed.state;
  }, [ed.state]);
  const offset = showRulers ? RULER : 0;

  const pens = useMemo(() => new Map(doc.pens.map((p) => [p.id, p])), [doc.pens]);
  const fallbackPen = doc.pens[0] ?? { id: 'none', name: '', color: '#1f2937', width: 0.4 };

  /* ---------- View ---------- */

  const fit = useCallback(() => {
    const el = wrapRef.current;
    if (!el) return;
    const w = el.clientWidth - offset;
    const h = el.clientHeight - offset;
    const pg = stateRef.current.doc.pages[stateRef.current.pageIndex]!;
    const zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.min((w - 48) / pg.width, (h - 48) / pg.height)));
    setView({ zoom, x: offset + (w - pg.width * zoom) / 2, y: offset + (h - pg.height * zoom) / 2 });
  }, [offset]);

  const zoomAt = useCallback((factor: number, sx?: number, sy?: number) => {
    setView((v) => {
      const zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, v.zoom * factor));
      const cx = sx ?? (wrapRef.current?.clientWidth ?? 0) / 2;
      const cy = sy ?? (wrapRef.current?.clientHeight ?? 0) / 2;
      const k = zoom / v.zoom;
      return { zoom, x: cx - (cx - v.x) * k, y: cy - (cy - v.y) * k };
    });
  }, []);

  useImperativeHandle(props.handleRef, () => ({ zoomBy: (f) => zoomAt(f), fit }), [zoomAt, fit]);

  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  // Fit when the page changes (or its size).
  useLayoutEffect(() => {
    fit();
  }, [pageIndex, page.width, page.height, fit]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) {
        zoomAt(Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0025)), e.clientX - r.left, e.clientY - r.top);
      } else {
        const k = e.deltaMode === 1 ? 16 : 1;
        const dx = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX;
        const dy = e.shiftKey && !e.deltaX ? 0 : e.deltaY;
        setView((v) => ({ ...v, x: v.x - dx * k, y: v.y - dy * k }));
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    // Safari trackpad pinch
    const onGesture = (e: Event) => e.preventDefault();
    el.addEventListener('gesturestart', onGesture);
    return () => {
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('gesturestart', onGesture);
    };
  }, [zoomAt]);

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !isTyping(e)) {
        spaceDown.current = true;
        if (wrapRef.current) wrapRef.current.style.cursor = 'grab';
        e.preventDefault();
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        spaceDown.current = false;
        if (wrapRef.current) wrapRef.current.style.cursor = '';
      }
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, []);

  const toPage = useCallback((clientX: number, clientY: number): Vec2 => {
    const r = wrapRef.current!.getBoundingClientRect();
    const v = viewRef.current;
    return [(clientX - r.left - v.x) / v.zoom, (clientY - r.top - v.y) / v.zoom];
  }, []);

  /* ---------- Snapping ---------- */

  const snapValue = useCallback(
    (value: number, axis: 'x' | 'y', extra: number[] = []): { v: number; line: number | null } => {
      if (!snap) return { v: value, line: null };
      const thr = 6 / viewRef.current.zoom;
      const pg = stateRef.current.doc.pages[stateRef.current.pageIndex]!;
      const size = axis === 'x' ? pg.width : pg.height;
      const cands = [0, size, size / 2, ...(axis === 'x' ? [pg.margins.left, pg.width - pg.margins.right] : [pg.margins.top, pg.height - pg.margins.bottom]), ...(pg.guides?.[axis] ?? []), ...extra];
      let best: number | null = null;
      for (const c of cands) if (Math.abs(c - value) <= thr && (best === null || Math.abs(c - value) < Math.abs(best - value))) best = c;
      if (best !== null) return { v: best, line: best };
      if (showGrid && gridSize > 0) {
        const g = Math.round(value / gridSize) * gridSize;
        if (Math.abs(g - value) <= thr) return { v: g, line: null };
      }
      return { v: value, line: null };
    },
    [snap, showGrid, gridSize],
  );

  const snapPoint = useCallback((p: Vec2): Vec2 => [snapValue(p[0], 'x').v, snapValue(p[1], 'y').v], [snapValue]);

  /** Snap a moved bounding box: returns corrected delta and the guide lines used. */
  const snapMove = useCallback(
    (b: Bounds, dx: number, dy: number, targets: Bounds[]): { dx: number; dy: number; lines: { x: number[]; y: number[] } } => {
      if (!snap) return { dx, dy, lines: { x: [], y: [] } };
      const xs = targets.flatMap((tb) => [tb.minX, (tb.minX + tb.maxX) / 2, tb.maxX]);
      const ys = targets.flatMap((tb) => [tb.minY, (tb.minY + tb.maxY) / 2, tb.maxY]);
      const best = (vals: number[], axis: 'x' | 'y', extra: number[]) => {
        let out: { corr: number; line: number | null } | null = null;
        for (const v of vals) {
          const s = snapValue(v, axis, extra);
          const corr = s.v - v;
          if (corr !== 0 || s.line !== null) if (!out || Math.abs(corr) < Math.abs(out.corr)) out = { corr, line: s.line };
        }
        return out;
      };
      const bx = best([b.minX + dx, (b.minX + b.maxX) / 2 + dx, b.maxX + dx], 'x', xs);
      const by = best([b.minY + dy, (b.minY + b.maxY) / 2 + dy, b.maxY + dy], 'y', ys);
      return {
        dx: dx + (bx?.corr ?? 0),
        dy: dy + (by?.corr ?? 0),
        lines: { x: bx?.line != null ? [bx.line] : [], y: by?.line != null ? [by.line] : [] },
      };
    },
    [snap, snapValue],
  );

  /* ---------- Pointer handling ---------- */

  const selBounds = useMemo(() => selectionBounds(selectedObjects(page, selection), resolver), [page, selection, resolver]);
  const editable = useMemo(() => editableIds(page, selection), [page, selection]);

  const handleAt = useCallback(
    (p: Vec2): Handle | 'rotate' | null => {
      if (!editable.size || isEmptyBounds(selBounds) || plot) return null;
      const z = viewRef.current.zoom;
      const r = 7 / z;
      const b = selBounds;
      const cx = (b.minX + b.maxX) / 2;
      const cy = (b.minY + b.maxY) / 2;
      if (Math.hypot(p[0] - cx, p[1] - (b.minY - 24 / z)) <= r + 2 / z) return 'rotate';
      const pts: [Handle, number, number][] = [
        ['nw', b.minX, b.minY],
        ['n', cx, b.minY],
        ['ne', b.maxX, b.minY],
        ['e', b.maxX, cy],
        ['se', b.maxX, b.maxY],
        ['s', cx, b.maxY],
        ['sw', b.minX, b.maxY],
        ['w', b.minX, cy],
      ];
      for (const [h, x, y] of pts) if (Math.abs(p[0] - x) <= r && Math.abs(p[1] - y) <= r) return h;
      return null;
    },
    [editable, selBounds, plot],
  );

  const guideAt = useCallback(
    (p: Vec2): { axis: 'x' | 'y'; index: number } | null => {
      const tol = 4 / viewRef.current.zoom;
      const g = page.guides;
      if (!g) return null;
      for (let i = 0; i < g.x.length; i++) if (Math.abs(g.x[i]! - p[0]) <= tol) return { axis: 'x', index: i };
      for (let i = 0; i < g.y.length; i++) if (Math.abs(g.y[i]! - p[1]) <= tol) return { axis: 'y', index: i };
      return null;
    },
    [page.guides],
  );

  const layerLocked = page.layers.find((l) => l.id === layerId)?.locked ?? false;

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button === 2) return; // context menu handles it
    const el = wrapRef.current!;
    const palm = isPalm(e.nativeEvent);
    const touches = [...pointers.current].filter(([, q]) => q.type === 'touch');
    if (e.pointerType === 'touch' && [...pointers.current.values()].some((q) => q.type === 'pen')) return; // a hand landing while the pen writes
    if (e.pointerType === 'pen' && touches.length) {
      // Touches already down were the hand resting on the screen: forget them and what they started.
      for (const [id] of touches) pointers.current.delete(id);
      if (drag.current && drag.current.kind !== 'pan') ed.cancel();
      drag.current = null;
      pinch.current = null;
      setLive({});
    }
    capturePointer(el, e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });

    // Two fingers → pinch/pan; abort any gesture in progress.
    if (pointers.current.size === 2) {
      if (drag.current && drag.current.kind !== 'pan') ed.cancel();
      drag.current = null;
      setLive({});
      const [a, b] = [...pointers.current.values()];
      const r = el.getBoundingClientRect();
      pinch.current = { dist: Math.hypot(a!.x - b!.x, a!.y - b!.y), cx: (a!.x + b!.x) / 2 - r.left, cy: (a!.y + b!.y) / 2 - r.top, view: viewRef.current };
      return;
    }
    if (pointers.current.size > 2) return;

    const p = toPage(e.clientX, e.clientY);
    const panRequested = e.button === 1 || tool === 'pan' || spaceDown.current || (palm && tool !== 'select');
    if (panRequested || (plot && tool !== 'select')) {
      drag.current = { kind: 'pan', sx: e.clientX, sy: e.clientY, view: viewRef.current };
      return;
    }
    if (plot) {
      drag.current = { kind: 'pan', sx: e.clientX, sy: e.clientY, view: viewRef.current };
      return;
    }

    if (tool === 'pen') {
      if (layerLocked) return;
      drag.current = { kind: 'draw', points: [], t0: e.timeStamp, pointerType: e.pointerType };
      addDrawPoint(e.nativeEvent, p);
      return;
    }
    if (tool === 'line' || tool === 'rect' || tool === 'ellipse') {
      if (layerLocked) return;
      const sp = snapPoint(p);
      drag.current = { kind: 'shape', tool, start: sp };
      setLive({ shape: { tool, a: sp, b: sp } });
      return;
    }
    if (tool === 'text') {
      if (layerLocked) return;
      const sp = snapPoint(p);
      const obj: DocObject = {
        id: newId('txt'),
        type: 'text',
        text: t('editor.newText'),
        font: props.defaultFont,
        xHeight: 3,
        width: Math.max(20, Math.min(160, page.width - page.margins.right - sp[0])),
        align: 'left',
        lineHeight: 1,
        variation: { preset: 'natural', intensity: 1, seed: randomSeed() },
        transform: identityTransform(sp[0], sp[1]),
        ...(props.activePenId ? { penId: props.activePenId } : {}),
      };
      ed.change((d, s) => updatePage(d, s.pageIndex, (pg) => addObjects(pg, s.layerId, [obj])), { selection: [obj.id] });
      props.setTool('select');
      props.onEditText(obj.id);
      return;
    }

    // Select tool
    const h = handleAt(p);
    if (h) {
      const orig = new Map(selectedObjects(page, selection).filter((o) => editable.has(o.id)).map((o) => [o.id, o]));
      ed.begin();
      if (h === 'rotate') {
        const pivot: Vec2 = [(selBounds.minX + selBounds.maxX) / 2, (selBounds.minY + selBounds.maxY) / 2];
        drag.current = { kind: 'rotate', pivot, startAngle: Math.atan2(p[1] - pivot[1], p[0] - pivot[0]), orig };
      } else {
        drag.current = { kind: 'scale', handle: h, bounds: selBounds, orig, uniform: needsUniformScale([...orig.values()]) };
      }
      return;
    }
    const g = guideAt(p);
    const hit = hitTest(page, p, viewRef.current.zoom, resolver);
    if (g && !hit) {
      drag.current = { kind: 'guide', axis: g.axis, index: g.index };
      return;
    }
    if (hit) {
      let sel = selection;
      if (e.shiftKey || e.metaKey || e.ctrlKey) {
        sel = selection.includes(hit.id) ? selection.filter((id) => id !== hit.id) : [...selection, hit.id];
        ed.select(sel);
        if (!sel.includes(hit.id)) return;
      } else if (!selection.includes(hit.id)) {
        sel = [hit.id];
        ed.select(sel);
      }
      const movable = editableIds(page, sel);
      if (!movable.size) return;
      const orig = new Map(selectedObjects(page, sel).filter((o) => movable.has(o.id)).map((o) => [o.id, o]));
      const targets: Bounds[] = [];
      for (const l of page.layers)
        if (l.visible)
          for (const o of l.objects) {
            if (orig.has(o.id) || o.hidden || targets.length > 400) continue;
            const b = objectBounds(o, resolver);
            if (!isEmptyBounds(b)) targets.push(b);
          }
      ed.begin();
      drag.current = { kind: 'move', start: p, orig, bounds: selectionBounds([...orig.values()], resolver), targets, moved: false };
      return;
    }
    const additive = e.shiftKey || e.metaKey || e.ctrlKey;
    if (!additive) ed.select([]);
    drag.current = { kind: 'marquee', start: p, additive, base: additive ? selection : [] };
  };

  const addDrawPoint = (ev: PointerEvent, p: Vec2) => {
    const d = drag.current;
    if (d?.kind !== 'draw') return;
    const events = typeof ev.getCoalescedEvents === 'function' ? ev.getCoalescedEvents() : [];
    const list = events.length ? events : [ev];
    for (const ce of list) {
      const q = ce === ev ? p : toPage(ce.clientX, ce.clientY);
      const last = d.points[d.points.length - 1];
      if (last && Math.hypot(q[0] - last[0]!, q[1] - last[1]!) < 0.08) continue;
      d.points.push([q[0], q[1], Math.max(0, Math.round(ce.timeStamp - d.t0)), ...penExtras(ce)]);
    }
    setLive({ draw: d.points.map((q) => [q[0]!, q[1]!] as Vec2) });
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const pt = pointers.current.get(e.pointerId);
    if (pt) {
      pt.x = e.clientX;
      pt.y = e.clientY;
    }
    if (pinch.current && pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()];
      const r = wrapRef.current!.getBoundingClientRect();
      const dist = Math.hypot(a!.x - b!.x, a!.y - b!.y);
      const cx = (a!.x + b!.x) / 2 - r.left;
      const cy = (a!.y + b!.y) / 2 - r.top;
      const pv = pinch.current.view;
      const zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, (pv.zoom * dist) / Math.max(1, pinch.current.dist)));
      const k = zoom / pv.zoom;
      setView({ zoom, x: cx - (pinch.current.cx - pv.x) * k, y: cy - (pinch.current.cy - pv.y) * k });
      return;
    }
    const d = drag.current;
    if (!d) {
      if (tool === 'select' && !plot && e.pointerType === 'mouse') {
        const p = toPage(e.clientX, e.clientY);
        const h = handleAt(p);
        const cursor = h === 'rotate' ? 'grab' : h ? `${h}-resize` : guideAt(p) ? (guideAt(p)!.axis === 'x' ? 'ew-resize' : 'ns-resize') : '';
        if (svgRef.current) svgRef.current.style.cursor = cursor;
      }
      return;
    }
    const p = toPage(e.clientX, e.clientY);
    switch (d.kind) {
      case 'pan':
        setView({ ...d.view, x: d.view.x + e.clientX - d.sx, y: d.view.y + e.clientY - d.sy });
        break;
      case 'draw':
        addDrawPoint(e.nativeEvent, p);
        break;
      case 'shape': {
        let b = snapPoint(p);
        if (e.shiftKey) {
          const dx = b[0] - d.start[0];
          const dy = b[1] - d.start[1];
          if (d.tool === 'line') {
            const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
            const len = Math.hypot(dx, dy);
            b = [d.start[0] + Math.cos(ang) * len, d.start[1] + Math.sin(ang) * len];
          } else {
            const s = Math.max(Math.abs(dx), Math.abs(dy));
            b = [d.start[0] + Math.sign(dx || 1) * s, d.start[1] + Math.sign(dy || 1) * s];
          }
        }
        setLive({ shape: { tool: d.tool, a: d.start, b } });
        break;
      }
      case 'marquee': {
        const mb = boundsFromPoints(d.start, p);
        const ids: string[] = [];
        for (const l of page.layers) {
          if (!l.visible || l.locked) continue;
          for (const o of l.objects) {
            if (o.hidden || o.locked) continue;
            const ob = objectBounds(o, resolver);
            if (!isEmptyBounds(ob) && boundsIntersect(mb, ob)) ids.push(o.id);
          }
        }
        ed.select([...new Set([...d.base, ...ids])]);
        setLive({ marquee: mb });
        break;
      }
      case 'move': {
        let dx = p[0] - d.start[0];
        let dy = p[1] - d.start[1];
        if (!d.moved && Math.hypot(dx, dy) * viewRef.current.zoom < 3) return;
        d.moved = true;
        if (e.shiftKey) {
          if (Math.abs(dx) > Math.abs(dy)) dy = 0;
          else dx = 0;
        }
        const s = e.altKey ? { dx, dy, lines: { x: [], y: [] } } : snapMove(d.bounds, dx, dy, d.targets);
        ed.change((doc0, st) => updatePage(doc0, st.pageIndex, (pg) => mapObjects(pg, new Set(d.orig.keys()), (o) => moveObject(d.orig.get(o.id)!, s.dx, s.dy))));
        setLive({ snap: s.lines });
        break;
      }
      case 'scale': {
        const b = d.bounds;
        const h = d.handle;
        const ax = h.includes('w') ? b.maxX : h.includes('e') ? b.minX : (b.minX + b.maxX) / 2;
        const ay = h.includes('n') ? b.maxY : h.includes('s') ? b.minY : (b.minY + b.maxY) / 2;
        const w0 = Math.max(1e-6, b.maxX - b.minX);
        const h0 = Math.max(1e-6, b.maxY - b.minY);
        const q = e.altKey ? p : snapPoint(p);
        let sx = h.includes('e') ? (q[0] - b.minX) / w0 : h.includes('w') ? (b.maxX - q[0]) / w0 : 1;
        let sy = h.includes('s') ? (q[1] - b.minY) / h0 : h.includes('n') ? (b.maxY - q[1]) / h0 : 1;
        const minS = 0.01;
        sx = Math.max(minS, sx);
        sy = Math.max(minS, sy);
        const corner = h.length === 2;
        if (d.uniform || (corner && e.shiftKey)) {
          const s = h === 'n' || h === 's' ? sy : h === 'e' || h === 'w' ? sx : Math.max(sx, sy);
          sx = s;
          sy = s;
        }
        ed.change((doc0, st) => updatePage(doc0, st.pageIndex, (pg) => mapObjects(pg, new Set(d.orig.keys()), (o) => scaleObject(d.orig.get(o.id)!, [ax, ay], sx, sy))));
        break;
      }
      case 'rotate': {
        let deg = ((Math.atan2(p[1] - d.pivot[1], p[0] - d.pivot[0]) - d.startAngle) * 180) / Math.PI;
        if (e.shiftKey) deg = Math.round(deg / 15) * 15;
        ed.change((doc0, st) => updatePage(doc0, st.pageIndex, (pg) => mapObjects(pg, new Set(d.orig.keys()), (o) => rotateObject(d.orig.get(o.id)!, d.pivot, deg))));
        setLive({ rotation: Math.round(deg * 10) / 10 });
        break;
      }
      case 'guide': {
        const r = wrapRef.current!.getBoundingClientRect();
        const remove = d.axis === 'x' ? e.clientX - r.left < offset : e.clientY - r.top < offset;
        const pos = d.axis === 'x' ? p[0] : p[1];
        setLive({ guide: { axis: d.axis, pos: Math.round(pos * 10) / 10, remove } });
        break;
      }
    }
  };

  const finishDraw = (d: Extract<Drag, { kind: 'draw' }>) => {
    if (d.points.length === 0) return;
    const xs = d.points.map((q) => q[0]!);
    const ys = d.points.map((q) => q[1]!);
    const b: Bounds = { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
    const prev = lastInk.current;
    const nowT = nowMs();
    const st = stateRef.current;
    const pg = st.doc.pages[st.pageIndex]!;
    const prevObj = prev ? pg.layers.find((l) => l.id === st.layerId)?.objects.find((o) => o.id === prev.id) : undefined;
    const near =
      prev &&
      prevObj?.type === 'ink' &&
      nowT - prev.time < 1800 &&
      b.minX < prev.bounds.maxX + 12 &&
      b.maxX > prev.bounds.minX - 12 &&
      b.minY < prev.bounds.maxY + 8 &&
      b.maxY > prev.bounds.minY - 8 &&
      Math.abs(prevObj.transform.rotation) < 1e-9 &&
      prevObj.transform.scaleX === 1 &&
      prevObj.transform.scaleY === 1;
    if (near && prevObj?.type === 'ink') {
      const ox = prevObj.transform.x;
      const oy = prevObj.transform.y;
      const stroke = { points: d.points.map((q) => [q[0]! - ox, q[1]! - oy, ...q.slice(2)].map((v, i) => (i < 2 ? Math.round(v * 1000) / 1000 : v)) as InkPoint) };
      ed.change((doc0, s) => updatePage(doc0, s.pageIndex, (p) => mapObjects(p, new Set([prevObj.id]), (o) => (o.type === 'ink' ? { ...o, strokes: [...o.strokes, stroke] } : o))));
      lastInk.current = { id: prevObj.id, time: nowT, bounds: { minX: Math.min(b.minX, prev.bounds.minX), minY: Math.min(b.minY, prev.bounds.minY), maxX: Math.max(b.maxX, prev.bounds.maxX), maxY: Math.max(b.maxY, prev.bounds.maxY) } };
      return;
    }
    const ox = Math.round(b.minX * 1000) / 1000;
    const oy = Math.round(b.minY * 1000) / 1000;
    const obj: InkObject = {
      id: newId('ink'),
      type: 'ink',
      transform: identityTransform(ox, oy),
      strokes: [{ points: d.points.map((q) => [q[0]! - ox, q[1]! - oy, ...q.slice(2)].map((v, i) => (i < 2 ? Math.round(v * 1000) / 1000 : v)) as InkPoint) }],
      source: { kind: 'freehand', exact: true },
      ...(props.activePenId ? { penId: props.activePenId } : {}),
    };
    ed.change((doc0, s) => updatePage(doc0, s.pageIndex, (p) => addObjects(p, s.layerId, [obj])));
    lastInk.current = { id: obj.id, time: nowT, bounds: b };
  };

  const onPointerUp = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId);
    if (pinch.current) {
      if (pointers.current.size < 2) pinch.current = null;
      return;
    }
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    const p = toPage(e.clientX, e.clientY);
    switch (d.kind) {
      case 'draw':
        if (e.type === 'pointercancel') break;
        finishDraw(d);
        break;
      case 'shape': {
        const s = live.shape;
        if (!s) break;
        const [a, b] = [s.a, s.b];
        const w = Math.abs(b[0] - a[0]);
        const h = Math.abs(b[1] - a[1]);
        if (Math.hypot(w, h) * viewRef.current.zoom < 4) break;
        const penProp = props.activePenId ? { penId: props.activePenId } : {};
        let obj: DocObject;
        if (d.tool === 'line') obj = { id: newId('line'), type: 'line', transform: identityTransform(a[0], a[1]), x2: b[0] - a[0], y2: b[1] - a[1], ...penProp };
        else if (d.tool === 'rect')
          obj = { id: newId('rect'), type: 'rect', transform: identityTransform(Math.min(a[0], b[0]), Math.min(a[1], b[1])), width: w, height: h, ...penProp };
        else obj = { id: newId('ell'), type: 'ellipse', transform: identityTransform((a[0] + b[0]) / 2, (a[1] + b[1]) / 2), rx: w / 2, ry: h / 2, ...penProp };
        ed.change((doc0, st) => updatePage(doc0, st.pageIndex, (pg) => addObjects(pg, st.layerId, [obj])), { selection: [obj.id] });
        break;
      }
      case 'move':
      case 'scale':
      case 'rotate':
        if (e.type === 'pointercancel') ed.cancel();
        else ed.end();
        break;
      case 'guide': {
        const g = live.guide;
        if (!g) break;
        ed.change((doc0, st) =>
          updatePage(doc0, st.pageIndex, (pg) => {
            const guides = { x: [...(pg.guides?.x ?? [])], y: [...(pg.guides?.y ?? [])] };
            const list = guides[g.axis];
            if (d.index !== null) list.splice(d.index, 1);
            if (!g.remove) list.push(g.pos);
            return { ...pg, guides };
          }),
        );
        break;
      }
      case 'marquee':
      case 'pan':
        break;
    }
    void p;
    setLive({});
  };

  const onDoubleClick = (e: React.MouseEvent) => {
    if (tool !== 'select' || plot) return;
    const hit = hitTest(page, toPage(e.clientX, e.clientY), viewRef.current.zoom, resolver);
    if (hit?.type === 'text') props.onEditText(hit.id);
  };

  const onContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    if (plot) return;
    const hit = hitTest(page, toPage(e.clientX, e.clientY), viewRef.current.zoom, resolver);
    if (hit && !selection.includes(hit.id)) ed.select([hit.id]);
    props.onContextMenu(e.clientX, e.clientY);
  };

  const startRulerGuide = (axis: 'x' | 'y', e: React.PointerEvent) => {
    if (plot) return;
    capturePointer(wrapRef.current!, e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
    drag.current = { kind: 'guide', axis, index: null };
    e.stopPropagation();
  };

  /* ---------- Render ---------- */

  const z = view.zoom;
  const visibleLayers = page.layers.filter((l) => l.visible);
  const selObjs = useMemo(() => selectedObjects(page, selection), [page, selection]);
  const cursor = tool === 'pan' ? 'grab' : tool === 'select' ? 'default' : tool === 'text' ? 'text' : 'crosshair';

  const plotPenMap = useMemo(() => new Map((plot?.pens ?? []).map((p) => [p.id, p])), [plot]);
  const travelD = useMemo(() => {
    if (!plot) return '';
    const segs: Vec2[][] = [];
    let prev: Vec2 | null = null;
    for (const p of plot.paths) {
      const a = p.points[0];
      if (prev && a) segs.push([prev, a]);
      prev = p.points[p.points.length - 1] ?? prev;
    }
    return polylinesToD(segs);
  }, [plot]);

  return (
    <div
      ref={wrapRef}
      className="canvas-wrap"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={onDoubleClick}
      onContextMenu={onContextMenu}
      style={{ cursor }}
      data-testid="canvas"
    >
      <svg ref={svgRef} className="stage" role="img" aria-label={t('editor.page', { n: pageIndex + 1 })}>
        <g transform={`translate(${view.x} ${view.y}) scale(${z})`}>
          <rect width={page.width} height={page.height} fill="black" opacity={0.08} transform={`translate(${0.6 / z * 2} ${1.2 / z * 2})`} />
          <PageBackdrop page={page} showMargins={!plot} showGrid={showGrid && !plot} gridSize={gridSize} />
          {plot ? (
            <g>
              <path d={travelD} fill="none" stroke="#e0565b" strokeWidth={0.6 / z} strokeDasharray={`${3 / z} ${2 / z}`} opacity={0.8} />
              {plot.paths.map((p, i) => {
                const pen = plotPenMap.get(p.penId);
                return <path key={i} d={polylinesToD([p.points])} fill="none" stroke={pen?.color ?? '#111'} strokeWidth={pen?.width ?? 0.4} strokeLinecap="round" strokeLinejoin="round" />;
              })}
            </g>
          ) : (
            visibleLayers.map((l) => (
              <g key={l.id} opacity={l.locked ? 0.85 : 1}>
                {l.objects.map((o) => (
                  <ObjectView key={o.id} obj={o} pens={pens} inheritedPen={(l.penId && pens.get(l.penId)) || fallbackPen} resolver={resolver} />
                ))}
              </g>
            ))
          )}
          {/* Guides (visual only) */}
          {!plot && page.guides && (
            <g stroke="#2fb3c9" strokeWidth={1 / z} pointerEvents="none">
              {page.guides.x.map((x, i) => (
                <line key={`x${i}`} x1={x} x2={x} y1={-10000} y2={10000} />
              ))}
              {page.guides.y.map((y, i) => (
                <line key={`y${i}`} y1={y} y2={y} x1={-10000} x2={10000} />
              ))}
            </g>
          )}
          {live.guide && !live.guide.remove && (
            <g stroke="#2fb3c9" strokeWidth={1 / z} strokeDasharray={`${4 / z} ${3 / z}`} pointerEvents="none">
              {live.guide.axis === 'x' ? <line x1={live.guide.pos} x2={live.guide.pos} y1={-10000} y2={10000} /> : <line y1={live.guide.pos} y2={live.guide.pos} x1={-10000} x2={10000} />}
            </g>
          )}
          {live.snap && (
            <g stroke="#e0468a" strokeWidth={1 / z} pointerEvents="none">
              {live.snap.x.map((x, i) => (
                <line key={`sx${i}`} x1={x} x2={x} y1={-10000} y2={10000} />
              ))}
              {live.snap.y.map((y, i) => (
                <line key={`sy${i}`} y1={y} y2={y} x1={-10000} x2={10000} />
              ))}
            </g>
          )}
          {/* Selection */}
          {!plot && selObjs.length > 0 && !isEmptyBounds(selBounds) && (
            <g pointerEvents="none">
              {selObjs.length > 1 &&
                selObjs.map((o) => {
                  const b = objectBounds(o, resolver);
                  return isEmptyBounds(b) ? null : <rect key={o.id} x={b.minX} y={b.minY} width={b.maxX - b.minX} height={b.maxY - b.minY} fill="none" stroke="var(--selection)" strokeWidth={0.75 / z} opacity={0.6} />;
                })}
              {selObjs.length === 1 && <ObjectOutline obj={selObjs[0]!} resolver={resolver} zoom={z} />}
              <rect
                x={selBounds.minX}
                y={selBounds.minY}
                width={selBounds.maxX - selBounds.minX}
                height={selBounds.maxY - selBounds.minY}
                fill="none"
                stroke="var(--selection)"
                strokeWidth={1 / z}
                strokeDasharray={`${4 / z} ${3 / z}`}
              />
              {editable.size > 0 && <Handles b={selBounds} z={z} />}
              {live.rotation !== undefined && (
                <text x={(selBounds.minX + selBounds.maxX) / 2} y={selBounds.minY - 34 / z} fontSize={11 / z} textAnchor="middle" fill="var(--selection)">
                  {live.rotation}°
                </text>
              )}
            </g>
          )}
          {live.marquee && (
            <rect
              x={live.marquee.minX}
              y={live.marquee.minY}
              width={live.marquee.maxX - live.marquee.minX}
              height={live.marquee.maxY - live.marquee.minY}
              fill="var(--selection)"
              fillOpacity={0.08}
              stroke="var(--selection)"
              strokeWidth={1 / z}
              pointerEvents="none"
            />
          )}
          {live.draw && live.draw.length > 0 && (
            <path
              d={polylinesToD([live.draw])}
              fill="none"
              stroke={(props.activePenId && pens.get(props.activePenId)?.color) || fallbackPen.color}
              strokeWidth={((props.activePenId && pens.get(props.activePenId)?.width) || fallbackPen.width) as number}
              strokeLinecap="round"
              strokeLinejoin="round"
              pointerEvents="none"
            />
          )}
          {live.shape && <ShapePreview s={live.shape} z={z} />}
        </g>
      </svg>
      {showRulers && (
        <>
          <Ruler axis="x" view={view} length={size.w} onPointerDown={(e) => startRulerGuide('y', e)} />
          <Ruler axis="y" view={view} length={size.h} onPointerDown={(e) => startRulerGuide('x', e)} />
          <div className="ruler-corner" />
        </>
      )}
      <div className="canvas-hud" onPointerDown={(e) => e.stopPropagation()}>
        <button className="icon-btn small" title={t('editor.zoomOut')} aria-label={t('editor.zoomOut')} onClick={() => zoomAt(1 / 1.25)}>
          <Minus size={15} />
        </button>
        <span className="zoom-label">{Math.round((z / (96 / 25.4)) * 100)}%</span>
        <button className="icon-btn small" title={t('editor.zoomIn')} aria-label={t('editor.zoomIn')} onClick={() => zoomAt(1.25)}>
          <Plus size={15} />
        </button>
        <button className="icon-btn small" title={t('editor.zoomFit')} aria-label={t('editor.zoomFit')} onClick={fit}>
          <Maximize size={14} />
        </button>
      </div>
    </div>
  );
}

export const randomSeed = () => Math.floor(Math.random() * 1e9);
const nowMs = () => Date.now();

function isTyping(e: KeyboardEvent): boolean {
  if (isComposing(e)) return true;
  const el = e.target as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
}

function ObjectOutline({ obj, resolver, zoom }: { obj: DocObject; resolver: ResourceResolver; zoom: number }) {
  const g = objectGeometry(obj, resolver);
  if (isEmptyBounds(g.bounds) || Math.abs(obj.transform.rotation) < 1e-9) return null;
  const b = g.bounds;
  const s = Math.max(1e-6, Math.abs(obj.transform.scaleX));
  return (
    <g transform={matrixAttr([...transformMatrixOf(obj)] as unknown as [number, number, number, number, number, number])}>
      <rect x={b.minX} y={b.minY} width={b.maxX - b.minX} height={b.maxY - b.minY} fill="none" stroke="var(--selection)" strokeWidth={0.8 / zoom / s} />
    </g>
  );
}

function transformMatrixOf(o: DocObject) {
  const { x, y, rotation, scaleX, scaleY } = o.transform;
  const r = (rotation * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return [c * scaleX, s * scaleX, -s * scaleY, c * scaleY, x, y] as const;
}

function Handles({ b, z }: { b: Bounds; z: number }) {
  const r = 4 / z;
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  const pts = [
    [b.minX, b.minY],
    [cx, b.minY],
    [b.maxX, b.minY],
    [b.maxX, cy],
    [b.maxX, b.maxY],
    [cx, b.maxY],
    [b.minX, b.maxY],
    [b.minX, cy],
  ];
  return (
    <g>
      <line x1={cx} x2={cx} y1={b.minY} y2={b.minY - 24 / z} stroke="var(--selection)" strokeWidth={1 / z} />
      <circle cx={cx} cy={b.minY - 24 / z} r={r * 1.2} fill="var(--bg-elev)" stroke="var(--selection)" strokeWidth={1.2 / z} />
      {pts.map(([x, y], i) => (
        <rect key={i} x={x! - r} y={y! - r} width={r * 2} height={r * 2} fill="var(--bg-elev)" stroke="var(--selection)" strokeWidth={1.2 / z} rx={1 / z} />
      ))}
    </g>
  );
}

function ShapePreview({ s, z }: { s: NonNullable<Live['shape']>; z: number }) {
  const { a, b } = s;
  const common = { fill: 'none', stroke: 'var(--selection)', strokeWidth: 1 / z, pointerEvents: 'none' as const };
  const w = Math.abs(b[0] - a[0]);
  const h = Math.abs(b[1] - a[1]);
  const label = s.tool === 'line' ? `${Math.hypot(b[0] - a[0], b[1] - a[1]).toFixed(1)} mm` : `${w.toFixed(1)} × ${h.toFixed(1)} mm`;
  return (
    <g>
      {s.tool === 'line' && <line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} {...common} />}
      {s.tool === 'rect' && <rect x={Math.min(a[0], b[0])} y={Math.min(a[1], b[1])} width={w} height={h} {...common} />}
      {s.tool === 'ellipse' && <ellipse cx={(a[0] + b[0]) / 2} cy={(a[1] + b[1]) / 2} rx={w / 2} ry={h / 2} {...common} />}
      <text x={b[0] + 8 / z} y={b[1] + 16 / z} fontSize={11 / z} fill="var(--selection)">
        {label}
      </text>
    </g>
  );
}

function Ruler({ axis, view, length, onPointerDown }: { axis: 'x' | 'y'; view: View; length: number; onPointerDown: (e: React.PointerEvent) => void }) {
  const step = niceStep(view.zoom);
  const minor = step / (step >= 10 ? 5 : 2);
  const origin = axis === 'x' ? view.x : view.y;
  const start = Math.floor((RULER - origin) / view.zoom / minor) * minor;
  const end = (length - origin) / view.zoom;
  const ticks: React.ReactNode[] = [];
  for (let v = start, n = 0; v <= end && n < 600; v += minor, n++) {
    const px = origin + v * view.zoom;
    const vv = Math.round(v * 1000) / 1000;
    const major = Math.abs(vv / step - Math.round(vv / step)) < 1e-6;
    const len = major ? 10 : 4;
    if (axis === 'x') {
      ticks.push(<line key={n} x1={px} x2={px} y1={RULER - len} y2={RULER} />);
      if (major) ticks.push(<text key={`t${n}`} x={px + 2} y={9} fontSize={9} stroke="none" fill="var(--text-muted)">{Math.round(vv)}</text>);
    } else {
      ticks.push(<line key={n} y1={px} y2={px} x1={RULER - len} x2={RULER} />);
      if (major)
        ticks.push(
          <text key={`t${n}`} x={9} y={px + 2} fontSize={9} stroke="none" fill="var(--text-muted)" transform={`rotate(-90 9 ${px + 2})`} textAnchor="end">
            {Math.round(vv)}
          </text>,
        );
    }
  }
  return (
    <div className={`ruler ${axis === 'x' ? 'h' : 'v'}`} onPointerDown={onPointerDown} style={axis === 'x' ? { left: 0 } : { top: 0 }} aria-hidden="true">
      <svg width="100%" height="100%" style={{ display: 'block' }}>
        <g stroke="var(--text-faint)" strokeWidth={1}>
          {ticks}
        </g>
      </svg>
    </div>
  );
}

export type { InkDocument };
