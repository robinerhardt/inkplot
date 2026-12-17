// SPDX-License-Identifier: AGPL-3.0-only
import { apply, compose, rotateDeg, scale, skewXDeg, translate, type Vec2 } from '../geometry/index.js';
import { createRng, type Rng } from '../random.js';
import type { VariationPreset } from '../document/types.js';
import { getSingleLineGlyph, type SingleLineFont } from '../fonts/single-line.js';
import type { HandwritingSample, HandwritingStyle, SamplePosition } from '../handwriting/types.js';
import { segmentGraphemes } from './graphemes.js';

/** A glyph variant in provider units: baseline y = 0, y down, origin at left of advance box. */
export interface GlyphVariant {
  id: string;
  unit: string;
  strokes: Vec2[][];
  advance: number;
  entry?: Vec2;
  exit?: Vec2;
  position: SamplePosition;
  weight: number;
  exact: boolean;
}

export interface ProviderMetrics {
  xHeight: number;
  ascender: number;
  descender: number;
  lineHeight: number;
  wordSpacing: number;
  letterSpacing: number;
}

export interface GlyphProvider {
  readonly id: string;
  readonly kind: 'single-line' | 'handwriting';
  readonly metrics: ProviderMetrics;
  /** Longest multi-grapheme unit (ligature/word) available, in graphemes. */
  readonly maxUnitLength: number;
  variants(unit: string): readonly GlyphVariant[];
}

export interface VariationParams {
  baseline: number; // sd of baseline random-walk step, in x-heights
  baselineReversion: number; // 0..1 pull back to the line per glyph
  size: number; // sd of per-glyph relative scale
  rotation: number; // sd degrees
  slant: number; // sd degrees
  letterSpacing: number; // sd, in x-heights
  wordSpacing: number; // sd, relative to word spacing
  lineSpacing: number; // sd, relative to line height
  lineIndent: number; // sd of line start offset, in x-heights
}

export const VARIATION_PRESETS: Record<VariationPreset, VariationParams> = {
  consistent: { baseline: 0, baselineReversion: 1, size: 0, rotation: 0, slant: 0, letterSpacing: 0, wordSpacing: 0, lineSpacing: 0, lineIndent: 0 },
  neat: { baseline: 0.012, baselineReversion: 0.3, size: 0.02, rotation: 0.6, slant: 0.5, letterSpacing: 0.03, wordSpacing: 0.05, lineSpacing: 0.01, lineIndent: 0.05 },
  natural: { baseline: 0.025, baselineReversion: 0.2, size: 0.04, rotation: 1.2, slant: 1.0, letterSpacing: 0.06, wordSpacing: 0.12, lineSpacing: 0.025, lineIndent: 0.12 },
  casual: { baseline: 0.04, baselineReversion: 0.15, size: 0.06, rotation: 2.0, slant: 1.8, letterSpacing: 0.1, wordSpacing: 0.18, lineSpacing: 0.04, lineIndent: 0.2 },
  varied: { baseline: 0.06, baselineReversion: 0.1, size: 0.09, rotation: 3.0, slant: 2.8, letterSpacing: 0.15, wordSpacing: 0.25, lineSpacing: 0.07, lineIndent: 0.3 },
};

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
  /** Join consecutive glyphs within a word when both define exit/entry points closer than this (x-heights). */
  connectDistance?: number;
}

export interface PlacedGlyph {
  unit: string;
  variantId: string;
  line: number;
  fallback: boolean;
  /** Bounds of the placed ink, mm. */
  x: number;
  y: number;
}

export interface TextLayout {
  /** Strokes in box-local mm (y down, origin top-left of the text box). Order = writing order. */
  strokes: Vec2[][];
  /** Per stroke: index into `glyphs`. */
  strokeGlyph: number[];
  glyphs: PlacedGlyph[];
  width: number;
  height: number;
  lineCount: number;
  /** Graphemes not found in the provider (rendered by fallback if available, else skipped). */
  missing: string[];
  /** Graphemes rendered by the fallback provider. */
  fallbackUsed: string[];
  /** True if a word was wider than the box and had to overflow. */
  overflow: boolean;
}

interface Token {
  kind: 'word' | 'newline';
  text: string;
}

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  lines.forEach((line, i) => {
    if (i > 0) tokens.push({ kind: 'newline', text: '\n' });
    for (const w of line.split(/[ \t]+/)) if (w.length) tokens.push({ kind: 'word', text: w });
  });
  return tokens;
}

interface ChosenGlyph {
  variant: GlyphVariant;
  fallback: boolean;
  provider: GlyphProvider;
  /** mm per provider unit */
  k: number;
  scale: number;
  rotation: number;
  slant: number;
  spacingJitter: number;
}

function pickVariant(list: readonly GlyphVariant[], position: SamplePosition, recent: Map<string, string[]>, rng: Rng): GlyphVariant {
  let candidates = list.filter((v) => v.weight > 0 && (v.position === position || v.position === 'any'));
  const positional = candidates.filter((v) => v.position === position);
  if (positional.length > 0 && position !== 'any') candidates = positional;
  if (candidates.length === 0) candidates = list.filter((v) => v.weight > 0);
  if (candidates.length === 0) candidates = [...list];
  const unit = candidates[0]!.unit;
  const hist = recent.get(unit) ?? [];
  const avoid = Math.min(candidates.length - 1, 3);
  const pool = avoid > 0 ? candidates.filter((v) => !hist.slice(-avoid).includes(v.id)) : candidates;
  const usable = pool.length ? pool : candidates;
  const total = usable.reduce((s, v) => s + Math.max(v.weight, 1e-6), 0);
  let r = rng.next() * total;
  let chosen = usable[usable.length - 1]!;
  for (const v of usable) {
    r -= Math.max(v.weight, 1e-6);
    if (r <= 0) {
      chosen = v;
      break;
    }
  }
  hist.push(chosen.id);
  if (hist.length > 8) hist.shift();
  recent.set(unit, hist);
  return chosen;
}

/** Lay out text using a glyph provider. Pure and deterministic for identical inputs. */
export function layoutText(text: string, provider: GlyphProvider, opts: LayoutOptions): TextLayout {
  const preset = VARIATION_PRESETS[opts.preset ?? 'natural'];
  const intensity = opts.intensity ?? 1;
  const v = (x: number) => x * intensity;
  const root = createRng(opts.seed ?? 1);
  const rngChoice = root.fork('choice');
  const rngGlyph = root.fork('glyph');
  const rngLine = root.fork('line');
  const rngDrift = root.fork('drift');
  const recent = new Map<string, string[]>();
  const align = opts.align ?? 'left';
  const k = opts.xHeight / provider.metrics.xHeight;
  const xh = opts.xHeight;
  const lineAdvance = provider.metrics.lineHeight * k * (opts.lineHeight ?? 1);
  const baseWordGap = provider.metrics.wordSpacing * k;
  const baseLetterGap = provider.metrics.letterSpacing * k;
  const missing = new Set<string>();
  const fallbackUsed = new Set<string>();
  const connectDist = (opts.connectDistance ?? 0.6) * xh;

  // 1. Build words → chosen glyph sequences.
  interface Word {
    glyphs: ChosenGlyph[];
    width: number;
  }
  const items: (Word | 'newline')[] = [];
  for (const tok of tokenize(text)) {
    if (tok.kind === 'newline') {
      items.push('newline');
      continue;
    }
    const gs = segmentGraphemes(tok.text);
    const glyphs: ChosenGlyph[] = [];
    let i = 0;
    while (i < gs.length) {
      let matched: { unit: string; list: readonly GlyphVariant[]; len: number } | null = null;
      for (let len = Math.min(provider.maxUnitLength, gs.length - i); len >= 1; len--) {
        const unit = gs.slice(i, i + len).join('');
        const list = provider.variants(unit);
        if (list.length) {
          matched = { unit, list, len };
          break;
        }
      }
      const isFirst = i === 0;
      let len = matched?.len ?? 1;
      const isLast = i + len >= gs.length;
      const position: SamplePosition = isFirst && isLast ? 'isolated' : isFirst ? 'initial' : isLast ? 'final' : 'medial';
      let variant: GlyphVariant | null = null;
      let usedProvider = provider;
      let fallback = false;
      if (matched) variant = pickVariant(matched.list, position, recent, rngChoice);
      else {
        const g = gs[i]!;
        missing.add(g);
        const fl = opts.fallback?.variants(g) ?? [];
        if (fl.length && opts.fallback) {
          variant = pickVariant(fl, position, recent, rngChoice);
          usedProvider = opts.fallback;
          fallback = true;
          fallbackUsed.add(g);
        }
        len = 1;
      }
      if (variant) {
        const pk = opts.xHeight / usedProvider.metrics.xHeight;
        glyphs.push({
          variant,
          fallback,
          provider: usedProvider,
          k: pk,
          scale: 1 + rngGlyph.normal() * v(preset.size),
          rotation: rngGlyph.normal() * v(preset.rotation),
          slant: rngGlyph.normal() * v(preset.slant),
          spacingJitter: rngGlyph.normal() * v(preset.letterSpacing) * xh,
        });
      }
      i += len;
    }
    let width = 0;
    glyphs.forEach((g, idx) => {
      width += g.variant.advance * g.k * g.scale + (idx < glyphs.length - 1 ? baseLetterGap + g.spacingJitter : 0);
    });
    items.push({ glyphs, width: Math.max(0, width) });
  }

  // 2. Line breaking.
  interface Line {
    words: { word: Word; gap: number }[];
    width: number;
  }
  const lines: Line[] = [{ words: [], width: 0 }];
  let overflow = false;
  for (const item of items) {
    const line = lines[lines.length - 1]!;
    if (item === 'newline') {
      lines.push({ words: [], width: 0 });
      continue;
    }
    const gap = line.words.length ? Math.max(baseWordGap * 0.4, baseWordGap * (1 + rngLine.normal() * v(preset.wordSpacing))) : 0;
    if (opts.width > 0 && line.words.length && line.width + gap + item.width > opts.width) {
      lines.push({ words: [{ word: item, gap: 0 }], width: item.width });
      if (item.width > opts.width) overflow = true;
    } else {
      line.words.push({ word: item, gap });
      line.width += gap + item.width;
      if (opts.width > 0 && item.width > opts.width) overflow = true;
    }
  }

  // 3. Placement.
  const strokes: Vec2[][] = [];
  const strokeGlyph: number[] = [];
  const placed: PlacedGlyph[] = [];
  const ascender = provider.metrics.ascender * k;
  let baselineY = ascender;
  let maxRight = 0;
  lines.forEach((line, li) => {
    if (li > 0) baselineY += lineAdvance * (1 + rngLine.normal() * v(preset.lineSpacing));
    const boxW = opts.width > 0 ? opts.width : line.width;
    let x = align === 'center' ? (boxW - line.width) / 2 : align === 'right' ? boxW - line.width : 0;
    x += Math.abs(rngLine.normal()) * v(preset.lineIndent) * xh * (align === 'left' ? 1 : 0);
    let drift = 0;
    for (const { word, gap } of line.words) {
      x += gap;
      let prevExit: Vec2 | null = null;
      word.glyphs.forEach((g, gi) => {
        drift = drift * (1 - preset.baselineReversion) + rngDrift.normal() * v(preset.baseline) * xh;
        const s = g.k * g.scale;
        const m = compose(translate(x, baselineY + drift), rotateDeg(g.rotation), skewXDeg(-g.slant), scale(s, s));
        const glyphIndex = placed.length;
        placed.push({ unit: g.variant.unit, variantId: g.variant.id, line: li, fallback: g.fallback, x, y: baselineY + drift });
        const transformed = g.variant.strokes.map((st) => st.map((p) => apply(m, p)));
        const entry = g.variant.entry ? apply(m, g.variant.entry) : null;
        // Connect to the previous glyph's last stroke when both sides declare join points and are close.
        if (prevExit && entry && transformed.length && strokes.length && gi > 0 && Math.hypot(entry[0] - prevExit[0], entry[1] - prevExit[1]) <= connectDist) {
          const prev = strokes[strokes.length - 1]!;
          const first = transformed.shift()!;
          prev.push(...first);
        }
        for (const st of transformed) {
          if (st.length === 0) continue;
          strokes.push(st);
          strokeGlyph.push(glyphIndex);
        }
        prevExit = g.variant.exit ? apply(m, g.variant.exit) : null;
        x += g.variant.advance * s + (gi < word.glyphs.length - 1 ? baseLetterGap + g.spacingJitter : 0);
      });
    }
    maxRight = Math.max(maxRight, x);
  });
  const height = baselineY + provider.metrics.descender * k;
  return {
    strokes,
    strokeGlyph,
    glyphs: placed,
    width: opts.width > 0 ? opts.width : maxRight,
    height,
    lineCount: lines.length,
    missing: [...missing],
    fallbackUsed: [...fallbackUsed],
    overflow,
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
  const toVariant = (s: HandwritingSample): GlyphVariant => {
    const v: GlyphVariant = {
      id: s.id,
      unit: s.grapheme.normalize('NFC'),
      strokes: s.strokes.map((st) => st.points.map((p) => [p[0], p[1]] as Vec2)),
      advance: s.advance,
      position: s.position,
      weight: s.weight,
      exact: s.source.exact,
    };
    if (s.entry) v.entry = s.entry;
    if (s.exit) v.exit = s.exit;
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
  return {
    id: style.id,
    kind: 'handwriting',
    metrics: {
      xHeight: m.xHeight,
      ascender: m.ascender,
      descender: m.descender,
      lineHeight: m.lineHeight,
      wordSpacing: m.wordSpacing,
      letterSpacing: m.letterSpacing,
    },
    maxUnitLength: Math.min(maxLen, 12),
    variants: (unit) => byUnit.get(unit) ?? [],
  };
}
