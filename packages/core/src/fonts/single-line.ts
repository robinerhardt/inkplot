// SPDX-License-Identifier: AGPL-3.0-only
import type { Vec2 } from '../geometry/index.js';

/** A single-stroke (open path) font. Units are arbitrary; `metrics` define the scale. y points down. */
export interface SingleLineFont {
  format: 'inkplot-single-line-font';
  version: 1;
  id: string;
  name: string;
  attribution: string;
  /** `cellSize`: square cell of fonts for kanji and kana (see ProviderMetrics.cellSize). */
  metrics: { baseline: number; xHeight: number; capHeight: number; ascender: number; descender: number; cellSize?: number };
  glyphs: Record<string, { advance: number; strokes: number[][][] }>;
}

export interface SingleLineGlyph {
  advance: number;
  strokes: Vec2[][];
}

const DIACRITIC_BASES: Record<string, { base: string; mark: 'diaeresis' }> = {
  ä: { base: 'a', mark: 'diaeresis' },
  ö: { base: 'o', mark: 'diaeresis' },
  ü: { base: 'u', mark: 'diaeresis' },
  Ä: { base: 'A', mark: 'diaeresis' },
  Ö: { base: 'O', mark: 'diaeresis' },
  Ü: { base: 'U', mark: 'diaeresis' },
};

/**
 * Look up a glyph, synthesising German umlauts from base letter + diaeresis and ß
 * from strokes when the font lacks them. Returns null when unavailable.
 */
export function getSingleLineGlyph(font: SingleLineFont, ch: string): SingleLineGlyph | null {
  const g = font.glyphs[ch];
  if (g) return { advance: g.advance, strokes: g.strokes.map((s) => s.map((p) => [p[0]!, p[1]!] as Vec2)) };
  const nfc = ch.normalize('NFC');
  const d = DIACRITIC_BASES[nfc];
  if (d) {
    const base = getSingleLineGlyph(font, d.base);
    if (!base) return null;
    const m = font.metrics;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    for (const s of base.strokes)
      for (const p of s) {
        minX = Math.min(minX, p[0]);
        maxX = Math.max(maxX, p[0]);
        minY = Math.min(minY, p[1]);
      }
    const cx = (minX + maxX) / 2;
    const gap = m.xHeight * 0.18;
    const dotY = minY - m.xHeight * 0.22;
    const r = m.xHeight * 0.05;
    const dot = (x: number): Vec2[] => [
      [x - r, dotY],
      [x + r, dotY],
    ];
    return { advance: base.advance, strokes: [...base.strokes, dot(cx - gap), dot(cx + gap)] };
  }
  if (nfc === 'ß') {
    // Constructed sharp s in font units, based on the font's own metrics.
    const m = font.metrics;
    const b = m.baseline;
    const top = b - m.ascender * 0.95;
    const w = m.xHeight * 0.75;
    const x0 = m.xHeight * 0.15;
    const stroke: Vec2[] = [
      [x0, b + m.descender * 0.3],
      [x0, top + w * 0.5],
      [x0 + w * 0.15, top + w * 0.12],
      [x0 + w * 0.45, top],
      [x0 + w * 0.78, top + w * 0.15],
      [x0 + w * 0.85, top + w * 0.5],
      [x0 + w * 0.6, top + w * 0.85],
      [x0 + w * 0.35, top + w * 1.0],
      [x0 + w * 0.75, top + w * 1.2],
      [x0 + w * 1.0, top + w * 1.6],
      [x0 + w * 0.98, b - w * 0.35],
      [x0 + w * 0.75, b - w * 0.05],
      [x0 + w * 0.45, b],
      [x0 + w * 0.25, b - w * 0.12],
    ];
    return { advance: x0 * 2 + w * 1.1, strokes: [stroke] };
  }
  const big = SMALL_KANA_BASE[nfc];
  if (big && font.metrics.cellSize) {
    // Small kana: the full-size kana at 70 %, kept on the line and slightly left, as in print.
    const base = getSingleLineGlyph(font, big);
    if (!base) return null;
    const ax = base.advance * 0.42;
    const ay = font.metrics.baseline + font.metrics.cellSize * 0.04;
    return { advance: base.advance, strokes: base.strokes.map((s) => s.map((p) => [ax + (p[0] - ax) * 0.7, ay + (p[1] - ay) * 0.7] as Vec2)) };
  }
  return null;
}

/** Small kana and the full-size kana they are made from in fonts that lack them. */
const SMALL_KANA_BASE: Record<string, string> = Object.fromEntries(
  [...'ぁあぃいぅうぇえぉおっつゃやゅゆょよゎわゕかゖけァアィイゥウェエォオッツャヤュユョヨヮワヵカヶケ'].flatMap((c, i, all) => (i % 2 === 0 ? [[c, all[i + 1]!]] : [])),
);
