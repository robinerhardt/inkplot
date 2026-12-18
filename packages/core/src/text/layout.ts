// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Text layout for single-line fonts and personal handwriting.
 *
 * Pipeline: graphemes (furigana notation set aside) → units (longest captured match) →
 * variant choice (context-aware, seeded) → per-glyph variation (clamped) and, in vertical
 * text, orientation → segments between break opportunities (spaces, or kinsoku-aware
 * breaks between cell characters) → lines or columns → placement, furigana last.
 * Pure and deterministic for identical inputs.
 */
import { apply, compose, rotateDeg, scale, skewXDeg, translate, type Bounds, type Matrix, type Vec2 } from '../geometry/index.js';
import { createRng, type Rng } from '../random.js';
import type { VariationPreset } from '../document/types.js';
import { getSingleLineGlyph, type SingleLineFont } from '../fonts/single-line.js';
import type { HandwritingSample, HandwritingStyle, SamplePosition } from '../handwriting/types.js';
import { segmentGraphemes } from './graphemes.js';
import { canBreakBetween, charClass, equivalents, HANGING, isCellClass, isRubyBase, punctuationSqueeze, SMALL_KANA, verticalOrientation, widthVariant, type VerticalOrientation } from './script.js';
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
  kind?: HandwritingSample['kind'];
  synthesized?: boolean;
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
  /** `justify` spreads the words of each full line (not the last line of a paragraph) to the box edge. */
  align?: 'left' | 'center' | 'right' | 'justify';
  /** Multiplier on the provider line height. */
  lineHeight?: number;
  /** Extra space before each paragraph that does not start the box, as a multiple of the line pitch (default 0). */
  paragraphSpacing?: number;
  /** Indent of the first line of each paragraph, mm (default 0). With `ruling.cell`, whole cells. */
  indent?: number;
  /** The text continues a paragraph from an earlier box: its first line is no paragraph start. */
  continued?: boolean;
  /** Horizontal text: height of the box in mm, for `rest` and `truncate` (0 = open). Vertical text uses `width`. */
  boxHeight?: number;
  /** Leave out the lines (columns) that do not fit in the box; `rest` says where they begin. */
  truncate?: boolean;
  /**
   * Keep to the paper's ruling: lines (columns) exactly `pitch` mm apart. Horizontal text sits on
   * the rules (the box top is a rule; line n sits on rule n + 1); vertical columns are centred
   * between two rules (the box's right edge is a rule). With `cell`, each kanji, kana and
   * full-width character fills its own square of `cell` mm (manuscript paper, 原稿用紙): rows
   * (columns) of squares start at the box edge, and `xHeight` follows from the cell. Replaces
   * `lineHeight`; paragraph spacing rounds to whole lines.
   */
  ruling?: { pitch: number; cell?: number };
  preset?: VariationPreset;
  /** 0..2 multiplier on the preset. */
  intensity?: number;
  seed?: number;
  /** Providers for graphemes missing from the main provider, tried in order (also their other width or typographic form). */
  fallback?: GlyphProvider | readonly GlyphProvider[];
  /** Join letters inside a word where both samples have lead-in / lead-out strokes (default false). */
  connect?: boolean;
  /** Largest vertical mismatch a join may bridge, in x-heights (default 0.35). */
  connectDistance?: number;
  /** Vertical writing (縦書き): columns from top to bottom, ordered right to left. */
  vertical?: boolean;
  /** Vertical text: column length in mm (0 = no wrapping). `width` is then the width of the box the columns fill from its right edge (0 = as wide as needed). */
  height?: number;
  /** Read furigana in Aozora notation: 漢字《かんじ》, or ｜base《reading》 for any base (default true). */
  ruby?: boolean;
  /** Vertical text: runs of up to this many ASCII digits are set across one cell (縦中横). Default 2; 0 = off. */
  tcyDigits?: number;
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
  /** Graphemes that could not be drawn at all: skipped, or for kanji and kana an empty cell. */
  missing: string[];
  /** Graphemes drawn by the fallback font. */
  fallbackUsed: string[];
  /** Graphemes composed from a captured base glyph and a mark. */
  composed: string[];
  /** Every grapheme not drawn from a matching sample, with counts and positions. */
  issues: GlyphIssue[];
  /** True if a segment was wider than the box and had to overflow. */
  overflow: boolean;
  /** Where (see `textGraphemes`) the first line or column that does not fit in the box begins; undefined if everything fits. */
  rest?: number;
}

/** Share of a manuscript-paper square that a character's cell fills. */
export const GRID_FILL = 0.82;

/** The x-height (mm) at which a font's character cell fills a manuscript-paper square of `cell` mm. */
export function gridXHeight(metrics: ProviderMetrics, cell: number): number {
  return (cell * GRID_FILL * metrics.xHeight) / (metrics.cellSize ?? metrics.xHeight * 2.1);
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
  // A synthetic approximation is a last resort, never another captured variant.
  if (list.some(v=>!v.synthesized && v.weight>0)) {
    const real=candidates.filter(v=>!v.synthesized);
    candidates=real.length?real:list.filter(v=>!v.synthesized && v.weight>0);
  }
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

/** Furigana size relative to the base text. */
const RUBY_SCALE = 0.5;
const ROTATE_CW = rotateDeg(90);

/** `H`: horizontal text. Otherwise the vertical orientation, or `TCY` for tate-chū-yoko. */
type Orientation = 'H' | VerticalOrientation | 'TCY';

/** One glyph or cell blank, positioned within its segment. */
interface Atom {
  unit: string;
  index: number;
  /** Last grapheme of the unit (for break rules with the next atom). */
  last: string;
  /** Set in a cell: kanji and kana, and in vertical text everything not set sideways. */
  cell: boolean;
  orient: Orientation;
  variant: GlyphVariant | null;
  provider: GlyphProvider;
  resolution: GlyphResolution;
  /** Scale/rotate/skew, provider units → mm in the glyph's own frame (no translation). */
  m: Matrix;
  /** Provider units → mm from the atom's origin on the line: `m`, plus the orientation in vertical text. */
  vm: Matrix;
  /** Advance along the line (or column), mm. */
  advance: number;
  /** Horizontal advance of the glyph itself, mm. */
  width: number;
  /** Ink extent along the line (or column) relative to the origin; null for blanks. */
  inl: readonly [number, number] | null;
  word: WordVariation;
  /** Letter-gap jitter before this atom, x-heights. */
  spacing: number;
  x: number;
  joinPrev: boolean;
  hang: boolean;
  /** Index of the furigana span this atom is a base of, or -1. */
  ruby: number;
  /** Tate-chū-yoko group, or -1. */
  tcy: number;
}

interface Segment {
  atoms: Atom[];
  width: number;
  /** Width that may protrude past the line end (hanging punctuation). */
  hang: number;
  /** Gap before this segment when it doesn't start a line. */
  gap: number;
  hard: boolean;
  /** Index of the segment's first grapheme (of the line break, for hard breaks). */
  at: number;
  /** A word space precedes the segment. */
  space: boolean;
  /**
   * Furigana that overhangs the neighbouring kana by this much (mm) before and after the
   * segment; at a line edge, where that neighbour is missing, the room is added back.
   */
  overhang?: { before: number; after: number };
}

/** Furigana: graphemes `baseStart..baseEnd` carry the reading `rubyStart..rubyEnd` (indices into the text's graphemes). */
export interface RubySpan {
  baseStart: number;
  baseEnd: number;
  rubyStart: number;
  rubyEnd: number;
}

/**
 * Find furigana in Aozora Bunko notation: `漢字《かんじ》` gives the reading to the run of
 * kanji before 《, `｜東京タワー《とうきょうタワー》` to everything after ｜ (or |).
 * `hidden` holds the graphemes of the notation itself (｜, 《, the reading, 》).
 * 《 without a base, a closing 》 or a reading stays an ordinary character.
 */
export function parseRuby(gs: readonly string[]): { spans: RubySpan[]; hidden: Set<number> } {
  const spans: RubySpan[] = [];
  const hidden = new Set<number>();
  let bar = -1;
  for (let j = 0; j < gs.length; j++) {
    const g = gs[j]!;
    if (g === '\n') bar = -1;
    else if (g === '｜' || g === '|') bar = j;
    if (g !== '《') continue;
    let e = j + 1;
    while (e < gs.length && e - j <= 40 && gs[e] !== '》' && gs[e] !== '《' && gs[e] !== '\n') e++;
    if (gs[e] !== '》' || e === j + 1) continue;
    let start = j;
    if (bar >= 0 && bar < j - 1) {
      start = bar + 1;
      hidden.add(bar);
    } else {
      while (start > 0 && !hidden.has(start - 1) && isRubyBase(gs[start - 1]!)) start--;
      if (start === j) continue;
    }
    spans.push({ baseStart: start, baseEnd: j - 1, rubyStart: j + 1, rubyEnd: e - 1 });
    for (let h = j; h <= e; h++) hidden.add(h);
    bar = -1;
    j = e;
  }
  return { spans, hidden };
}

/** Tate-chū-yoko: short runs of ASCII digits (or !? marks) that vertical text sets across one cell. */
function findTcy(gs: readonly string[], hidden: ReadonlySet<number>, rubyOf: readonly number[], maxDigits: number): number[] {
  const out = new Array<number>(gs.length).fill(-1);
  if (maxDigits <= 0) return out;
  const idx = [...gs.keys()].filter((j) => !hidden.has(j));
  const near = /^[A-Za-z0-9.,:]$/;
  let group = 0;
  for (let p = 0; p < idx.length; ) {
    const g = gs[idx[p]!]!;
    const re = /^[0-9]$/.test(g) ? /^[0-9]$/ : /^[!?]$/.test(g) ? /^[!?]$/ : null;
    if (!re) {
      p++;
      continue;
    }
    let q = p;
    while (q < idx.length && re.test(gs[idx[q]!]!) && rubyOf[idx[q]!] === rubyOf[idx[p]!]) q++;
    const before = p > 0 ? gs[idx[p - 1]!]! : '';
    const after = q < idx.length ? gs[idx[q]!]! : '';
    const max = re.source.includes('0-9') ? maxDigits : 2;
    if (q - p <= max && !near.test(before) && !near.test(after) && !/^[!?]$/.test(before) && !/^[!?]$/.test(after)) {
      for (let r = p; r < q; r++) out[idx[r]!] = group;
      group++;
    }
    p = q;
  }
  return out;
}

/** How a grapheme is drawn by a provider alone, before any fallback font: as captured, by an equivalent form, composed from parts, or not at all. */
export function graphemeCoverage(provider: GlyphProvider, g: string): 'sample' | 'equivalent' | 'composed' | 'missing' {
  if (provider.variants(g).length) return 'sample';
  if (equivalents(g).some((c) => provider.variants(c).length > 0)) return 'equivalent';
  const parts = decompose(g);
  if (parts && (provider.variants(parts.base).length || provider.variants(widthVariant(parts.base) ?? '').length)) return 'composed';
  return 'missing';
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
  const vertical = opts.vertical ?? false;
  const ruling = opts.ruling && opts.ruling.pitch > 0 ? opts.ruling : null;
  /** Manuscript paper: the square every cell character fills. */
  const grid = ruling?.cell && ruling.cell > 0 ? ruling.cell : 0;
  const xh = grid ? gridXHeight(provider.metrics, grid) : opts.xHeight;
  const k = xh / provider.metrics.xHeight;
  const cellUnits = provider.metrics.cellSize ?? provider.metrics.xHeight * 2.1;
  const cellMm = cellUnits * k;
  /** Length available along a line (horizontal) or column (vertical); 0 = no wrapping. */
  const wrap = vertical ? (opts.height ?? 0) : opts.width;
  const lineAdvance = ruling ? ruling.pitch : provider.metrics.lineHeight * k * (opts.lineHeight ?? 1);
  const baseWordGap = provider.metrics.wordSpacing * k;
  const baseLetterGap = provider.metrics.letterSpacing * k;
  const minLetterGap = baseLetterGap * VARIATION_LIMITS.letterGapMin;
  const connect = opts.connect ?? false;
  const joinTolerance = (opts.connectDistance ?? 0.35) * xh;

  const issues = new Map<string, GlyphIssue>();
  const addIssue = (g: string, resolution: GlyphIssue['resolution'], count: number, positions: readonly number[], approximate = false) => {
    const key = `${resolution}\u0000${g}`;
    const it = issues.get(key) ?? { grapheme: g, resolution, count: 0, positions: [] };
    it.count += count;
    for (const p of positions) if (it.positions.length < 50) it.positions.push(p);
    if (approximate) it.approximate = true;
    issues.set(key, it);
  };
  const report = (g: string, resolution: GlyphIssue['resolution'], index: number, approximate = false) => addIssue(g, resolution, 1, [index], approximate);

  const fallbacks = [opts.fallback ?? []].flat();
  const findFallback = (g: string): { provider: GlyphProvider; list: readonly GlyphVariant[] } | null => {
    for (const p of fallbacks)
      for (const c of [g, ...equivalents(g)]) {
        const list = p.variants(c);
        if (list.length) return { provider: p, list };
      }
    return null;
  };

  const gs = textGraphemes(text);
  const { spans, hidden } = opts.ruby === false ? { spans: [] as RubySpan[], hidden: new Set<number>() } : parseRuby(gs);
  const rubyOf = new Array<number>(gs.length).fill(-1);
  spans.forEach((sp, si) => {
    for (let q = sp.baseStart; q <= sp.baseEnd; q++) rubyOf[q] = si;
  });
  const tcyOf = vertical ? findTcy(gs, hidden, rubyOf, opts.tcyDigits ?? 2) : new Array<number>(gs.length).fill(-1);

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
  const isWordChar = (g: string | undefined) => g !== undefined && /[\p{L}\p{N}]/u.test(g) && !isCellClass(charClass(g));
  /** Neighbouring graphemes, skipping furigana notation. */
  const visibleBefore = (j: number) => {
    let q = j - 1;
    while (q >= 0 && hidden.has(q)) q--;
    return q;
  };
  const visibleFrom = (j: number) => {
    let q = j;
    while (q < gs.length && hidden.has(q)) q++;
    return q;
  };

  let i = 0;
  while (i < gs.length) {
    if (hidden.has(i)) {
      i++;
      continue;
    }
    const g = gs[i]!;
    if (g === '\n') {
      flush();
      segments.push({ atoms: [], width: 0, hang: 0, gap: 0, hard: true, at: i, space: false });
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
    const orient: Orientation = !vertical ? 'H' : tcyOf[i]! >= 0 ? 'TCY' : verticalOrientation(g);
    const cell = vertical ? orient !== 'R' : isCellClass(charClass(g));
    // New word variation at each Latin word and every few cell characters.
    if (!word || wordStart || (cell && cellRun >= 8) || (prevAtom && prevAtom.cell !== cell)) {
      word = model.word();
      cellRun = 0;
    }
    wordStart = false;
    if (cell) cellRun++;

    // Longest captured unit starting here: never across whitespace, line ends, furigana
    // notation or the edge of a furigana base; in vertical text only runs set sideways.
    let matched: { unit: string; list: readonly GlyphVariant[]; len: number } | null = null;
    for (let len = Math.min(provider.maxUnitLength, gs.length - i); len >= 1; len--) {
      let ok = true;
      for (let q = i; q < i + len && ok; q++) {
        const p = gs[q]!;
        ok = !hidden.has(q) && rubyOf[q] === rubyOf[i] && tcyOf[q] === tcyOf[i] && p !== '\n' && !isBreakSpace(p) && (!vertical || len === 1 || verticalOrientation(p) === 'R');
      }
      if (!ok) continue;
      const unit = gs.slice(i, i + len).join('');
      const raw = provider.variants(unit);
      const inside = isWordChar(gs[visibleBefore(i)]) || isWordChar(gs[visibleFrom(i+len)]);
      const list = len>1 ? raw.filter(v=>(v.kind!=='word'||!inside) && (!v.synthesized || gs.slice(i,i+len).some(ch=>!provider.variants(ch).some(one=>!one.synthesized)))) : raw;
      if (list.length) {
        matched = { unit, list, len };
        break;
      }
    }
    const len = matched?.len ?? 1;
    const unit = matched?.unit ?? g;
    const lastG = gs[i + len - 1]!;
    const pv = visibleBefore(i);
    const before = pv >= 0 && !isBreakSpace(gs[pv]!) && gs[pv] !== '\n' ? gs[pv] : undefined;
    const afterG = gs[visibleFrom(i + len)];
    const after = afterG !== undefined && !isBreakSpace(afterG) && afterG !== '\n' ? afterG : undefined;
    let position: SamplePosition = 'any';
    if (!isCellClass(charClass(g))) {
      const first = !isWordChar(before);
      const lastInWord = !isWordChar(after);
      position = first && lastInWord ? 'isolated' : first ? 'initial' : lastInWord ? 'final' : 'medial';
    }
    const canJoin =
      connect && isWordChar(g) && isWordChar(before) && !cell && prevAtom !== null && !pendingSpace && !skipped && prevAtom.variant?.joinOut === true && prevAtom.resolution === 'sample' && !prevAtom.cell && prevAtom.ruby === rubyOf[i];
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
      const fb = findFallback(g);
      if (eq.length) {
        variant = selectVariant(eq, ctx);
        resolution = 'equivalent';
        report(g, 'equivalent', i);
      } else if (parts && (provider.variants(parts.base).length || provider.variants(widthVariant(parts.base) ?? '').length)) {
        const baseList = provider.variants(parts.base).length ? provider.variants(parts.base) : provider.variants(widthVariant(parts.base)!);
        const base = selectVariant(baseList, ctx);
        const composed = composeVariant(base, parts.marks, g, provider, isCellClass(charClass(g)) ? cellUnits : provider.metrics.xHeight, ctx);
        variant = composed.variant;
        resolution = 'composed';
        report(g, 'composed', i, composed.approximate);
      } else if (fb) {
        variant = selectVariant(fb.list, { ...ctx, joinFromY: undefined, xh: fb.provider.metrics.xHeight });
        used = fb.provider;
        resolution = 'fallback';
        report(g, 'fallback', i);
      } else {
        report(g, 'missing', i);
        if (!isCellClass(charClass(g))) {
          skipped = true;
          i += 1;
          continue;
        }
        // A kanji or kana nobody can draw keeps its cell, empty, to be written in by hand.
        variant = null;
      }
    }

    // Geometry: variation, transform, orientation, ink extent along the line. A fallback
    // font's kanji and kana take the size of the handwriting's cell.
    const pk = used !== provider && used.metrics.cellSize && isCellClass(charClass(g)) ? cellMm / used.metrics.cellSize : xh / used.metrics.xHeight;
    const common = { unit, index: i, last: lastG, orient, provider: used, resolution, word, x: 0, joinPrev: false, ruby: rubyOf[i]!, tcy: tcyOf[i]! };
    let atom: Atom;
    if (!variant) {
      const blank = grid || cellMm;
      atom = { ...common, cell: true, variant: null, m: scale(pk, pk), vm: scale(pk, pk), advance: blank, width: blank, inl: null, spacing: 0, hang: false };
    } else {
      const gv = model.glyph(word, cell, cell ? cellDamping(variant.strokes.length) : 1);
      const s = pk * gv.scale;
      const usedCell = used.metrics.cellSize ?? used.metrics.xHeight * 2.1;
      const cx = variant.advance / 2;
      const cy = cell ? -usedCell * 0.38 : 0;
      const m = compose(translate(cx * s, cy * s), rotateDeg(gv.rotation), skewXDeg(-gv.slant), scale(s, s), translate(-cx, -cy));
      let vm = m;
      let advance = variant.advance * s;
      if (vertical) {
        // Captured in a cell (kanji, kana): keep its place in the cell; otherwise centre the ink.
        const inCell = isCellClass(charClass(segmentGraphemes(variant.unit)[0] ?? ''));
        const C = grid || (inCell ? usedCell * s : cellMm * gv.scale);
        const ink = strokeBounds(variant.strokes.map((st) => st.map((p) => apply(m, p))));
        const centre: Vec2 = inCell || !ink ? [cx * s, -usedCell * 0.38 * s] : [(ink.minX + ink.maxX) / 2, (ink.minY + ink.maxY) / 2];
        if (orient === 'R') {
          const central = ((used.metrics.descender - used.metrics.ascender) / 2) * pk;
          vm = compose(translate(central, 0), ROTATE_CW, m);
        } else if (orient === 'Tu') {
          const c: Vec2 = ink ? [(ink.minX + ink.maxX) / 2, (ink.minY + ink.maxY) / 2] : centre;
          const target: Vec2 = SMALL_KANA.has(g) ? [0.1 * C, 0.45 * C] : [0.25 * C, 0.25 * C];
          vm = compose(translate(target[0] - c[0], target[1] - c[1]), m);
          advance = C;
        } else if (orient === 'Tr') {
          vm = compose(translate(0, C / 2), ROTATE_CW, translate(-centre[0], -centre[1]), m);
          advance = C;
        } else {
          // U, and TCY until its group is complete.
          vm = compose(translate(-centre[0], C / 2 - centre[1]), m);
          advance = C;
        }
      } else if (grid && cell) {
        // Manuscript paper: centre the character in its square.
        vm = compose(translate((grid - advance) / 2, 0), m);
        advance = grid;
      }
      const ext = strokeBounds(variant.strokes.map((st) => st.map((p) => apply(vm, p))));
      const inl: readonly [number, number] | null = ext ? (vertical ? [ext.minY, ext.maxY] : [ext.minX, ext.maxX]) : null;
      atom = { ...common, cell, variant, m, vm, advance, width: variant.advance * s, inl, spacing: gv.spacing, hang: HANGING.has(unit) };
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

    // Furigana bases and tate-chū-yoko groups never break inside.
    const together = prevAtom !== null && ((atom.ruby >= 0 && prevAtom.ruby === atom.ruby) || (atom.tcy >= 0 && prevAtom.tcy === atom.tcy));
    const breakHere = !seg || (!together && (pendingSpace || (!joined && prevAtom !== null && canBreakBetween(prevAtom.last, g))));
    if (breakHere) {
      const gap = pendingSpace ? baseWordGap * word.gap : interGap(prevAtom, atom);
      flush();
      seg = { atoms: [], width: 0, hang: 0, gap: prevAtom ? gap : 0, hard: false, at: i, space: pendingSpace };
      atom.x = 0;
    } else if (atom.tcy >= 0 && prevAtom!.tcy === atom.tcy) {
      atom.x = prevAtom!.x;
    } else if (!joined && prevAtom) {
      atom.x = prevAtom.x + prevAtom.advance + (pendingSpace ? baseWordGap * word.gap : interGap(prevAtom, atom));
      // Never let jitter, rotation or slant push ink into the previous glyph.
      if (prevAtom.inl && atom.inl && used.kind === 'handwriting') {
        const minX = prevAtom.x + prevAtom.inl[1] + 0.03 * xh;
        if (atom.x + atom.inl[0] < minX) atom.x = minX - atom.inl[0];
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
    if (a.cell || b.cell) return grid ? 0 : Math.max(0, jitter * 0.5) - squeeze(a, b);
    return Math.max(minLetterGap, baseLetterGap + jitter);
  }

  /**
   * Punctuation spacing (約物の詰め): 。」 or 」「 give up the blank half cell between them.
   * Handwritten marks sit anywhere in their cells, so the measured ink limits how close they come.
   */
  function squeeze(a: Atom, b: Atom): number {
    if (!a.cell || !b.cell || !a.inl || !b.inl) return 0;
    const k = punctuationSqueeze(a.last, segmentGraphemes(b.unit)[0] ?? '');
    if (!k) return 0;
    const C = Math.min(a.advance, b.advance);
    const room = a.advance - a.inl[1] + b.inl[0] - 0.12 * C;
    return Math.max(0, Math.min(k * C, room));
  }

  // Manuscript paper: one square per cell character; a run of Latin letters starts on a square
  // and takes as many as it needs; a word space takes one.
  if (grid) {
    for (const s of segments) {
      if (s.hard) continue;
      let cursor = 0;
      let runStart = -1;
      let runX0 = 0;
      let prev: Atom | null = null;
      for (const a of s.atoms) {
        if (prev && a.tcy >= 0 && prev.tcy === a.tcy) {
          a.x = prev.x;
        } else if (a.cell) {
          a.x = cursor;
          cursor += grid;
          runStart = -1;
        } else {
          if (runStart < 0) {
            runStart = cursor;
            runX0 = a.x;
          }
          a.x = runStart + (a.x - runX0);
          cursor = runStart + Math.ceil((a.x + a.advance - runStart) / grid - 1e-6) * grid;
        }
        prev = a;
      }
      s.width = cursor;
      s.gap = s.space ? grid : 0;
      if (s.hang) s.hang = grid;
    }
  }

  const atoms = segments.flatMap((s) => s.atoms);

  // Tate-chū-yoko: set each group across one cell, narrowed if it would not fit.
  const tcyGroups = new Map<number, Atom[]>();
  for (const a of atoms) if (a.tcy >= 0 && a.variant) tcyGroups.set(a.tcy, [...(tcyGroups.get(a.tcy) ?? []), a]);
  for (const members of tcyGroups.values()) {
    const offsets: number[] = [];
    let x = 0;
    let box: Bounds | null = null;
    for (const a of members) {
      offsets.push(x);
      const b = strokeBounds(a.variant!.strokes.map((st) => st.map((p) => apply(compose(translate(x, 0), a.m), p))));
      if (b) box = box ? { minX: Math.min(box.minX, b.minX), minY: Math.min(box.minY, b.minY), maxX: Math.max(box.maxX, b.maxX), maxY: Math.max(box.maxY, b.maxY) } : b;
      x += a.width + baseLetterGap;
    }
    if (!box) continue;
    const C = members[0]!.advance;
    const f = Math.min(1, (0.9 * C) / Math.max(box.maxX - box.minX, 1e-9));
    const centre = compose(translate((-(box.minX + box.maxX) / 2) * f, C / 2 - ((box.minY + box.maxY) / 2) * f), scale(f, f));
    members.forEach((a, j) => {
      a.vm = compose(centre, translate(offsets[j]!, 0), a.m);
      a.inl = null;
    });
  }

  // Furigana: lay out each reading small. A reading longer than its base may overhang adjacent
  // kana by up to one reading character (JLREQ); only what remains spaces out the base, 1:2:1.
  interface RubyPlan {
    span: RubySpan;
    layout: TextLayout;
    first: Atom;
    last: Atom;
  }
  const rubyPlans = new Map<Atom, RubyPlan>();
  const rubyFirst = new Set<Atom>();
  /** Kana without furigana of their own: a longer reading may reach over them. */
  const overhangs = (a: Atom | undefined) => a !== undefined && a.variant !== null && a.ruby < 0 && a.tcy < 0 && charClass(a.last) === 'kana';
  spans.forEach((sp, si) => {
    const members = atoms.filter((a) => a.ruby === si);
    const reading = gs.slice(sp.rubyStart, sp.rubyEnd + 1);
    if (!members.length) {
      reading.forEach((r, j) => !isBreakSpace(r) && report(r, 'missing', sp.rubyStart + j));
      return;
    }
    const rl = layoutText(reading.join(''), provider, {
      xHeight: xh * RUBY_SCALE,
      width: 0,
      height: 0,
      vertical,
      preset: presetName,
      intensity: opts.intensity,
      seed: ((opts.seed ?? 1) * 7919 + (si + 1) * 104729) >>> 0,
      fallback: opts.fallback,
      ruby: false,
    });
    for (const it of rl.issues) addIssue(it.grapheme, it.resolution, it.count, it.positions.map((p) => p + sp.rubyStart), it.approximate);
    const first = members[0]!;
    const last = members[members.length - 1]!;
    const s = segments.find((x) => x.atoms.includes(first))!;
    const baseLen = last.x + last.advance - first.x;
    const rubyLen = vertical ? rl.height : rl.width;
    if (!ruling && rubyLen > baseLen) {
      const excess = rubyLen - baseLen;
      const at = segments.indexOf(s);
      const prev = segments[at - 1];
      const next = segments[at + 1];
      const most = Math.min(RUBY_SCALE * cellMm, excess / 2);
      const before = s.atoms[0] === first && prev && !prev.hard && !s.space && overhangs(prev.atoms[prev.atoms.length - 1]) ? most : 0;
      const after = s.atoms[s.atoms.length - 1] === last && next && !next.hard && !next.space && overhangs(next.atoms[0]) ? most : 0;
      const padBefore = excess / 2 - before;
      const padAfter = excess / 2 - after;
      // Several base characters share the space 1:2:1 (half at the ends) while the reading stays centred.
      const n = members.length;
      const even = n > 1 && Math.abs(padBefore - padAfter) < 1e-9;
      const between = even ? (padBefore + padAfter) / n : 0;
      const endBefore = even ? padBefore / n : padBefore;
      const endAfter = even ? padAfter / n : padAfter;
      let shift = 0;
      let done = false;
      for (const a of s.atoms) {
        if (a.ruby === si) {
          shift += a === first ? endBefore : between;
          a.x += shift;
        } else if (done) a.x += shift + endAfter;
        if (a === last) done = true;
      }
      s.width = Math.max(...s.atoms.map((a) => a.x + a.advance)) + (s.atoms[s.atoms.length - 1] === last ? endAfter : 0);
      if (before || after) s.overhang = { before, after };
    }
    rubyPlans.set(last, { span: sp, layout: rl, first, last });
    rubyFirst.add(first);
  });

  // Line breaking (greedy; hanging punctuation may protrude). The first line of a paragraph
  // starts after its indent.
  interface Line {
    segs: Segment[];
    /** Used length including the indent. */
    width: number;
    /** Starts a paragraph. */
    para: boolean;
    /** Index of the grapheme the line begins with (furigana notation included). */
    start: number;
    ind: number;
  }
  const align = opts.align ?? 'left';
  const fromStart = align === 'left' || align === 'justify';
  const indent = Math.max(0, grid ? Math.round((opts.indent ?? 0) / grid) * grid : (opts.indent ?? 0));
  const newLine = (para: boolean, start: number): Line => {
    const ind = para && fromStart ? indent : 0;
    return { segs: [], width: ind, para, start, ind };
  };
  const startOf = (a: Atom) => (a.ruby >= 0 && a.index > 0 && hidden.has(a.index - 1) && /^[｜|]$/u.test(gs[a.index - 1]!) ? a.index - 1 : a.index);
  const lines: Line[] = [newLine(!opts.continued, 0)];
  let overflow = false;
  // Furigana planned to overhang a neighbour needs that room back where the neighbour is on another line.
  const lead = (s: Segment) => s.overhang?.before ?? 0;
  const tail = (s: Segment) => s.overhang?.after ?? 0;
  for (const s of segments) {
    if (s.hard) {
      lines.push(newLine(true, s.at + 1));
      continue;
    }
    const line = lines[lines.length - 1]!;
    const gap = line.segs.length ? s.gap : lead(s);
    const fits = wrap <= 0 || line.width + gap + s.width + tail(s) - s.hang <= wrap + 1e-9;
    if (!fits && line.segs.length) {
      const next = newLine(false, startOf(s.atoms[0]!));
      next.segs.push(s);
      next.width += lead(s) + s.width;
      lines.push(next);
    } else {
      line.segs.push(s);
      line.width += gap + s.width;
    }
    if (wrap > 0 && lead(s) + s.width + tail(s) - s.hang > wrap + 1e-9) overflow = true;
  }
  for (const l of lines) if (l.segs.length) l.width += tail(l.segs[l.segs.length - 1]!);

  // Placement. Horizontal: lines downwards from the top. Vertical: columns leftwards from the right edge.
  const strokes: Vec2[][] = [];
  const strokeGlyph: number[] = [];
  const strokeData: (StrokeData | null)[] = [];
  const placed: PlacedGlyph[] = [];
  const hasCells = atoms.some((a) => a.cell);
  const hasSideways = atoms.some((a) => a.orient === 'R');
  const rubyExtra = rubyPlans.size && !ruling ? RUBY_SCALE * cellMm * 1.2 : 0;
  const pitch = lineAdvance + rubyExtra;
  // Manuscript paper: the baseline sits in the square like the character cell; ruled paper: on the rule.
  const ascent = grid ? (grid - cellMm) / 2 + cellMm * 0.88 : ruling ? ruling.pitch : Math.max(provider.metrics.ascender, hasCells ? cellUnits * 0.88 : 0) * k;
  // Below the last baseline that must stay in the box (on ruled paper the last rule is the limit).
  const descent = grid ? grid - ascent : ruling ? 0 : Math.max(provider.metrics.descender, hasCells ? cellUnits * 0.12 : 0) * k;
  const widest = Math.max(0, ...lines.map((l) => l.width));
  const span = wrap > 0 ? wrap : widest;
  const colHalf = grid ? grid / 2 : ruling ? ruling.pitch / 2 : Math.max(cellMm, hasSideways ? (provider.metrics.ascender + provider.metrics.descender) * k : 0) / 2;
  const blockWidth = rubyExtra + 2 * colHalf + Math.max(0, lines.length - 1) * pitch;
  const right = opts.width > 0 ? opts.width : blockWidth;
  if (vertical && opts.width > 0 && blockWidth > opts.width + 1e-9 && !opts.truncate) overflow = true;
  const paraStep = ruling ? Math.round(opts.paragraphSpacing ?? 0) * pitch : (opts.paragraphSpacing ?? 0) * pitch;
  /** Box limit across the lines: height (horizontal) or width (vertical); 0 = open. */
  const box = vertical ? opts.width : (opts.boxHeight ?? 0);
  let block = vertical ? right - rubyExtra - colHalf : ascent + rubyExtra;
  let maxRight = 0;
  let clock = 0;
  let rubyStroke = 0;
  let rest: number | undefined;
  let placedLines = 0;
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li]!;
    const lv = model.line();
    model.newLine();
    let nb = block;
    if (li > 0) {
      const step = pitch * (1 + (ruling ? 0 : lv.spacing)) + (line.para ? paraStep : 0);
      nb += vertical ? -step : step;
    }
    if (box > 0 && li > 0 && rest === undefined && (vertical ? nb - colHalf < -1e-6 : nb + descent > box + 1e-6)) {
      // Lines without glyphs (blank lines) may fall outside; the rest begins at the next line with text.
      const next = lines.slice(li).find((l) => l.segs.length > 0);
      if (next) {
        rest = next.start;
        if (opts.truncate) break;
      }
    }
    block = nb;
    placedLines++;
    const content = line.width - line.ind;
    // Justify: widen the word gaps of full lines (between characters if there are none).
    let extra = 0;
    let spacesOnly = false;
    const lastOfParagraph = li === lines.length - 1 || lines[li + 1]!.para;
    if (align === 'justify' && !grid && wrap > 0 && !lastOfParagraph && line.segs.length > 1 && wrap > line.width) {
      const spaced = line.segs.filter((s, j) => j > 0 && s.space).length;
      const per = (wrap - line.width) / (spaced || line.segs.length - 1);
      if (per <= (spaced ? 3 * baseWordGap : 0.5 * cellMm)) {
        extra = per;
        spacesOnly = spaced > 0;
      }
    }
    const start = (align === 'center' ? (span - content) / 2 : align === 'right' ? span - content : 0) + (fromStart ? line.ind + (ruling ? 0 : lv.indent * xh) : 0);
    const slope = ruling ? 0 : Math.tan((lv.slope * Math.PI) / 180);
    let u = start;
    line.segs.forEach((s, si) => {
      u += si > 0 ? s.gap + (extra && (!spacesOnly || s.space) ? extra : 0) : lead(s);
      for (const a of s.atoms) {
        const au = u + a.x;
        if (!a.variant) continue;
        const off = slope * (au - start) + a.word.baseline * xh + model.baselineStep(a.cell) * xh;
        const gx = vertical ? block + off : au;
        const gy = vertical ? au : block + off;
        const m = compose(translate(gx, gy), a.vm);
        const glyphIndex = placed.length;
        placed.push({ unit: a.unit, variantId: a.variant.id, line: li, fallback: a.resolution === 'fallback', resolution: a.resolution, index: a.index, joined: a.joinPrev, x: gx, y: gy });
        if (rubyFirst.has(a)) rubyStroke = strokes.length;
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
            const from = prev[prev.length - 1]!, to = pts[0]!;
            const gap = Math.hypot(to[0] - from[0], to[1] - from[1]);
            // Recheck actual transformed endpoints after baseline drift and slant.
            // A bad anchor must never turn into a long line across the page.
            if (gap <= Math.min(xh * 0.6, joinTolerance * 1.8)) {
              const data = mergeData(prevData ?? null, sd, prev.length, pts.length);
              if (gap > 0.08 && prev.length > 1 && pts.length > 1) {
                const bridge = joinBridge(prev[prev.length - 2]!, from, to, pts[1]!, gap);
                for (const channel of [data?.t, data?.p]) {
                  if (!channel) continue;
                  const start = channel[prev.length - 1]!, end = channel[prev.length]!;
                  channel.splice(prev.length, 0, ...bridge.map((_, i) => start + (end - start) * (i + 1) / (bridge.length + 1)));
                }
                prev.push(...bridge);
              }
              for (const pt of pts) prev.push(pt);
              strokeData[strokeData.length - 1] = data;
              return;
            }
            placed[glyphIndex]!.joined = false;
          }
          strokes.push(pts);
          strokeGlyph.push(glyphIndex);
          strokeData.push(sd);
        });
        clock = glyphEnd + (data ? 160 : 0);
        const plan = rubyPlans.get(a);
        if (plan) clock = placeRuby(plan, u, li, clock);
      }
      u += s.width;
    });
    maxRight = Math.max(maxRight, u);
  }

  /**
   * Furigana above (horizontal) or to the right of (vertical) its base, written after it. A
   * reading at least as long as its base is centred on it; a shorter one of several characters
   * is spread 1:2:1 (JLREQ), each character centred in an equal share of the base.
   */
  function placeRuby(plan: RubyPlan, u: number, li: number, at: number): number {
    const rl = plan.layout;
    const base = strokeBounds(strokes.slice(rubyStroke));
    const ink = strokeBounds(rl.strokes);
    if (!base || !ink) return at;
    const along = (b: Bounds) => (vertical ? (b.minY + b.maxY) / 2 : (b.minX + b.maxX) / 2);
    const baseStart = u + plan.first.x;
    const baseLen = plan.last.x + plan.last.advance - plan.first.x;
    const n = rl.glyphs.length;
    const shift = new Array<number>(n).fill(baseStart + baseLen / 2 - along(ink));
    if (n > 1 && (vertical ? rl.height : rl.width) < baseLen - 1e-9) {
      for (let g = 0; g < n; g++) {
        const own = strokeBounds(rl.strokes.filter((_, j) => rl.strokeGlyph[j] === g));
        if (own) shift[g] = baseStart + ((g + 0.5) * baseLen) / n - along(own);
      }
    }
    const gap = 0.06 * cellMm;
    const cross = vertical ? base.maxX + gap - ink.minX : base.minY - gap - ink.maxY;
    const offset = (g: number): Vec2 => (vertical ? [cross, shift[g] ?? 0] : [shift[g] ?? 0, cross]);
    const g0 = placed.length;
    rl.glyphs.forEach((rg, g) => {
      const [dx, dy] = offset(g);
      placed.push({ ...rg, line: li, index: rg.index + plan.span.rubyStart, x: rg.x + dx, y: rg.y + dy });
    });
    let end = at;
    rl.strokes.forEach((st, j) => {
      const [dx, dy] = offset(rl.strokeGlyph[j]!);
      strokes.push(st.map((p) => [p[0] + dx, p[1] + dy] as Vec2));
      strokeGlyph.push(g0 + rl.strokeGlyph[j]!);
      const d = rl.strokeData[j];
      if (!d) {
        strokeData.push(null);
        return;
      }
      const nd: StrokeData = {};
      if (d.t) {
        nd.t = d.t.map((v) => v + at);
        end = Math.max(end, nd.t[nd.t.length - 1] ?? end);
      }
      if (d.p) nd.p = [...d.p];
      strokeData.push(nd);
    });
    return end + 160;
  }

  const list = [...issues.values()];
  for (const it of list) it.positions.sort((a, b) => a - b);
  const by = (r: GlyphIssue['resolution']) => list.filter((it) => it.resolution === r).map((it) => it.grapheme);
  return {
    strokes,
    strokeGlyph,
    strokeData,
    glyphs: placed,
    width: vertical ? right : opts.width > 0 ? opts.width : maxRight,
    height: vertical ? span : block + (grid ? descent : provider.metrics.descender * k),
    lineCount: placedLines,
    missing: by('missing'),
    fallbackUsed: by('fallback'),
    composed: by('composed'),
    issues: list,
    overflow,
    rest,
  };
}

/** Concatenate the data of two joined strokes; drops a channel unless both sides have it. */
/** Short cubic using the writer's incoming and outgoing tangents. Clamp
 * control points to the gap to prevent a backwards hook or extra loop. */
function joinBridge(before: Vec2, a: Vec2, b: Vec2, after: Vec2, length: number): Vec2[] {
  const handle = (p: Vec2, neighbour: Vec2, other: Vec2): Vec2 => {
    const dx = p[0] - neighbour[0], dy = p[1] - neighbour[1];
    const scale = length / (3 * (Math.hypot(dx, dy) || 1));
    const clamp = (x: number, y: number, d: number) => x + Math.sign(y - x) * Math.max(0, Math.min(Math.abs(y - x) / 2, Math.sign(y - x) * d * scale));
    return [clamp(p[0], other[0], dx), clamp(p[1], other[1], dy)];
  };
  const c = handle(a, before, b), d = handle(b, after, a);
  return [0.25, 0.5, 0.75].map(t => {
    const u = 1 - t;
    const at = (i: 0 | 1) => u ** 3 * a[i] + 3 * u ** 2 * t * c[i] + 3 * u * t ** 2 * d[i] + t ** 3 * b[i];
    return [at(0), at(1)];
  });
}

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
      ...(m.cellSize ? { cellSize: m.cellSize } : {}),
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
    const v: GlyphVariant = { id: s.id, kind:s.kind, synthesized:s.source.type==='synthesized', unit, strokes, advance: s.advance, position: s.position, weight: s.weight, exact: s.source.exact };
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
    if (!s.weight) continue;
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
