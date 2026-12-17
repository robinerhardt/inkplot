// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Text layout for single-line fonts and personal handwriting.
 *
 * Pipeline: graphemes → units (longest captured match) → variant choice (context-aware,
 * seeded) → per-glyph variation (clamped) → segments between break opportunities
 * (spaces, or kinsoku-aware breaks between cell characters) → lines → placement.
 * Pure and deterministic for identical inputs.
 */
import { apply, compose, rotateDeg, scale, skewXDeg, translate, type Bounds, type Matrix, type Vec2 } from '../geometry/index.js';
import { createRng, type Rng } from '../random.js';
import type { VariationPreset } from '../document/types.js';
import { getSingleLineGlyph, type SingleLineFont } from '../fonts/single-line.js';
import type { HandwritingSample, HandwritingStyle, SamplePosition } from '../handwriting/types.js';
import { segmentGraphemes } from './graphemes.js';
import { canBreakBetween, charClass, equivalents, HANGING, isCellClass, widthVariant } from './script.js';
import { decompose, MARKS, placeMark, strokeBounds } from './compose.js';
import { cellDamping, VariationModel, VARIATION_LIMITS, type WordVariation } from './variation.js';

/** Captured timing and pressure, aligned with a stroke's points. */
export interface StrokeData {
  /** Milliseconds. On a variant: relative to the sample's first point; in a layout: one timeline for the whole text. */
  t?: number[];
  /** Captured pen pressure 0..1 (shown in previews; not sent to the printer). */
  p?: number[];
}

/** A glyph variant in provider units: baseline y = 0, y down, origin at left of advance box. */
export interface GlyphVariant {
  id: string;
  unit: string;
  strokes: Vec2[][];
  advance: number;
  entry?: Vec2;
  exit?: Vec2;
  /** The first stroke is a lead-in that can join the previous glyph. */
  joinIn?: boolean;
  /** The last stroke is a lead-out that can join the next glyph. */
  joinOut?: boolean;
  /** Neighbours the sample was written with, preferred when the text has the same ones. */
  context?: { before?: string; after?: string };
  position: SamplePosition;
  weight: number;
  exact: boolean;
  strokeData?: StrokeData[];
}

export interface ProviderMetrics {
  xHeight: number;
  ascender: number;
  descender: number;
  lineHeight: number;
  wordSpacing: number;
  letterSpacing: number;
  /** Size of the square cell for kanji and kana; defaults to 2.1 × x-height. */
  cellSize?: number;
}

export interface GlyphProvider {
  readonly id: string;
  readonly kind: 'single-line' | 'handwriting';
  readonly metrics: ProviderMetrics;
  /** Longest multi-grapheme unit (ligature/word) available, in graphemes. */
  readonly maxUnitLength: number;
  variants(unit: string): readonly GlyphVariant[];
}

/** How a glyph was obtained: a matching sample, or one of the reported substitutes. */
export type GlyphResolution = 'sample' | 'equivalent' | 'composed' | 'fallback';

export interface LayoutOptions {
  /** Target x-height in mm. */
  xHeight: number;
  /** Wrap width in mm (0 = no wrapping). */
  width: number;
  align?: 'left' | 'center' | 'right';
  /** Multiplier on the provider line height. */
  lineHeight?: number;
  preset?: VariationPreset;
  /** 0..2 multiplier on the preset. */
  intensity?: number;
  seed?: number;
  /** Provider used for graphemes missing from the main provider. */
  fallback?: GlyphProvider;
  /** Join letters inside a word where both samples have lead-in / lead-out strokes (default false). */
  connect?: boolean;
  /** Largest vertical mismatch a join may bridge, in x-heights (default 0.35). */
  connectDistance?: number;
}

export interface PlacedGlyph {
  unit: string;
  variantId: string;
  line: number;
  /** Drawn by the fallback font: not the user's handwriting. */
  fallback: boolean;
  resolution: GlyphResolution;
  /** Index of the glyph's first grapheme in the text (see `textGraphemes`). */
  index: number;
  /** Joined to the previous glyph without lifting the pen. */
  joined: boolean;
  /** Glyph origin (left end of its baseline), mm. */
  x: number;
  y: number;
}

export interface GlyphIssue {
  grapheme: string;
  resolution: Exclude<GlyphResolution, 'sample'> | 'missing';
  count: number;
  /** Grapheme indices in the text (first 50). */
  positions: number[];
  /** Composed with a synthetic mark because no mark was captured. */
  approximate?: boolean;
}

export interface TextLayout {
  /** Strokes in box-local mm (y down, origin top-left of the text box). Order = writing order. */
  strokes: Vec2[][];
  /** Per stroke: index into `glyphs`. */
  strokeGlyph: number[];
  /** Per stroke: captured timing / pressure, or null. */
  strokeData: (StrokeData | null)[];
  glyphs: PlacedGlyph[];
  width: number;
  height: number;
  lineCount: number;
  /** Graphemes that could not be drawn at all (skipped). */
  missing: string[];
  /** Graphemes drawn by the fallback font. */
  fallbackUsed: string[];
  /** Graphemes composed from a captured base glyph and a mark. */
  composed: string[];
  /** Every grapheme not drawn from a matching sample, with counts and positions. */
  issues: GlyphIssue[];
  /** True if a segment was wider than the box and had to overflow. */
  overflow: boolean;
}

/** Graphemes of `text` as the layout indexes them (`PlacedGlyph.index`, `GlyphIssue.positions`). */
export function textGraphemes(text: string): string[] {
  return segmentGraphemes(text.replace(/\r\n?/g, '\n'));
}

const WHITESPACE = /^\s+$/u;
const isBreakSpace = (g: string) => g !== '　' && g !== '\n' && WHITESPACE.test(g);

/**
 * Whether a sample's first / last stroke is a lead-in / lead-out that can join a
 * neighbour: it starts (ends) at the glyph's left (right) side between baseline and
 * x-height and moves rightwards without dropping steeply. Print letters, which start
 * with a downstroke or end on one, don't qualify.
 */
export function detectJoins(strokes: readonly (readonly Vec2[])[], advance: number, xHeight: number): { entry: boolean; exit: boolean } {
  const first = strokes[0];
  const last = strokes[strokes.length - 1];
  if (!first || !last || first.length < 2 || last.length < 2 || !(advance > 0)) return { entry: false, exit: false };
  const reach = 0.3 * xHeight;
  const inBand = (p: readonly number[]) => p[1]! <= 0.25 * xHeight && p[1]! >= -1.2 * xHeight;
  const s = first[0]!;
  const e = last[last.length - 1]!;
  const ds = heading(first, reach, false);
  const de = heading(last, reach, true);
  return {
    entry: inBand(s) && s[0] <= 0.3 * advance && ds[0] > 0.35 && ds[1] < 0.5,
    exit: inBand(e) && e[0] >= 0.7 * advance && de[0] > 0.35 && de[1] < 0.5,
  };
}

/** Unit writing direction over the first (or last) `reach` of a stroke's length. */
function heading(pts: readonly (readonly number[])[], reach: number, fromEnd: boolean): Vec2 {
  const n = pts.length;
  const at = (i: number) => pts[fromEnd ? n - 1 - i : i]!;
  const a = at(0);
  let b = a;
  let len = 0;
  for (let i = 1; i < n; i++) {
    const p = at(i);
    len += Math.hypot(p[0]! - b[0]!, p[1]! - b[1]!);
    b = p;
    if (len >= reach) break;
  }
  const dx = fromEnd ? a[0]! - b[0]! : b[0]! - a[0]!;
  const dy = fromEnd ? a[1]! - b[1]! : b[1]! - a[1]!;
  const d = Math.hypot(dx, dy) || 1;
  return [dx / d, dy / d];
}

interface SelectContext {
  position: SamplePosition;
  before?: string;
  after?: string;
  /** Previous glyph's exit height in x-heights when it can join; undefined otherwise. */
  joinFromY?: number;
  /** Provider x-height, to express candidate entries in x-heights. */
  xh: number;
  deterministic: boolean;
  recent: Map<string, string[]>;
  rng: Rng;
}

/** Choose a variant: positional fit, captured context, join fit, no recent repeats. */
function selectVariant(list: readonly GlyphVariant[], ctx: SelectContext): GlyphVariant {
  let candidates = list.filter((v) => v.weight > 0 && (v.position === ctx.position || v.position === 'any'));
  const positional = candidates.filter((v) => v.position === ctx.position);
  if (positional.length > 0 && ctx.position !== 'any') candidates = positional;
  if (candidates.length === 0) candidates = list.filter((v) => v.weight > 0);
  if (candidates.length === 0) candidates = [...list];
  const score = (v: GlyphVariant) => {
    let s = Math.max(v.weight, 1e-6);
    if (v.context?.before !== undefined && v.context.before === ctx.before) s *= 2.5;
    if (v.context?.after !== undefined && v.context.after === ctx.after) s *= 2.5;
    if (ctx.joinFromY !== undefined) {
      if (v.joinIn && v.entry) {
        const dy = v.entry[1] / ctx.xh - ctx.joinFromY;
        s *= 1 + 1.5 * Math.exp(-((dy / 0.2) ** 2));
      } else s *= 0.7;
    }
    return s;
  };
  if (ctx.deterministic) {
    let best = candidates[0]!;
    let bestScore = score(best);
    for (const v of candidates.slice(1)) {
      const sc = score(v);
      if (sc > bestScore) {
        best = v;
        bestScore = sc;
      }
    }
    return best;
  }
  const unit = candidates[0]!.unit;
  const hist = ctx.recent.get(unit) ?? [];
  const avoid = Math.min(candidates.length - 1, 3);
  const pool = avoid > 0 ? candidates.filter((v) => !hist.slice(-avoid).includes(v.id)) : candidates;
  const usable = pool.length ? pool : candidates;
  const scores = usable.map(score);
  const total = scores.reduce((a, b) => a + b, 0);
  let r = ctx.rng.next() * total;
  let chosen = usable[usable.length - 1]!;
  for (let i = 0; i < usable.length; i++) {
    r -= scores[i]!;
    if (r <= 0) {
      chosen = usable[i]!;
      break;
    }
  }
  hist.push(chosen.id);
  if (hist.length > 8) hist.shift();
  ctx.recent.set(unit, hist);
  return chosen;
}

/** One glyph or cell blank, positioned within its segment. */
interface Atom {
  unit: string;
  index: number;
  /** Last grapheme of the unit (for break rules with the next atom). */
  last: string;
  cell: boolean;
  variant: GlyphVariant | null;
  provider: GlyphProvider;
  resolution: GlyphResolution;
  /** Scale/rotate/skew, provider units → mm (no translation). */
  m: Matrix;
  /** Advance in mm. */
  advance: number;
  /** Ink bounds after `m` (mm, relative to the origin); null for blanks. */
  ext: Bounds | null;
  word: WordVariation;
  /** Letter-gap jitter before this atom, x-heights. */
  spacing: number;
  x: number;
  joinPrev: boolean;
  hang: boolean;
}

interface Segment {
  atoms: Atom[];
  width: number;
  /** Width that may protrude past the line end (hanging punctuation). */
  hang: number;
  /** Gap before this segment when it doesn't start a line. */
  gap: number;
  hard: boolean;
}

/** Lay out text using a glyph provider. */
export function layoutText(text: string, provider: GlyphProvider, opts: LayoutOptions): TextLayout {
  const presetName: VariationPreset = opts.preset ?? 'natural';
  const deterministic = presetName === 'exact';
  const root = createRng(deterministic ? 1 : (opts.seed ?? 1));
  const rngChoice = root.fork('choice');
  const model = new VariationModel(presetName, opts.intensity ?? 1, {
    line: root.fork('line'),
    word: root.fork('word'),
    glyph: root.fork('glyph'),
    drift: root.fork('drift'),
  });
  const recent = new Map<string, string[]>();
  const xh = opts.xHeight;
  const k = xh / provider.metrics.xHeight;
  const cellUnits = provider.metrics.cellSize ?? provider.metrics.xHeight * 2.1;
  const lineAdvance = provider.metrics.lineHeight * k * (opts.lineHeight ?? 1);
  const baseWordGap = provider.metrics.wordSpacing * k;
  const baseLetterGap = provider.metrics.letterSpacing * k;
  const minLetterGap = baseLetterGap * VARIATION_LIMITS.letterGapMin;
  const connect = opts.connect ?? false;
  const joinTolerance = (opts.connectDistance ?? 0.35) * xh;

  const issues = new Map<string, GlyphIssue>();
  const report = (g: string, resolution: GlyphIssue['resolution'], index: number, approximate = false) => {
    const key = `${resolution}\u0000${g}`;
    const it = issues.get(key) ?? { grapheme: g, resolution, count: 0, positions: [] };
    it.count++;
    if (it.positions.length < 50) it.positions.push(index);
    if (approximate) it.approximate = true;
    issues.set(key, it);
  };

  const gs = textGraphemes(text);
  const segments: Segment[] = [];
  let seg: Segment | null = null;
  let prevAtom: Atom | null = null;
  let pendingSpace = false;
  let skipped = false;
  let word: WordVariation | null = null;
  let wordStart = true;
  let cellRun = 0;

  const flush = () => {
    if (seg && seg.atoms.length) segments.push(seg);
    seg = null;
  };

  /** Word (Latin run) boundaries for positional variants. */
  const isWordChar = (g: string | undefined) => g !== undefined && g !== '\n' && !isBreakSpace(g) && !isCellClass(charClass(g));

  let i = 0;
  while (i < gs.length) {
    const g = gs[i]!;
    if (g === '\n') {
      flush();
      segments.push({ atoms: [], width: 0, hang: 0, gap: 0, hard: true });
      prevAtom = null;
      pendingSpace = false;
      wordStart = true;
      i++;
      continue;
    }
    if (isBreakSpace(g)) {
      pendingSpace = true;
      wordStart = true;
      i++;
      continue;
    }
    const cls = charClass(g);
    const cell = isCellClass(cls);
    // New word variation at each Latin word and every few cell characters.
    if (!word || wordStart || (cell && cellRun >= 8) || (prevAtom && prevAtom.cell !== cell)) {
      word = model.word();
      cellRun = 0;
    }
    wordStart = false;
    if (cell) cellRun++;

    // Longest captured unit starting here (never across whitespace or newlines).
    let matched: { unit: string; list: readonly GlyphVariant[]; len: number } | null = null;
    for (let len = Math.min(provider.maxUnitLength, gs.length - i); len >= 1; len--) {
      const parts = gs.slice(i, i + len);
      if (parts.some((p) => p === '\n' || isBreakSpace(p))) continue;
      const unit = parts.join('');
      const list = provider.variants(unit);
      if (list.length) {
        matched = { unit, list, len };
        break;
      }
    }
    const len = matched?.len ?? 1;
    const unit = matched?.unit ?? g;
    const lastG = gs[i + len - 1]!;
    const before = i > 0 && !isBreakSpace(gs[i - 1]!) && gs[i - 1] !== '\n' ? gs[i - 1] : undefined;
    const afterG = gs[i + len];
    const after = afterG !== undefined && !isBreakSpace(afterG) && afterG !== '\n' ? afterG : undefined;
    let position: SamplePosition = 'any';
    if (!cell) {
      const first = !isWordChar(before);
      const lastInWord = !isWordChar(after);
      position = first && lastInWord ? 'isolated' : first ? 'initial' : lastInWord ? 'final' : 'medial';
    }
    const canJoin = connect && !cell && prevAtom !== null && !pendingSpace && !skipped && prevAtom.variant?.joinOut === true && prevAtom.resolution === 'sample' && !prevAtom.cell;
    const joinFromY = canJoin && prevAtom!.variant!.exit ? prevAtom!.variant!.exit[1] / prevAtom!.provider.metrics.xHeight : undefined;
    const ctx: SelectContext = { position, before, after, joinFromY, xh: provider.metrics.xHeight, deterministic, recent, rng: rngChoice };

    let variant: GlyphVariant | null;
    let used: GlyphProvider = provider;
    let resolution: GlyphResolution = 'sample';
    if (g === '　') {
      variant = null;
    } else if (matched) {
      variant = selectVariant(matched.list, ctx);
    } else {
      const eqChar = equivalents(g).find((c) => provider.variants(c).length > 0);
      const eq = eqChar ? provider.variants(eqChar) : [];
      const parts = decompose(g);
      if (eq.length) {
        variant = selectVariant(eq, ctx);
        resolution = 'equivalent';
        report(g, 'equivalent', i);
      } else if (parts && (provider.variants(parts.base).length || provider.variants(widthVariant(parts.base) ?? '').length)) {
        const baseList = provider.variants(parts.base).length ? provider.variants(parts.base) : provider.variants(widthVariant(parts.base)!);
        const base = selectVariant(baseList, ctx);
        const composed = composeVariant(base, parts.marks, g, provider, cell ? cellUnits : provider.metrics.xHeight, ctx);
        variant = composed.variant;
        resolution = 'composed';
        report(g, 'composed', i, composed.approximate);
      } else if (opts.fallback && opts.fallback.variants(g).length) {
        variant = selectVariant(opts.fallback.variants(g), { ...ctx, joinFromY: undefined, xh: opts.fallback.metrics.xHeight });
        used = opts.fallback;
        resolution = 'fallback';
        report(g, 'fallback', i);
      } else {
        report(g, 'missing', i);
        skipped = true;
        i += 1;
        continue;
      }
    }

    // Geometry: variation, transform, ink extents.
    const pk = xh / used.metrics.xHeight;
    let atom: Atom;
    if (!variant) {
      const advance = cellUnits * k;
      atom = { unit, index: i, last: lastG, cell: true, variant: null, provider: used, resolution, m: scale(pk, pk), advance, ext: null, word, spacing: 0, x: 0, joinPrev: false, hang: false };
    } else {
      const gv = model.glyph(word, cell, cell ? cellDamping(variant.strokes.length) : 1);
      const s = pk * gv.scale;
      const usedCell = used.metrics.cellSize ?? used.metrics.xHeight * 2.1;
      const cx = variant.advance / 2;
      const cy = cell ? -usedCell * 0.38 : 0;
      const m = compose(translate(cx * s, cy * s), rotateDeg(gv.rotation), skewXDeg(-gv.slant), scale(s, s), translate(-cx, -cy));
      const ext = strokeBounds(variant.strokes.map((st) => st.map((p) => apply(m, p))));
      atom = { unit, index: i, last: lastG, cell, variant, provider: used, resolution, m, advance: variant.advance * s, ext, word, spacing: gv.spacing, x: 0, joinPrev: false, hang: HANGING.has(unit) };
    }

    // Join with the previous glyph when both ends are real lead-out / lead-in strokes.
    let joined = false;
    if (canJoin && variant?.joinIn && variant.entry && prevAtom!.variant!.exit && resolution === 'sample') {
      const exitP = apply(prevAtom!.m, prevAtom!.variant!.exit);
      const entryP = apply(atom.m, variant.entry);
      const dy = Math.abs(entryP[1] - exitP[1]);
      if (dy <= joinTolerance) {
        joined = true;
        atom.joinPrev = true;
        atom.x = prevAtom!.x + exitP[0] - entryP[0] + dy * 0.8;
      }
    }

    const breakHere = !seg || pendingSpace || (!joined && prevAtom !== null && canBreakBetween(prevAtom.last, gs[i]!));
    if (breakHere) {
      const gap = pendingSpace ? baseWordGap * word.gap : interGap(prevAtom, atom);
      flush();
      seg = { atoms: [], width: 0, hang: 0, gap: prevAtom ? gap : 0, hard: false };
      atom.x = 0;
    } else if (!joined && prevAtom) {
      atom.x = prevAtom.x + prevAtom.advance + interGap(prevAtom, atom);
      // Never let jitter, rotation or slant push ink into the previous glyph.
      if (prevAtom.ext && atom.ext && used.kind === 'handwriting') {
        const minX = prevAtom.x + prevAtom.ext.maxX + 0.03 * xh;
        if (atom.x + atom.ext.minX < minX) atom.x = minX - atom.ext.minX;
      }
    }
    const current: Segment = seg!;
    current.atoms.push(atom);
    current.width = Math.max(current.width, atom.x + atom.advance);
    current.hang = atom.hang ? atom.advance : 0;
    prevAtom = atom;
    pendingSpace = false;
    skipped = false;
    i += len;
  }
  flush();

  function interGap(a: Atom | null, b: Atom): number {
    if (!a) return 0;
    const jitter = b.spacing * xh;
    if (a.cell || b.cell) return Math.max(0, jitter * 0.5);
    return Math.max(minLetterGap, baseLetterGap + jitter);
  }

  // Line breaking (greedy; hanging punctuation may protrude).
  interface Line {
    segs: Segment[];
    width: number;
  }
  const lines: Line[] = [{ segs: [], width: 0 }];
  let overflow = false;
  for (const s of segments) {
    if (s.hard) {
      lines.push({ segs: [], width: 0 });
      continue;
    }
    const line = lines[lines.length - 1]!;
    const gap = line.segs.length ? s.gap : 0;
    const fits = opts.width <= 0 || line.width + gap + s.width - s.hang <= opts.width + 1e-9;
    if (!fits && line.segs.length) {
      lines.push({ segs: [s], width: s.width });
    } else {
      line.segs.push(s);
      line.width += gap + s.width;
    }
    if (opts.width > 0 && s.width - s.hang > opts.width + 1e-9) overflow = true;
  }

  // Placement.
  const strokes: Vec2[][] = [];
  const strokeGlyph: number[] = [];
  const strokeData: (StrokeData | null)[] = [];
  const placed: PlacedGlyph[] = [];
  const hasCells = segments.some((s) => s.atoms.some((a) => a.cell));
  const ascent = Math.max(provider.metrics.ascender, hasCells ? cellUnits * 0.88 : 0) * k;
  const widest = Math.max(0, ...lines.map((l) => l.width));
  const boxW = opts.width > 0 ? opts.width : widest;
  const align = opts.align ?? 'left';
  let baselineY = ascent;
  let maxRight = 0;
  let clock = 0;
  lines.forEach((line, li) => {
    const lv = model.line();
    model.newLine();
    if (li > 0) baselineY += lineAdvance * (1 + lv.spacing);
    const x0 = (align === 'center' ? (boxW - line.width) / 2 : align === 'right' ? boxW - line.width : 0) + (align === 'left' ? lv.indent * xh : 0);
    const slope = Math.tan((lv.slope * Math.PI) / 180);
    let x = x0;
    line.segs.forEach((s, si) => {
      if (si > 0) x += s.gap;
      for (const a of s.atoms) {
        const ax = x + a.x;
        if (!a.variant) continue;
        const y = baselineY + slope * (ax - x0) + a.word.baseline * xh + model.baselineStep(a.cell) * xh;
        const m = compose(translate(ax, y), a.m);
        const glyphIndex = placed.length;
        placed.push({ unit: a.unit, variantId: a.variant.id, line: li, fallback: a.resolution === 'fallback', resolution: a.resolution, index: a.index, joined: a.joinPrev, x: ax, y });
        const data = a.variant.strokeData;
        const t0 = data?.[0]?.t?.[0] ?? 0;
        if (a.joinPrev) clock = Math.max(0, clock - 120); // joined: no pen-up pause
        let glyphEnd = clock;
        a.variant.strokes.forEach((st, si2) => {
          if (st.length === 0) return;
          const pts = st.map((p) => apply(m, p));
          const d = data?.[si2];
          const sd: StrokeData | null = d && (d.t || d.p) ? {} : null;
          if (sd && d?.t) {
            sd.t = d.t.map((v) => clock + (v - t0));
            glyphEnd = Math.max(glyphEnd, sd.t[sd.t.length - 1] ?? glyphEnd);
          }
          if (sd && d?.p) sd.p = [...d.p];
          if (si2 === 0 && a.joinPrev && strokes.length) {
            const prev = strokes[strokes.length - 1]!;
            const prevData = strokeData[strokeData.length - 1];
            prev.push(...pts);
            strokeData[strokeData.length - 1] = mergeData(prevData ?? null, sd, prev.length - pts.length, pts.length);
            return;
          }
          strokes.push(pts);
          strokeGlyph.push(glyphIndex);
          strokeData.push(sd);
        });
        clock = glyphEnd + (data ? 160 : 0);
      }
      x += s.width;
    });
    maxRight = Math.max(maxRight, x);
  });
  const height = baselineY + provider.metrics.descender * k;
  const list = [...issues.values()];
  const by = (r: GlyphIssue['resolution']) => list.filter((it) => it.resolution === r).map((it) => it.grapheme);
  return {
    strokes,
    strokeGlyph,
    strokeData,
    glyphs: placed,
    width: opts.width > 0 ? opts.width : maxRight,
    height,
    lineCount: lines.length,
    missing: by('missing'),
    fallbackUsed: by('fallback'),
    composed: by('composed'),
    issues: list,
    overflow,
  };
}

/** Concatenate the data of two joined strokes; drops a channel unless both sides have it. */
function mergeData(a: StrokeData | null, b: StrokeData | null, aLen: number, bLen: number): StrokeData | null {
  if (!a || !b) return null;
  const out: StrokeData = {};
  if (a.t && b.t && a.t.length === aLen && b.t.length === bLen) out.t = [...a.t, ...b.t];
  if (a.p && b.p && a.p.length === aLen && b.p.length === bLen) out.p = [...a.p, ...b.p];
  return out.t || out.p ? out : null;
}

/** Build base glyph + marks. Prefers captured mark samples; otherwise draws synthetic marks. */
function composeVariant(base: GlyphVariant, marks: string[], unit: string, provider: GlyphProvider, u: number, ctx: SelectContext): { variant: GlyphVariant; approximate: boolean } {
  const strokes = base.strokes.map((s) => s.map((p) => [p[0], p[1]] as Vec2));
  const data: StrokeData[] | undefined = base.strokeData ? base.strokeData.map((d) => ({ ...d })) : undefined;
  const bounds = strokeBounds(strokes) ?? { minX: 0, minY: -u, maxX: base.advance, maxY: 0 };
  let approximate = false;
  let stack = 0;
  const ids = [base.id];
  for (const mk of marks) {
    const spec = MARKS[mk]!;
    const captured = [mk, ...spec.spacing].flatMap((c) => provider.variants(c));
    let markStrokes: Vec2[][];
    if (captured.length) {
      const mv = selectVariant(captured, { ...ctx, position: 'any', before: undefined, after: undefined, joinFromY: undefined });
      markStrokes = mv.strokes.map((s) => s.map((p) => [p[0], p[1]] as Vec2));
      ids.push(mv.id);
    } else {
      markStrokes = spec.synth(u);
      approximate = true;
      ids.push(`synthetic:${mk.codePointAt(0)!.toString(16)}`);
    }
    const placedMark = placeMark(markStrokes, spec.placement, bounds, base.advance, u, stack);
    const mb = strokeBounds(placedMark);
    if (spec.placement === 'above' && mb) stack += mb.maxY - mb.minY + 0.08 * u;
    strokes.push(...placedMark);
    if (data) for (let j = 0; j < placedMark.length; j++) data.push({});
  }
  const all = strokeBounds(strokes);
  return {
    variant: {
      id: ids.join('+'),
      unit,
      strokes,
      advance: Math.max(base.advance, all ? all.maxX : 0),
      position: base.position,
      weight: base.weight,
      exact: base.exact && !approximate,
      ...(base.entry ? { entry: base.entry } : {}),
      ...(base.joinIn ? { joinIn: true } : {}),
      ...(data ? { strokeData: data } : {}),
    },
    approximate,
  };
}

/** Provider for bundled single-line fonts (one variant per character). */
export function singleLineProvider(font: SingleLineFont): GlyphProvider {
  const m = font.metrics;
  const cache = new Map<string, GlyphVariant[]>();
  const space = font.glyphs[' ']?.advance ?? m.xHeight;
  return {
    id: font.id,
    kind: 'single-line',
    metrics: {
      xHeight: m.xHeight,
      ascender: m.ascender,
      descender: m.descender,
      lineHeight: (m.ascender + m.descender) * 1.45,
      wordSpacing: space * 0.75,
      letterSpacing: 0,
    },
    maxUnitLength: 1,
    variants(unit) {
      const hit = cache.get(unit);
      if (hit) return hit;
      const g = getSingleLineGlyph(font, unit);
      const list: GlyphVariant[] = g
        ? [
            {
              id: `${font.id}:${unit}`,
              unit,
              strokes: g.strokes.map((s) => s.map((p) => [p[0], p[1] - m.baseline] as Vec2)),
              advance: g.advance,
              position: 'any',
              weight: 1,
              exact: true,
            },
          ]
        : [];
      cache.set(unit, list);
      return list;
    },
  };
}

/** Provider for a personal handwriting style. */
export function handwritingProvider(style: HandwritingStyle): GlyphProvider {
  const byUnit = new Map<string, GlyphVariant[]>();
  let maxLen = 1;
  const xh = style.metrics.xHeight;
  const toVariant = (s: HandwritingSample): GlyphVariant => {
    const unit = s.grapheme.normalize('NFC');
    const strokes = s.strokes.map((st) => st.points.map((p) => [p[0], p[1]] as Vec2));
    const v: GlyphVariant = { id: s.id, unit, strokes, advance: s.advance, position: s.position, weight: s.weight, exact: s.source.exact };
    const hasT = s.strokes.every((st) => st.points.every((p) => p.length >= 3));
    const hasP = s.strokes.every((st) => st.points.every((p) => p.length >= 4));
    if (hasT || hasP)
      v.strokeData = s.strokes.map((st) => {
        const d: StrokeData = {};
        if (hasT) d.t = st.points.map((p) => p[2]!);
        if (hasP) d.p = st.points.map((p) => p[3]!);
        return d;
      });
    if (s.entry) v.entry = s.entry;
    if (s.exit) v.exit = s.exit;
    const cell = segmentGraphemes(unit).some((g) => isCellClass(charClass(g)));
    const auto = cell ? { entry: false, exit: false } : detectJoins(strokes, s.advance, xh);
    v.joinIn = !!s.entry && (s.joins?.entry ?? auto.entry);
    v.joinOut = !!s.exit && (s.joins?.exit ?? auto.exit);
    if (s.context) v.context = s.context;
    return v;
  };
  for (const s of style.samples) {
    const v = toVariant(s);
    const list = byUnit.get(v.unit) ?? [];
    list.push(v);
    byUnit.set(v.unit, list);
    maxLen = Math.max(maxLen, segmentGraphemes(v.unit).length);
  }
  const m = style.metrics;
  const metrics: ProviderMetrics = {
    xHeight: m.xHeight,
    ascender: m.ascender,
    descender: m.descender,
    lineHeight: m.lineHeight,
    wordSpacing: m.wordSpacing,
    letterSpacing: m.letterSpacing,
  };
  if (m.cellSize) metrics.cellSize = m.cellSize;
  return {
    id: style.id,
    kind: 'handwriting',
    metrics,
    maxUnitLength: Math.min(maxLen, 12),
    variants: (unit) => byUnit.get(unit) ?? [],
  };
}
