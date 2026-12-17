// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Composition of characters from a captured base glyph and a diacritic or kana voicing
 * mark (ä = a + ¨, é = e + ´, が = か + ゛, ぱ = は + ゜). Composed glyphs are always
 * reported. Marks the user captured (¨ ´ ゛ ゜ …) are preferred; otherwise a small
 * synthetic mark is drawn and the glyph is flagged as approximate.
 */
import type { Bounds, Vec2 } from '../geometry/index.js';

export type MarkPlacement = 'above' | 'below' | 'upper-right';

export interface MarkSpec {
  /** Spacing characters a user may have captured for this mark. */
  spacing: readonly string[];
  placement: MarkPlacement;
  /** Synthetic strokes centred on (0, 0); `u` = x-height (Latin) or cell size (kana), in provider units. */
  synth(u: number): Vec2[][];
}

const dot = (x: number, y: number, u: number): Vec2[] => [
  [x - 0.025 * u, y],
  [x + 0.025 * u, y + 0.01 * u],
];
const circle = (r: number): Vec2[] => Array.from({ length: 13 }, (_, i) => [r * Math.cos((i / 12) * 2 * Math.PI), r * Math.sin((i / 12) * 2 * Math.PI)] as Vec2);

export const MARKS: Record<string, MarkSpec> = {
  '̈': { spacing: ['¨'], placement: 'above', synth: (u) => [dot(-0.2 * u, 0, u), dot(0.2 * u, 0, u)] },
  '́': { spacing: ['´'], placement: 'above', synth: (u) => [[[-0.1 * u, 0.1 * u], [0.12 * u, -0.12 * u]]] },
  '̀': { spacing: ['`'], placement: 'above', synth: (u) => [[[-0.12 * u, -0.12 * u], [0.1 * u, 0.1 * u]]] },
  '̂': { spacing: ['^'], placement: 'above', synth: (u) => [[[-0.17 * u, 0.1 * u], [0, -0.1 * u], [0.17 * u, 0.1 * u]]] },
  '̃': { spacing: ['~'], placement: 'above', synth: (u) => [[[-0.22 * u, 0.04 * u], [-0.1 * u, -0.05 * u], [0.02 * u, 0.02 * u], [0.12 * u, 0.07 * u], [0.22 * u, -0.04 * u]]] },
  '̊': { spacing: ['˚'], placement: 'above', synth: (u) => [circle(0.1 * u)] },
  '̧': { spacing: ['¸'], placement: 'below', synth: (u) => [[[0, 0], [0.07 * u, 0.1 * u], [0.02 * u, 0.2 * u], [-0.09 * u, 0.22 * u]]] },
  '゙': { spacing: ['゛'], placement: 'upper-right', synth: (u) => [[[-0.11 * u, -0.07 * u], [-0.04 * u, 0.07 * u]], [[0.03 * u, -0.09 * u], [0.1 * u, 0.05 * u]]] },
  '゚': { spacing: ['゜'], placement: 'upper-right', synth: (u) => [circle(0.075 * u)] },
};

/** Split a grapheme into base + supported marks (NFD), or null if it can't be composed. */
export function decompose(g: string): { base: string; marks: string[] } | null {
  const cps = [...g.normalize('NFD')];
  if (cps.length < 2) return null;
  const marks = cps.slice(1);
  if (!marks.every((m) => MARKS[m])) return null;
  return { base: cps[0]!, marks };
}

export function strokeBounds(strokes: readonly (readonly Vec2[])[]): Bounds | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of strokes)
    for (const p of s) {
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[1] > maxY) maxY = p[1];
    }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
}

/**
 * Place mark strokes (in their own coordinates) relative to the base glyph's ink.
 * `u` is the reference size (x-height or cell), `advance` the base's advance.
 */
export function placeMark(markStrokes: Vec2[][], placement: MarkPlacement, base: Bounds, advance: number, u: number, stackAbove = 0): Vec2[][] {
  const mb = strokeBounds(markStrokes);
  if (!mb) return [];
  const mw = mb.maxX - mb.minX;
  const mh = mb.maxY - mb.minY;
  let dx: number;
  let dy: number;
  if (placement === 'above') {
    dx = (base.minX + base.maxX) / 2 - (mb.minX + mw / 2);
    dy = base.minY - 0.16 * u - stackAbove - mb.maxY;
  } else if (placement === 'below') {
    dx = (base.minX + base.maxX) / 2 - (mb.minX + mw / 2);
    dy = base.maxY + 0.04 * u - mb.minY;
  } else {
    const right = Math.max(base.maxX, advance * 0.94);
    dx = right - mb.maxX;
    dy = base.minY - mh * 0.15 - mb.minY;
  }
  return markStrokes.map((s) => s.map((p) => [p[0] + dx, p[1] + dy] as Vec2));
}
