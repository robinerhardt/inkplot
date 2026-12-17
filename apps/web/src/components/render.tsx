// SPDX-License-Identifier: AGPL-3.0-only
import { memo } from 'react';
import {
  apply,
  boundsOf,
  emptyBounds,
  isEmptyBounds,
  localGeometry,
  markPathData,
  matrixScale,
  multiply,
  transformMatrix,
  unionBounds,
  type Bounds,
  type DocObject,
  type GeometryWarning,
  type InkDocument,
  type Matrix,
  type Page,
  type Pen,
  type ResourceResolver,
  type Vec2,
} from '@inkplot/core';

/* ---------------- Geometry cache ----------------
 * Objects are immutable (the editor uses structural sharing), so local geometry can be cached by object identity.
 */

interface CachedGeometry {
  resolver: ResourceResolver;
  d: string;
  bounds: Bounds;
  warnings: GeometryWarning[];
  pathCount: number;
  /** Local polylines (for hit testing). */
  polys: Vec2[][];
}

const geoCache = new WeakMap<DocObject, CachedGeometry>();

export function polylinesToD(polys: readonly (readonly Vec2[])[], closed?: readonly boolean[]): string {
  const parts: string[] = [];
  polys.forEach((pts, i) => {
    if (pts.length === 0) return;
    const r = (n: number) => Math.round(n * 1000) / 1000;
    let s = `M${r(pts[0]![0])} ${r(pts[0]![1])}`;
    if (pts.length === 1) s += `l0.001 0`;
    for (let k = 1; k < pts.length; k++) s += `L${r(pts[k]![0])} ${r(pts[k]![1])}`;
    if (closed?.[i]) s += 'Z';
    parts.push(s);
  });
  return parts.join('');
}

export function objectGeometry(obj: DocObject, resolver: ResourceResolver): CachedGeometry {
  const hit = geoCache.get(obj);
  if (hit && hit.resolver === resolver) return hit;
  const g = localGeometry(obj, resolver, 0.05);
  let bounds = boundsOf(g.paths.map((p) => p.points));
  if (obj.type === 'image') bounds = { minX: 0, minY: 0, maxX: obj.width, maxY: obj.height };
  if (obj.type === 'text' && isEmptyBounds(bounds)) bounds = { minX: 0, minY: 0, maxX: Math.max(obj.width, obj.xHeight * 4), maxY: obj.xHeight * 2 };
  const entry: CachedGeometry = {
    resolver,
    d: polylinesToD(
      g.paths.map((p) => p.points),
      g.paths.map((p) => p.closed),
    ),
    bounds,
    warnings: g.warnings,
    pathCount: g.paths.length,
    polys: g.paths.map((p) => p.points),
  };
  geoCache.set(obj, entry);
  return entry;
}

/** Axis-aligned bounds of an object in its parent's coordinates. */
export function objectBounds(obj: DocObject, resolver: ResourceResolver, parent?: Matrix): Bounds {
  const g = objectGeometry(obj, resolver);
  if (isEmptyBounds(g.bounds)) return emptyBounds();
  const m = parent ? multiply(parent, transformMatrix(obj.transform)) : transformMatrix(obj.transform);
  const b = g.bounds;
  const corners: Vec2[] = [
    [b.minX, b.minY],
    [b.maxX, b.minY],
    [b.maxX, b.maxY],
    [b.minX, b.maxY],
  ];
  return boundsOf([corners.map((c) => apply(m, c))]);
}

export function selectionBounds(objs: readonly DocObject[], resolver: ResourceResolver): Bounds {
  let b = emptyBounds();
  for (const o of objs) {
    const ob = objectBounds(o, resolver);
    if (!isEmptyBounds(ob)) b = unionBounds(b, ob);
  }
  return b;
}

export const matrixAttr = (m: Matrix) => `matrix(${m.map((v) => Math.round(v * 1e6) / 1e6).join(' ')})`;

/* ---------------- Object rendering ---------------- */

interface ObjectViewProps {
  obj: DocObject;
  pens: Map<string, Pen>;
  inheritedPen: Pen;
  resolver: ResourceResolver;
  /** Cumulative scale of parent transforms (to keep pen width physical). */
  parentScale?: number;
  dimmed?: boolean;
}

export const ObjectView = memo(function ObjectView({ obj, pens, inheritedPen, resolver, parentScale = 1, dimmed }: ObjectViewProps) {
  if (obj.hidden) return null;
  const pen = (obj.penId && pens.get(obj.penId)) || inheritedPen;
  const m = transformMatrix(obj.transform);
  const scale = parentScale * matrixScale(m);
  const common = { 'data-id': obj.id, transform: matrixAttr(m) } as const;
  if (obj.type === 'group') {
    return (
      <g {...common}>
        {obj.children.map((c) => (
          <ObjectView key={c.id} obj={c} pens={pens} inheritedPen={pen} resolver={resolver} parentScale={scale} dimmed={dimmed} />
        ))}
      </g>
    );
  }
  if (obj.type === 'image') {
    return (
      <g {...common}>
        <image href={obj.href} width={obj.width} height={obj.height} preserveAspectRatio="none" opacity={0.6} />
        <rect width={obj.width} height={obj.height} fill="none" stroke="#8a93a1" strokeWidth={0.3 / scale} strokeDasharray={`${2 / scale} ${1.5 / scale}`} />
      </g>
    );
  }
  const g = objectGeometry(obj, resolver);
  const notPlotted = obj.plot === false;
  return (
    <g {...common}>
      {obj.type === 'text' && g.pathCount === 0 && (
        <rect width={g.bounds.maxX} height={g.bounds.maxY} fill="none" stroke="var(--danger)" strokeWidth={0.3 / scale} strokeDasharray={`${1 / scale} ${1 / scale}`} />
      )}
      <path
        d={g.d}
        fill="none"
        stroke={pen.color}
        strokeWidth={pen.width / Math.max(scale, 1e-6)}
        strokeLinecap="round"
        strokeLinejoin="round"
        opacity={dimmed || notPlotted ? 0.35 : 1}
        strokeDasharray={notPlotted ? `${1 / scale} ${1 / scale}` : undefined}
      />
    </g>
  );
});

/* ---------------- Page backdrop (visual only, never plotted) ---------------- */

export function PageBackdrop({ page, showMargins = true, showGrid = false, gridSize = 10 }: { page: Page; showMargins?: boolean; showGrid?: boolean; gridSize?: number }) {
  const { width: w, height: h, margins: mg, background: bg } = page;
  const lines: string[] = [];
  const dots: Vec2[] = [];
  if (bg.kind !== 'none' && bg.spacing >= 1) {
    const s = bg.spacing;
    if (bg.kind === 'grid' || bg.kind === 'lines') for (let y = s; y < h; y += s) lines.push(`M0 ${y}H${w}`);
    if (bg.kind === 'grid') for (let x = s; x < w; x += s) lines.push(`M${x} 0V${h}`);
    if (bg.kind === 'dots') for (let y = s; y < h; y += s) for (let x = s; x < w; x += s) if (dots.length < 20000) dots.push([x, y]);
  }
  const grid: string[] = [];
  if (showGrid && gridSize > 0) {
    for (let x = gridSize; x < w; x += gridSize) grid.push(`M${x} 0V${h}`);
    for (let y = gridSize; y < h; y += gridSize) grid.push(`M0 ${y}H${w}`);
  }
  const marks = page.marks?.length ? page.marks.map(markPathData).join('') : '';
  return (
    <g pointerEvents="none">
      <rect width={w} height={h} fill="var(--paper)" />
      {marks && <path d={marks} stroke="#d98f8f" strokeWidth={0.25} fill="none" opacity={0.85} data-guides="template" />}
      {lines.length > 0 && <path d={lines.join('')} stroke="#9fc3e8" strokeWidth={0.2} fill="none" opacity={0.7} />}
      {dots.length > 0 && <path d={dots.map(([x, y]) => `M${x} ${y}h0.01`).join('')} stroke="#7d8da1" strokeWidth={0.5} strokeLinecap="round" />}
      {grid.length > 0 && <path d={grid.join('')} stroke="#c2cad6" strokeWidth={0.12} fill="none" />}
      {showMargins && (
        <rect
          x={mg.left}
          y={mg.top}
          width={Math.max(0, w - mg.left - mg.right)}
          height={Math.max(0, h - mg.top - mg.bottom)}
          fill="none"
          stroke="#e58fb0"
          strokeWidth={0.2}
          strokeDasharray="1.5 1.5"
        />
      )}
    </g>
  );
}

/** Static, non-interactive render of a page (thumbnails and previews). */
export const PageView = memo(function PageView({ doc, page, resolver, className, style }: { doc: InkDocument; page: Page; resolver: ResourceResolver; className?: string; style?: React.CSSProperties }) {
  const pens = new Map(doc.pens.map((p) => [p.id, p]));
  const fallback = doc.pens[0] ?? { id: 'x', name: '', color: '#1f2937', width: 0.4 };
  return (
    <svg viewBox={`0 0 ${page.width} ${page.height}`} className={className} style={style} aria-hidden="true">
      <PageBackdrop page={page} showMargins={false} />
      {page.layers.map((l) =>
        l.visible ? (
          <g key={l.id}>
            {l.objects.map((o) => (
              <ObjectView key={o.id} obj={o} pens={pens} inheritedPen={(l.penId && pens.get(l.penId)) || fallback} resolver={resolver} />
            ))}
          </g>
        ) : null,
      )}
    </svg>
  );
});
