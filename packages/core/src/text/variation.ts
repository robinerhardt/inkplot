// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Natural variation for generated handwriting.
 *
 * Variation is layered like real writing: a line drifts as a whole, a word shares its
 * size and slant, single glyphs jitter a little, and size and slant wander slowly over the
 * text. Every value is clamped to fixed limits so no intensity can make text illegible.
 */
import type { VariationPreset } from '../document/types.js';
import type { Rng } from '../random.js';

export interface VariationParams {
  /** sd of the per-glyph baseline random-walk step, in x-heights. */
  baseline: number;
  /** 0..1: how strongly the baseline walk is pulled back to the line per glyph. */
  baselineReversion: number;
  /** sd of per-glyph relative size. */
  size: number;
  /** sd of per-glyph rotation, degrees. */
  rotation: number;
  /** sd of per-glyph slant, degrees. */
  slant: number;
  /** sd of letter-spacing jitter, x-heights. */
  letterSpacing: number;
  /** sd of word-spacing jitter, relative to the word spacing. */
  wordSpacing: number;
  /** sd of line-spacing jitter, relative to the line height. */
  lineSpacing: number;
  /** sd of the line start offset, x-heights (left-aligned text only). */
  lineIndent: number;
  /** sd of the per-line baseline tilt, degrees. */
  lineSlope: number;
  /** sd of per-word relative size. */
  wordSize: number;
  /** sd of per-word baseline offset, x-heights. */
  wordBaseline: number;
  /** sd of the slow drift of size (relative) and slant (×10 degrees) per word. */
  drift: number;
}

const ZERO: VariationParams = {
  baseline: 0,
  baselineReversion: 1,
  size: 0,
  rotation: 0,
  slant: 0,
  letterSpacing: 0,
  wordSpacing: 0,
  lineSpacing: 0,
  lineIndent: 0,
  lineSlope: 0,
  wordSize: 0,
  wordBaseline: 0,
  drift: 0,
};

export const VARIATION_PRESETS: Record<VariationPreset, VariationParams> = {
  /** No variation and no random choices: the seed has no effect. */
  exact: ZERO,
  /** No geometric variation; captured variants still alternate (seeded). */
  consistent: ZERO,
  neat: { baseline: 0.012, baselineReversion: 0.3, size: 0.015, rotation: 0.5, slant: 0.4, letterSpacing: 0.03, wordSpacing: 0.05, lineSpacing: 0.01, lineIndent: 0.05, lineSlope: 0.08, wordSize: 0.01, wordBaseline: 0.01, drift: 0.004 },
  natural: { baseline: 0.022, baselineReversion: 0.2, size: 0.03, rotation: 1.0, slant: 0.8, letterSpacing: 0.06, wordSpacing: 0.12, lineSpacing: 0.025, lineIndent: 0.12, lineSlope: 0.18, wordSize: 0.02, wordBaseline: 0.025, drift: 0.008 },
  casual: { baseline: 0.035, baselineReversion: 0.15, size: 0.045, rotation: 1.6, slant: 1.4, letterSpacing: 0.1, wordSpacing: 0.18, lineSpacing: 0.04, lineIndent: 0.2, lineSlope: 0.28, wordSize: 0.03, wordBaseline: 0.04, drift: 0.012 },
  varied: { baseline: 0.05, baselineReversion: 0.1, size: 0.065, rotation: 2.4, slant: 2.2, letterSpacing: 0.15, wordSpacing: 0.25, lineSpacing: 0.06, lineIndent: 0.3, lineSlope: 0.4, wordSize: 0.045, wordBaseline: 0.06, drift: 0.018 },
};

/** Hard limits that hold at any intensity, so variation never costs legibility. */
export const VARIATION_LIMITS = {
  /** Total relative size change of one glyph (word × glyph × drift). */
  scale: 0.14,
  rotation: 5,
  slant: 7,
  /** Baseline offset of a glyph from its line, x-heights. */
  baseline: 0.3,
  lineSlope: 0.6,
  lineIndent: 0.8,
  lineSpacing: 0.12,
  /** Word gap relative to the style's word spacing. */
  wordGap: [0.6, 1.6] as const,
  /** Fraction of the style's letter gap that always remains. */
  letterGapMin: 0.3,
} as const;

/** Tighter limits for characters written in cells (kanji, kana): shape carries meaning. */
export const CELL_LIMITS = { scale: 0.08, rotation: 2.5, slant: 3, baseline: 0.12 } as const;

/**
 * Damping for cell characters by stroke count: simple kana vary like letters (0.8),
 * dense kanji barely at all (0.3).
 */
export function cellDamping(strokeCount: number): number {
  return Math.min(0.8, Math.max(0.3, 1.1 - strokeCount / 14));
}

const clamp = (v: number, lim: number) => Math.max(-lim, Math.min(lim, v));

export interface LineVariation {
  slope: number;
  indent: number;
  spacing: number;
}

export interface WordVariation {
  size: number;
  slant: number;
  baseline: number;
  gap: number;
}

export interface GlyphVariation {
  scale: number;
  rotation: number;
  slant: number;
  /** Letter-gap jitter in x-heights (to be clamped by the caller against the base gap). */
  spacing: number;
}

/** Stateful variation source; separate random streams keep each level independent. */
export class VariationModel {
  readonly params: VariationParams;
  private readonly k: number;
  private driftSize = 0;
  private driftSlant = 0;
  private walk = 0;

  constructor(
    preset: VariationPreset,
    intensity: number,
    private readonly rng: { line: Rng; word: Rng; glyph: Rng; drift: Rng },
  ) {
    this.params = VARIATION_PRESETS[preset] ?? VARIATION_PRESETS.natural;
    this.k = Math.max(0, Math.min(2, Number.isFinite(intensity) ? intensity : 1));
  }

  line(): LineVariation {
    const p = this.params;
    const r = this.rng.line;
    return {
      slope: clamp(r.normal() * p.lineSlope * this.k, VARIATION_LIMITS.lineSlope),
      indent: Math.min(VARIATION_LIMITS.lineIndent, Math.abs(r.normal()) * p.lineIndent * this.k),
      spacing: clamp(r.normal() * p.lineSpacing * this.k, VARIATION_LIMITS.lineSpacing),
    };
  }

  /** Called once per word (or per run of cell characters); also advances the slow drift. */
  word(): WordVariation {
    const p = this.params;
    const r = this.rng.word;
    const d = this.rng.drift;
    this.driftSize = clamp(this.driftSize * 0.9 + d.normal() * p.drift * this.k, VARIATION_LIMITS.scale / 2);
    this.driftSlant = clamp(this.driftSlant * 0.9 + d.normal() * p.drift * 10 * this.k, VARIATION_LIMITS.slant / 2);
    const [lo, hi] = VARIATION_LIMITS.wordGap;
    return {
      size: r.normal() * p.wordSize * this.k + this.driftSize,
      slant: r.normal() * p.slant * 0.5 * this.k + this.driftSlant,
      baseline: clamp(r.normal() * p.wordBaseline * this.k, VARIATION_LIMITS.baseline / 2),
      gap: Math.max(lo, Math.min(hi, 1 + r.normal() * p.wordSpacing * this.k)),
    };
  }

  /**
   * Per-glyph variation combined with the word's; `damping` < 1 for cell characters.
   * All values are clamped to VARIATION_LIMITS (or CELL_LIMITS when `cell`).
   */
  glyph(word: WordVariation, cell: boolean, damping = 1): GlyphVariation {
    const p = this.params;
    const r = this.rng.glyph;
    const lim = cell ? CELL_LIMITS : VARIATION_LIMITS;
    const f = this.k * damping;
    const slantFactor = cell ? 0.4 : 1;
    return {
      scale: 1 + clamp(r.normal() * p.size * f + word.size * damping, lim.scale),
      rotation: clamp(r.normal() * p.rotation * f, lim.rotation),
      slant: clamp((r.normal() * p.slant * f + word.slant * damping) * slantFactor, lim.slant),
      spacing: r.normal() * p.letterSpacing * f,
    };
  }

  /** Baseline random walk with reversion, in x-heights; clamped. */
  baselineStep(cell: boolean): number {
    const p = this.params;
    this.walk = this.walk * (1 - p.baselineReversion) + this.rng.drift.normal() * p.baseline * this.k;
    return clamp(this.walk, cell ? CELL_LIMITS.baseline : VARIATION_LIMITS.baseline);
  }

  /** Reset the baseline walk at the start of a line. */
  newLine(): void {
    this.walk = 0;
  }
}
