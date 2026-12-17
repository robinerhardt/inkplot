// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Assisted segmentation: splitting a written word or sentence into its characters.
 *
 * The strokes are projected onto the writing direction. A dynamic programme places one
 * boundary between each pair of characters where little ink crosses, the widths fit the
 * characters (narrow i, wide m, square kanji) and word spaces fall into gaps. Strokes
 * that lie mostly in one character go to it whole; joining strokes of cursive writing
 * are cut at the boundary. Writing in cells uses the cells as boundaries and never cuts.
 * The result is meant to be corrected by hand: boundaries can be moved and strokes
 * given to another character.
 */

import { textGraphemes } from '../text/layout.js';
import { charClass, isCellClass, SMALL_KANA } from '../text/script.js';
import { normalizeCapture } from './profile.js';
import type { HandwritingSample, StyleMetrics } from './types.js';

/** Raw pen points [x, y, t?, pressure?], y down, in any unit. */
export type RawStroke = readonly (readonly number[])[];

export interface Segmentation {
  /** The written characters: the text without whitespace. */
  graphemes: string[];
  /** Neighbours of each character within its word. */
  context: { before?: string; after?: string }[];
  /** Boundaries along the writing direction, one more than characters. The outer ones only frame. */
  bounds: number[];
  /** Writing direction: x (left to right) or y (top to bottom). */
  axis: 'x' | 'y';
  /** Strokes given whole to a character by hand: stroke index → character index. */
  assigned: Record<number, number>;
  /** Written in cells: strokes are never cut but go whole to the character holding most of them. */
  whole: boolean;
}

export interface SegmentPart {
  index: number;
  grapheme: string;
  context: { before?: string; after?: string };
  /** Strokes and stroke pieces in writing order, points as given. */
  strokes: number[][][];
  /** Indices of the strokes they come from. */
  sources: number[];
  start: number;
  end: number;
  /** Whether a stroke was cut at the start or end boundary (a joined letter). */
  cutStart: boolean;
  cutEnd: boolean;
}

/** The characters of a text as written: without whitespace, each with its neighbours in the word. */
export function writtenGraphemes(text: string): { graphemes: string[]; context: Segmentation['context']; spaceBefore: boolean[] } {
  const graphemes: string[] = [];
  const spaceBefore: boolean[] = [];
  let space = false;
  for (const g of textGraphemes(text.normalize('NFC'))) {
    if (/^\s+$/u.test(g)) {
      space = graphemes.length > 0;
      continue;
    }
    graphemes.push(g);
    spaceBefore.push(space);
    space = false;
  }
  const context = graphemes.map((_, i) => ({
    ...(i > 0 && !spaceBefore[i] ? { before: graphemes[i - 1] } : {}),
    ...(i + 1 < graphemes.length && !spaceBefore[i + 1] ? { after: graphemes[i + 1] } : {}),
  }));
  return { graphemes, context, spaceBefore };
}

/** Typical width of a character on a line, in x-heights. */
export function typicalWidth(g: string): number {
  const cls = charClass(g);
  if (isCellClass(cls)) return SMALL_KANA.has(g) ? 1.5 : cls === 'cjk-punct' ? 1.2 : 2;
  if (/^[iljtfrI1.,;:!'’|]$/u.test(g)) return 0.45;
  if (/^[mwMW]$/u.test(g)) return 1.5;
  if (/^\p{Lu}$/u.test(g)) return 1.1;
  return 0.95;
}

function evenBounds(u0: number, u1: number, n: number): number[] {
  return Array.from({ length: n + 1 }, (_, i) => u0 + ((u1 - u0) * i) / n);
}

function extent(strokes: readonly RawStroke[], ax: 0 | 1): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const s of strokes)
    for (const p of s) {
      lo = Math.min(lo, p[ax]!);
      hi = Math.max(hi, p[ax]!);
    }
  return [lo, hi];
}

/**
 * Propose where each character of `text` begins and ends in the strokes written for it
 * on a line. `xHeight` is in the strokes' unit; `widthOf` gives expected widths in
 * x-heights (default: typical widths).
 */
export function autoSegment(strokes: readonly RawStroke[], text: string, opts: { xHeight: number; axis?: 'x' | 'y'; widthOf?: (g: string) => number }): Segmentation {
  const { graphemes, context, spaceBefore } = writtenGraphemes(text);
  const n = graphemes.length;
  if (n === 0) throw new Error('No characters to split into');
  const axis = opts.axis ?? 'x';
  const ax = axis === 'x' ? 0 : 1;
  const [u0, u1] = extent(strokes, ax);
  if (!Number.isFinite(u0)) throw new Error('Nothing was written');
  const base = { graphemes, context, axis, assigned: {}, whole: false };
  const L = u1 - u0;
  const xh = opts.xHeight > 0 ? opts.xHeight : L / n;
  const step = Math.max(xh / 8, L / 600);
  const m = Math.floor(L / step) + 1;
  if (n === 1 || L <= 0 || m - 2 < n - 1) return { ...base, bounds: evenBounds(u0, u1, n) };
  const pos = (b: number) => u0 + b * step;

  // Ink profile: how many strokes cross each candidate line, plus ink running along it.
  const ink = new Float64Array(m);
  for (const s of strokes) {
    if (s.length === 1) {
      const b = Math.round((s[0]![ax]! - u0) / step);
      if (b >= 0 && b < m) ink[b]! += 1;
    }
    for (let k = 1; k < s.length; k++) {
      const a = s[k - 1]![ax]!;
      const c = s[k]![ax]!;
      const lo = Math.min(a, c);
      const hi = Math.max(a, c);
      for (let b = Math.max(0, Math.ceil((lo - u0) / step)); b < m && pos(b) <= hi; b++) if (pos(b) > lo) ink[b]! += 1;
      const len = Math.hypot(s[k]![0]! - s[k - 1]![0]!, s[k]![1]! - s[k - 1]![1]!);
      const bm = Math.round(((a + c) / 2 - u0) / step);
      if (bm >= 0 && bm < m) ink[bm]! += ((2 * len) / xh) * Math.min(1, step / Math.max(hi - lo, 1e-9));
    }
  }
  // Gaps: runs without ink, their width and each line's distance from the run's centre.
  const gapWidth = new Float64Array(m);
  const gapOff = new Float64Array(m);
  for (let b = 0; b < m; ) {
    if (ink[b]! > 0) {
      b++;
      continue;
    }
    let e = b;
    while (e + 1 < m && ink[e + 1] === 0) e++;
    for (let q = b; q <= e; q++) {
      gapWidth[q] = (e - b + 1) * step;
      gapOff[q] = Math.abs(q - (b + e) / 2) * step;
    }
    b = e + 1;
  }

  // Expected extent of each character, word spaces shared by their neighbours.
  const widthOf = opts.widthOf ?? typicalWidth;
  const raw = graphemes.map((g, i) => (widthOf(g) > 0 ? widthOf(g) : typicalWidth(g)) + (spaceBefore[i] ? 0.5 : 0) + (spaceBefore[i + 1] ? 0.5 : 0));
  const f = L / raw.reduce((a, b) => a + b, 0);
  const expect = raw.map((w) => w * f);
  const lenCost = (i: number, w: number) => 2 * ((w - expect[i]!) / expect[i]!) ** 2;
  const cutCost = (j: number, b: number) =>
    spaceBefore[j] ? 4 * ink[b]! - 1.5 * Math.min(gapWidth[b]!, 2 * xh) / xh + (0.1 * gapOff[b]!) / xh : ink[b]! + (0.05 * gapOff[b]!) / xh;

  // cost[b]: best cost with boundary j at line b; back[j][b]: where boundary j-1 was.
  let prev = new Float64Array(m).fill(Infinity);
  for (let b = 1; b < m - 1; b++) prev[b] = lenCost(0, pos(b) - u0) + cutCost(1, b);
  const back: Int32Array[] = [];
  for (let j = 2; j < n; j++) {
    const cur = new Float64Array(m).fill(Infinity);
    const bk = new Int32Array(m).fill(-1);
    for (let b = j; b < m - 1; b++) {
      let best = Infinity;
      let arg = -1;
      for (let a = j - 1; a < b; a++) {
        if (prev[a] === Infinity) continue;
        const v = prev[a]! + lenCost(j - 1, (b - a) * step);
        if (v < best) {
          best = v;
          arg = a;
        }
      }
      if (arg >= 0) {
        cur[b] = best + cutCost(j, b);
        bk[b] = arg;
      }
    }
    back[j] = bk;
    prev = cur;
  }
  let best = Infinity;
  let last = -1;
  for (let a = n - 1; a < m - 1; a++) {
    if (prev[a] === Infinity) continue;
    const v = prev[a]! + lenCost(n - 1, u1 - pos(a));
    if (v < best) {
      best = v;
      last = a;
    }
  }
  if (last < 0) return { ...base, bounds: evenBounds(u0, u1, n) };
  const cuts = new Array<number>(n - 1);
  cuts[n - 2] = last;
  for (let j = n - 1; j >= 2; j--) cuts[j - 2] = back[j]![cuts[j - 1]!]!;
  return { ...base, bounds: [u0, ...cuts.map(pos), u1] };
}

/** Segmentation of text written one character per cell; `cells` are [start, end] along the writing direction. */
export function cellSegmentation(text: string, cells: readonly (readonly [number, number])[], axis: 'x' | 'y' = 'x'): Segmentation {
  const { graphemes, context } = writtenGraphemes(text);
  if (cells.length !== graphemes.length) throw new Error('One cell per character is needed');
  return { graphemes, context, axis, assigned: {}, whole: true, bounds: [...cells.map((c) => c[0]), cells[cells.length - 1]?.[1] ?? 0] };
}

/** Cut the strokes along a segmentation into the pieces each character was written with. */
export function applySegmentation(strokes: readonly RawStroke[], seg: Segmentation): SegmentPart[] {
  const n = seg.graphemes.length;
  const ax = seg.axis === 'x' ? 0 : 1;
  const parts: SegmentPart[] = seg.graphemes.map((grapheme, index) => ({
    index,
    grapheme,
    context: seg.context[index] ?? {},
    strokes: [],
    sources: [],
    start: seg.bounds[index]!,
    end: seg.bounds[index + 1]!,
    cutStart: false,
    cutEnd: false,
  }));
  const segOf = (u: number) => {
    let i = 0;
    while (i < n - 1 && u >= seg.bounds[i + 1]!) i++;
    return i;
  };
  const add = (i: number, pts: number[][], k: number) => {
    parts[i]!.strokes.push(pts);
    if (!parts[i]!.sources.includes(k)) parts[i]!.sources.push(k);
  };
  const lerp = (p: readonly number[], q: readonly number[], t: number) => p.map((v, d) => v + ((q[d] ?? v) - v) * t);

  strokes.forEach((s, k) => {
    if (!s.length) return;
    const pts = s.map((p) => [...p]);
    const forced = seg.assigned[k];
    if (forced !== undefined && forced >= 0 && forced < n) return add(forced, pts, k);
    // How much of the stroke lies in each character.
    const share = new Float64Array(n);
    let total = 0;
    for (let q = 1; q < s.length; q++) {
      const len = Math.hypot(s[q]![0]! - s[q - 1]![0]!, s[q]![1]! - s[q - 1]![1]!);
      share[segOf((s[q]![ax]! + s[q - 1]![ax]!) / 2)]! += len;
      total += len;
    }
    let top = segOf(s[0]![ax]!);
    for (let i = 0; i < n; i++) if (share[i]! > share[top]!) top = i;
    if (seg.whole || total === 0 || share[top]! >= 0.8 * total) return add(top, pts, k);
    // A joining stroke: cut it where it crosses a boundary.
    let cur = segOf(s[0]![ax]!);
    let piece: number[][] = [pts[0]!];
    for (let q = 1; q < s.length; q++) {
      const p = pts[q - 1]!;
      const r = pts[q]!;
      const target = segOf(r[ax]!);
      const dir = target > cur ? 1 : -1;
      while (cur !== target) {
        const ub = seg.bounds[dir > 0 ? cur + 1 : cur]!;
        const t = Math.min(1, Math.max(0, (ub - p[ax]!) / (r[ax]! - p[ax]! || 1)));
        const x = lerp(p, r, t);
        piece.push(x);
        add(cur, piece, k);
        if (dir > 0) {
          parts[cur]!.cutEnd = true;
          parts[cur + 1]!.cutStart = true;
        } else {
          parts[cur]!.cutStart = true;
          parts[cur - 1]!.cutEnd = true;
        }
        piece = [x];
        cur += dir;
      }
      piece.push(r);
    }
    add(cur, piece, k);
  });
  return parts;
}

/** Median of a list, or null. */
function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const h = s.length >> 1;
  return s.length % 2 ? s[h]! : (s[h - 1]! + s[h]!) / 2;
}

/**
 * Samples from segmented writing, one per character that received strokes. On a
 * horizontal line Latin letters use the line guides, starting and ending at a cut where
 * a joining stroke was cut; kanji and kana get square cells of the line's character
 * pitch, centred on their part of the line and on the line's middle. Text written in
 * cells or top to bottom uses square cells throughout.
 */
export function samplesFromSegments(
  parts: readonly SegmentPart[],
  seg: Segmentation,
  frame: { baselineY: number; xHeightPx: number } | { cells: readonly { left: number; top: number; size: number }[] },
  metrics: StyleMetrics,
  source: HandwritingSample['source'],
): { samples: HandwritingSample[]; empty: string[] } {
  const samples: HandwritingSample[] = [];
  const empty: string[] = [];
  const ax = seg.axis === 'x' ? 0 : 1;
  const cross = ax === 0 ? 1 : 0;
  const inkCentre = (p: SegmentPart): number | null => {
    let lo = Infinity;
    let hi = -Infinity;
    for (const s of p.strokes)
      for (const q of s) {
        lo = Math.min(lo, q[cross]!);
        hi = Math.max(hi, q[cross]!);
      }
    return Number.isFinite(lo) ? (lo + hi) / 2 : null;
  };
  const isCell = (g: string) => 'cells' in frame || seg.axis === 'y' || isCellClass(charClass(g));
  const cellParts = parts.filter((p) => isCell(p.grapheme) && p.strokes.length);
  const pitch = median(cellParts.map((p) => p.end - p.start).filter((w) => w > 0)) ?? ('xHeightPx' in frame ? frame.xHeightPx * 2.1 : 1);
  const big = cellParts.filter((p) => !SMALL_KANA.has(p.grapheme) && charClass(p.grapheme) !== 'cjk-punct');
  const centreLine =
    median((big.length ? big : cellParts).map(inkCentre).filter((c): c is number => c !== null)) ??
    ('baselineY' in frame ? frame.baselineY - 0.38 * pitch : 0);
  for (const p of parts) {
    if (!p.strokes.length) {
      empty.push(p.grapheme);
      continue;
    }
    let guide: Parameters<typeof normalizeCapture>[1];
    if ('cells' in frame) {
      const c = frame.cells[p.index];
      if (!c) throw new Error('One cell per character is needed');
      guide = { cell: c };
    } else if (isCell(p.grapheme)) {
      // Cells sit on the line's centre, so small kana and punctuation keep their place.
      const mid = (p.start + p.end) / 2;
      guide = seg.axis === 'x' ? { cell: { left: mid - pitch / 2, top: centreLine - pitch / 2, size: pitch } } : { cell: { left: centreLine - pitch / 2, top: mid - pitch / 2, size: pitch } };
    } else {
      guide = { baselineY: frame.baselineY, xHeightPx: frame.xHeightPx, ...(p.cutStart ? { left: p.start } : {}), ...(p.cutEnd ? { right: p.end } : {}) };
    }
    const sample = normalizeCapture(p.strokes, guide, metrics, p.grapheme, source);
    if (p.context.before || p.context.after) sample.context = { ...p.context };
    samples.push(sample);
  }
  return { samples, empty };
}
