// SPDX-License-Identifier: AGPL-3.0-only
// Synthetic handwriting samples for tests: simple stroke shapes, nobody's handwriting.
import { segmentGraphemes, type HandwritingSample, type HandwritingStyle, type SamplePoint } from '../../src/index.js';

export const XH = 3; // style x-height (units = mm at capture size)

let counter = 0;
export function smp(grapheme: string, strokes: SamplePoint[][], extra: Partial<HandwritingSample> = {}): HandwritingSample {
  const xs = strokes.flat().map((p) => p[0]);
  const first = strokes[0]![0]!;
  const lastStroke = strokes[strokes.length - 1]!;
  const last = lastStroke[lastStroke.length - 1]!;
  return {
    id: `smp_t${++counter}`,
    grapheme,
    kind: segmentGraphemes(grapheme).length > 1 ? 'ligature' : 'glyph',
    strokes: strokes.map((points) => ({ points })),
    advance: Math.max(...xs) - Math.min(...xs),
    entry: [first[0], first[1]],
    exit: [last[0], last[1]],
    position: 'any',
    weight: 1,
    source: { type: 'capture', exact: true },
    createdAt: '2026-01-01T00:00:00.000Z',
    ...extra,
  };
}

/** Cursive-like letter: lead-in rising from the baseline, body, lead-out rising to the right. */
export function cursive(g: string, v = 0, extra: Partial<HandwritingSample> = {}): HandwritingSample {
  const w = 3.5;
  const t = (i: number) => i * 16;
  const pts: SamplePoint[] = [
    [0, 0, t(0), 0.4],
    [0.25 * w, -1.5, t(1), 0.5],
    [0.5 * w, -3 - v * 0.05, t(2), 0.6],
    [0.6 * w, -1.5, t(3), 0.6],
    [0.75 * w, -0.2, t(4), 0.5],
    [w, -0.9, t(5), 0.3],
  ];
  return smp(g, [pts], extra);
}

/** Print-like letter: starts with a downstroke and ends on one. */
export function print(g: string, v = 0): HandwritingSample {
  const w = 2.6 + v * 0.05;
  return smp(g, [
    [[0, -3], [0, 0]],
    [[0, -2], [w / 2, -3], [w, -2], [w, 0]],
  ]);
}

/** Square cell character: `n` short strokes inside a 6.3-unit cell (baseline at the cell's 88 %). */
export function cellGlyph(g: string, n: number, v = 0, extra: Partial<HandwritingSample> = {}): HandwritingSample {
  const c = 6.3;
  const strokes: SamplePoint[][] = [];
  for (let i = 0; i < n; i++) {
    const y = -c * 0.8 + (i / Math.max(1, n - 1)) * c * 0.7;
    strokes.push([[c * 0.15, y + v * 0.02], [c * 0.85, y]]);
  }
  const s = smp(g, strokes, extra);
  s.advance = c;
  return s;
}

export function style(samples: HandwritingSample[]): HandwritingStyle {
  return {
    id: 'style_nat',
    name: 'Synthetic',
    metrics: { xHeight: XH, capHeight: 4.5, ascender: 5, descender: 2, wordSpacing: 2, letterSpacing: 0.3, lineHeight: 9, cellSize: 6.3 },
    samples,
  };
}
