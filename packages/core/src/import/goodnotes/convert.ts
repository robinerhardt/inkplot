// SPDX-License-Identifier: AGPL-3.0-only
import { boundsOf, round3, type Vec2 } from '../../geometry/index.js';
import { createLayer, defaultNames, identityTransform, type DefaultNames } from '../../document/factory.js';
import type { InkObject, Page, Pen } from '../../document/types.js';
import { newId } from '../../random.js';
import type { GnDocument, GnPage, GnStroke } from './index.js';

export interface GoodnotesImportOptions {
  /** Page indices to import (default: all). */
  pages?: number[];
  includeShapes?: boolean;
  /** Max gap (mm) between consecutive strokes of the same word cluster. */
  clusterGap?: number;
  /** Existing pens; matching colours are reused. */
  pens?: Pen[];
  /** Names of the new layers and pens (default English). */
  names?: Partial<DefaultNames>;
}

export interface GoodnotesImportResult {
  pages: Page[];
  pens: Pen[];
  strokeCount: number;
  objectCount: number;
  /** Translucent (highlighter) strokes that were not imported. */
  skippedHighlighter: number;
}

/**
 * Group strokes into editable word-sized ink objects: consecutive strokes (writing order) of the same colour
 * that lie close together form one object. Stroke order and direction are preserved exactly.
 */
export function clusterStrokes(strokes: readonly GnStroke[], gap = 2.5): GnStroke[][] {
  const clusters: GnStroke[][] = [];
  let cur: GnStroke[] = [];
  let bb = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  for (const s of strokes) {
    const b = boundsOf(s.polylines);
    const near =
      cur.length > 0 &&
      cur[0]!.color === s.color &&
      cur[0]!.kind === s.kind &&
      b.minX <= bb.maxX + gap &&
      b.maxX >= bb.minX - gap &&
      b.minY <= bb.maxY + gap &&
      b.maxY >= bb.minY - gap;
    if (near && s.kind === 'ink') {
      cur.push(s);
      bb = { minX: Math.min(bb.minX, b.minX), minY: Math.min(bb.minY, b.minY), maxX: Math.max(bb.maxX, b.maxX), maxY: Math.max(bb.maxY, b.maxY) };
    } else {
      if (cur.length) clusters.push(cur);
      cur = [s];
      bb = { ...b };
    }
  }
  if (cur.length) clusters.push(cur);
  return clusters;
}

function penFor(color: string, width: number, pens: Pen[], names: DefaultNames): Pen {
  const hit = pens.find((p) => p.color.toLowerCase() === color.toLowerCase());
  if (hit) return hit;
  const pen: Pen = { id: newId('pen'), name: names.colourPen(color), color, width: Math.max(0.1, Math.min(2, round3(width || 0.4))) };
  pens.push(pen);
  return pen;
}

export function goodnotesPageToPage(gp: GnPage, pens: Pen[], opts: GoodnotesImportOptions = {}): { page: Page; strokeCount: number; skippedHighlighter: number } {
  const names = defaultNames(opts.names);
  const layer = createLayer(names.handwritingLayer);
  const shapesLayer = createLayer(names.shapesLayer);
  let strokeCount = 0;
  // Translucent highlighter strokes are not plottable as pen lines; they are skipped and reported.
  const strokes = gp.strokes.filter((s) => s.alpha >= 0.95 || s.kind === 'shape');
  const skippedHighlighter = gp.strokes.length - strokes.length;
  for (const cluster of clusterStrokes(strokes, opts.clusterGap ?? 2.5)) {
    const first = cluster[0]!;
    if (first.kind === 'shape' && opts.includeShapes === false) continue;
    const bb = boundsOf(cluster.flatMap((s) => s.polylines));
    const ox = round3(bb.minX);
    const oy = round3(bb.minY);
    const pen = penFor(first.color, first.width, pens, names);
    const obj: InkObject = {
      id: newId('obj'),
      type: 'ink',
      name: first.kind === 'shape' ? `Shape (${first.shape})` : undefined,
      transform: identityTransform(ox, oy),
      penId: pen.id,
      strokes: cluster.flatMap((s) =>
        s.polylines.map((pl, i) => ({ ...(i === 0 && s.pressure ? { sourcePressure: s.pressure } : {}), points: pl.map((p: Vec2) => [round3(p[0] - ox), round3(p[1] - oy)] as [number, number]), color: s.color })),
      ),
      source: { kind: 'goodnotes', exact: true, ref: cluster.map((s) => s.id).join(',').slice(0, 2000) },
    };
    if (!obj.name) delete obj.name;
    strokeCount += cluster.length;
    (first.kind === 'shape' ? shapesLayer : layer).objects.push(obj);
  }
  const page: Page = {
    id: newId('page'),
    name: `Goodnotes page ${gp.index + 1}`,
    width: round3(gp.width),
    height: round3(gp.height),
    margins: { top: 0, right: 0, bottom: 0, left: 0 },
    background: { kind: 'none', spacing: 5 },
    layers: shapesLayer.objects.length ? [layer, shapesLayer] : [layer],
  };
  return { page, strokeCount, skippedHighlighter };
}

export function goodnotesToPages(doc: GnDocument, opts: GoodnotesImportOptions = {}): GoodnotesImportResult {
  const pens = [...(opts.pens ?? [])];
  const selected = opts.pages ? doc.pages.filter((p) => opts.pages!.includes(p.index)) : doc.pages;
  let strokeCount = 0;
  let objectCount = 0;
  let skippedHighlighter = 0;
  const pages = selected.map((gp) => {
    const r = goodnotesPageToPage(gp, pens, opts);
    strokeCount += r.strokeCount;
    skippedHighlighter += r.skippedHighlighter;
    objectCount += r.page.layers.reduce((n, l) => n + l.objects.length, 0);
    return r.page;
  });
  return { pages, pens, strokeCount, objectCount, skippedHighlighter };
}
