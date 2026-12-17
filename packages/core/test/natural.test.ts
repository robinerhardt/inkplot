// SPDX-License-Identifier: AGPL-3.0-only
// Natural handwriting engine: variation limits, context-aware choice, joins, substitutes,
// kinsoku line breaking and captured timing. All samples are synthetic.
import { describe, expect, it } from 'vitest';
import {
  BUILTIN_FONTS,
  CELL_LIMITS,
  cellDamping,
  createRng,
  detectJoins,
  handwritingProvider,
  layoutText,
  NO_LINE_END,
  NO_LINE_START,
  segmentGraphemes,
  singleLineProvider,
  textGraphemes,
  VARIATION_LIMITS,
  VariationModel,
  type HandwritingSample,
  type HandwritingStyle,
  type SamplePoint,
} from '../src/index.js';

const XH = 3; // style x-height (units = mm at capture size)

let counter = 0;
function smp(grapheme: string, strokes: SamplePoint[][], extra: Partial<HandwritingSample> = {}): HandwritingSample {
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
function cursive(g: string, v = 0, extra: Partial<HandwritingSample> = {}): HandwritingSample {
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
function print(g: string, v = 0): HandwritingSample {
  const w = 2.6 + v * 0.05;
  return smp(g, [
    [[0, -3], [0, 0]],
    [[0, -2], [w / 2, -3], [w, -2], [w, 0]],
  ]);
}

/** Square cell character: `n` short strokes inside a 6.3-unit cell (baseline at the cell's 88 %). */
function cellGlyph(g: string, n: number, v = 0, extra: Partial<HandwritingSample> = {}): HandwritingSample {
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

function style(samples: HandwritingSample[]): HandwritingStyle {
  return {
    id: 'style_nat',
    name: 'Synthetic',
    metrics: { xHeight: XH, capHeight: 4.5, ascender: 5, descender: 2, wordSpacing: 2, letterSpacing: 0.3, lineHeight: 9, cellSize: 6.3 },
    samples,
  };
}

const latin = style([...'abcdefghijklmnopqrstuvwxyz'].flatMap((g) => [0, 1, 2, 3].map((v) => print(g, v))));
const latinP = handwritingProvider(latin);

describe('variation limits and determinism', () => {
  it('"exact" ignores the seed and always uses the same variant for a character', () => {
    const a = layoutText('banana bandana', latinP, { xHeight: 3, width: 0, preset: 'exact', seed: 1 });
    const b = layoutText('banana bandana', latinP, { xHeight: 3, width: 0, preset: 'exact', seed: 987654 });
    expect(b.strokes).toEqual(a.strokes);
    const ids = new Map<string, Set<string>>();
    for (const g of a.glyphs) ids.set(g.unit, (ids.get(g.unit) ?? new Set()).add(g.variantId));
    for (const set of ids.values()) expect(set.size).toBe(1);
  });

  it('keeps variant choices independent of the intensity', () => {
    const lo = layoutText('the quick brown fox', latinP, { xHeight: 3, width: 0, preset: 'natural', intensity: 0.2, seed: 42 });
    const hi = layoutText('the quick brown fox', latinP, { xHeight: 3, width: 0, preset: 'varied', intensity: 2, seed: 42 });
    expect(hi.glyphs.map((g) => g.variantId)).toEqual(lo.glyphs.map((g) => g.variantId));
  });

  it('stays within the legibility limits at maximum intensity', () => {
    const text = 'handwriting stays legible even at the highest variation setting';
    for (let seed = 1; seed <= 40; seed++) {
      const r = layoutText(text, latinP, { xHeight: 3, width: 70, preset: 'varied', intensity: 2, seed });
      for (const s of r.strokes) for (const p of s) expect(Number.isFinite(p[0]) && Number.isFinite(p[1])).toBe(true);
      // Baseline offsets per line stay inside the limit (plus the clamped line slope over 70 mm).
      const slopeAllowance = Math.tan((VARIATION_LIMITS.lineSlope * Math.PI) / 180) * 70;
      const byLine = new Map<number, number[]>();
      for (const g of r.glyphs) byLine.set(g.line, [...(byLine.get(g.line) ?? []), g.y]);
      for (const ys of byLine.values()) expect(Math.max(...ys) - Math.min(...ys)).toBeLessThanOrEqual(2 * VARIATION_LIMITS.baseline * 3 + slopeAllowance + 1e-9);
      // Ink stays near the box: at most a fraction of an x-height of protrusion from rotation and slant.
      for (const s of r.strokes) for (const p of s) expect(p[0]).toBeLessThanOrEqual(70 + 0.6 * 3);
    }
  });

  it('never lets jitter push a glyph into its neighbour', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const r = layoutText('minimum', latinP, { xHeight: 3, width: 0, preset: 'varied', intensity: 2, seed });
      const boxes = r.glyphs.map((_, gi) => {
        const xs = r.strokes.filter((_, si) => r.strokeGlyph[si] === gi).flat().map((p) => p[0]);
        return { min: Math.min(...xs), max: Math.max(...xs) };
      });
      for (let i = 1; i < boxes.length; i++) expect(boxes[i]!.min).toBeGreaterThanOrEqual(boxes[i - 1]!.max + 0.03 * 3 - 1e-9);
    }
  });

  it('clamps every per-glyph value at maximum intensity', () => {
    const root = createRng(7);
    const model = new VariationModel('varied', 2, { line: root.fork('l'), word: root.fork('w'), glyph: root.fork('g'), drift: root.fork('d') });
    for (let i = 0; i < 2000; i++) {
      const word = model.word();
      const cell = i % 2 === 0;
      const lim = cell ? CELL_LIMITS : VARIATION_LIMITS;
      const g = model.glyph(word, cell, cell ? cellDamping(12) : 1);
      expect(Math.abs(g.scale - 1)).toBeLessThanOrEqual(lim.scale + 1e-12);
      expect(Math.abs(g.rotation)).toBeLessThanOrEqual(lim.rotation);
      expect(Math.abs(g.slant)).toBeLessThanOrEqual(lim.slant);
      expect(Math.abs(model.baselineStep(cell))).toBeLessThanOrEqual(lim.baseline);
      expect(word.gap).toBeGreaterThanOrEqual(VARIATION_LIMITS.wordGap[0]);
      expect(word.gap).toBeLessThanOrEqual(VARIATION_LIMITS.wordGap[1]);
      const line = model.line();
      expect(Math.abs(line.slope)).toBeLessThanOrEqual(VARIATION_LIMITS.lineSlope);
      expect(line.indent).toBeLessThanOrEqual(VARIATION_LIMITS.lineIndent);
    }
  });
});

describe('context-aware choice', () => {
  it('prefers variants captured with the same neighbours', () => {
    const ctx = print('n', 9);
    ctx.context = { before: 'a', after: 'd' };
    const p = handwritingProvider(style([...latin.samples, ctx]));
    let inContext = 0;
    let outOfContext = 0;
    for (let seed = 1; seed <= 200; seed++) {
      if (layoutText('and', p, { xHeight: 3, width: 0, seed }).glyphs[1]!.variantId === ctx.id) inContext++;
      if (layoutText('one', p, { xHeight: 3, width: 0, seed }).glyphs[1]!.variantId === ctx.id) outOfContext++;
    }
    // 5 variants: without context the captured one would win about 1 in 5 times.
    expect(inContext / 200).toBeGreaterThan(0.45);
    expect(outOfContext / 200).toBeLessThan(0.3);
  });
});

describe('joins', () => {
  it('detects lead-in and lead-out strokes but not print downstrokes', () => {
    const c = cursive('a');
    const pts = c.strokes.map((s) => s.points.map((q) => [q[0], q[1]] as [number, number]));
    expect(detectJoins(pts, c.advance, XH)).toEqual({ entry: true, exit: true });
    const pr = print('n');
    const pp = pr.strokes.map((s) => s.points.map((q) => [q[0], q[1]] as [number, number]));
    expect(detectJoins(pp, pr.advance, XH)).toEqual({ entry: false, exit: false });
  });

  it('connects cursive letters with captured ink and keeps the bridge short', () => {
    const p = handwritingProvider(style([...'mine'].flatMap((g) => [0, 1, 2].map((v) => cursive(g, v)))));
    const r = layoutText('mine mine', p, { xHeight: 3, width: 0, preset: 'natural', seed: 5, connect: true });
    expect(r.strokes).toHaveLength(2); // one continuous stroke per word
    expect(r.glyphs.filter((g) => g.joined)).toHaveLength(6);
    // Every point-to-point step inside a stroke stays short: no long synthetic connectors.
    for (const s of r.strokes)
      for (let i = 1; i < s.length; i++) expect(Math.hypot(s[i]![0] - s[i - 1]![0], s[i]![1] - s[i - 1]![1])).toBeLessThan(2.2);
  });

  it('honours manual corrections and never joins across a missing character', () => {
    const noJoin = cursive('i', 0, { joins: { entry: false } });
    const p = handwritingProvider(style([cursive('m'), noJoin, cursive('n')]));
    expect(layoutText('mi', p, { xHeight: 3, width: 0, preset: 'exact', connect: true }).strokes).toHaveLength(2);
    const r = layoutText('mQn', p, { xHeight: 3, width: 0, preset: 'exact', connect: true });
    expect(r.missing).toEqual(['Q']);
    expect(r.strokes).toHaveLength(2);
  });
});

describe('substitutes and reporting', () => {
  const marks = style([print('a'), print('u'), print('e'), cellGlyph('か', 3), cellGlyph('は', 4)]);

  it('composes umlauts and accents from the captured base letter and reports them', () => {
    const r = layoutText('äé', handwritingProvider(marks), { xHeight: 3, width: 0, preset: 'exact' });
    expect(r.glyphs.map((g) => g.resolution)).toEqual(['composed', 'composed']);
    expect(r.composed).toEqual(['ä', 'é']);
    expect(r.issues.find((i) => i.grapheme === 'ä')).toMatchObject({ resolution: 'composed', count: 1, approximate: true });
    // Two dots above the a: the composed glyph has the base strokes plus two marks.
    expect(r.strokes).toHaveLength(2 + 2 + 2 + 1);
  });

  it('uses a captured mark instead of a synthetic one', () => {
    const dak = smp('゛', [[[0, 0], [0.4, 0.8]], [[0.7, -0.1], [1.1, 0.7]]]);
    const r = layoutText('が', handwritingProvider(style([...marks.samples, dak])), { xHeight: 3, width: 0, preset: 'exact' });
    expect(r.glyphs[0]!.variantId).toContain(dak.id);
    expect(r.issues[0]).toMatchObject({ grapheme: 'が', resolution: 'composed' });
    expect(r.issues[0]!.approximate).toBeUndefined();
  });

  it('treats full-width and ASCII forms as the same character and says so', () => {
    const r = layoutText('ＡＢ', handwritingProvider(style([print('A'), print('B')])), { xHeight: 3, width: 0 });
    expect(r.glyphs.map((g) => g.resolution)).toEqual(['equivalent', 'equivalent']);
    expect(r.issues.map((i) => i.resolution)).toEqual(['equivalent', 'equivalent']);
    const q = layoutText('it’s – “ok”', handwritingProvider(style([...'itsok\'-"'].map((g) => print(g)))), { xHeight: 3, width: 0 });
    expect(q.missing).toEqual([]);
    expect(q.issues.map((i) => i.grapheme).sort()).toEqual(['–', '’', '“', '”'].sort());
  });

  it('counts missing characters with their positions; fallback glyphs are flagged', () => {
    const r = layoutText('aQbQ', latinP, { xHeight: 3, width: 0 });
    expect(r.issues).toEqual([{ grapheme: 'Q', resolution: 'missing', count: 2, positions: [1, 3] }]);
    const fb = layoutText('aQbQ', latinP, { xHeight: 3, width: 0, fallback: singleLineProvider(BUILTIN_FONTS.hersheySans!) });
    expect(fb.missing).toEqual([]);
    expect(fb.fallbackUsed).toEqual(['Q']);
    expect(fb.glyphs.filter((g) => g.fallback).map((g) => g.index)).toEqual([1, 3]);
  });

  it('indexes positions by grapheme, also with CRLF and combining characters', () => {
    const text = 'a\r\nQ̈Q';
    const r = layoutText(text, latinP, { xHeight: 3, width: 0 });
    const gs = textGraphemes(text);
    for (const it of r.issues) for (const pos of it.positions) expect(gs[pos]).toBe(it.grapheme);
  });
});

describe('Japanese text in cells', () => {
  const kana = [...'あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわをんっゃゅょ'];
  const jp = handwritingProvider(style([...kana.map((g, i) => cellGlyph(g, 2 + (i % 3))), cellGlyph('。', 1), cellGlyph('、', 1), cellGlyph('「', 1), cellGlyph('」', 1), cellGlyph('日', 4), cellGlyph('本', 5), cellGlyph('語', 14)]));
  const text = 'きょうは「にほんご」のれんしゅうをしました。あしたも、がんばります。';

  it('breaks lines between characters but never against kinsoku rules', () => {
    for (let w = 20; w <= 60; w += 1.7) {
      const r = layoutText(text, jp, { xHeight: 3, width: w, preset: 'exact' });
      const lines = new Map<number, string[]>();
      for (const g of r.glyphs) lines.set(g.line, [...(lines.get(g.line) ?? []), g.unit]);
      for (const [li, units] of lines) {
        if (li > 0) expect(NO_LINE_START.has(units[0]!)).toBe(false);
        if (li < lines.size - 1) expect(NO_LINE_END.has(units[units.length - 1]!)).toBe(false);
      }
    }
  });

  it('lets 、 and 。 hang past the line end instead of moving characters', () => {
    const cell = 6.3; // style units = mm at x-height 3
    const r = layoutText('あいう。', jp, { xHeight: 3, width: cell * 3 + 0.1, preset: 'exact' });
    expect(r.lineCount).toBe(1);
  });

  it('keeps Latin words whole inside Japanese text', () => {
    const p = handwritingProvider(style([...kana.map((g) => cellGlyph(g, 2)), ...[...'English'].map((g) => print(g))]));
    for (let w = 15; w <= 40; w += 2.3) {
      const r = layoutText('あいうえおEnglishかきく', p, { xHeight: 3, width: w, preset: 'exact' });
      const lineOf = r.glyphs.filter((g) => /[A-Za-z]/.test(g.unit)).map((g) => g.line);
      expect(new Set(lineOf).size).toBe(1);
    }
  });

  it('damps variation for complex kanji more than for simple kana', () => {
    const spread = (g: string) => {
      const ys: number[] = [];
      for (let seed = 1; seed <= 40; seed++) {
        const r = layoutText(g, jp, { xHeight: 3, width: 0, preset: 'varied', intensity: 2, seed });
        const pts = r.strokes.flat().map((p) => p[1]);
        ys.push(Math.max(...pts) - Math.min(...pts));
      }
      return Math.max(...ys) / Math.min(...ys);
    };
    expect(spread('語')).toBeLessThan(spread('い'));
    expect(spread('語')).toBeLessThanOrEqual(1 + 2 * CELL_LIMITS.scale + 0.05);
  });

  it('keeps an ideographic space as a full-width blank', () => {
    const a = layoutText('あい', jp, { xHeight: 3, width: 0, preset: 'exact' });
    const b = layoutText('あ　い', jp, { xHeight: 3, width: 0, preset: 'exact' });
    expect(b.glyphs[1]!.x - a.glyphs[1]!.x).toBeCloseTo(6.3, 5);
  });
});

describe('captured timing and pressure', () => {
  it('carries timing and pressure into one timeline, aligned with the points', () => {
    const p = handwritingProvider(style([...'mine'].map((g) => cursive(g))));
    for (const connect of [false, true]) {
      const r = layoutText('mine', p, { xHeight: 3, width: 0, preset: 'exact', connect });
      let last = -Infinity;
      r.strokes.forEach((s, i) => {
        const d = r.strokeData[i]!;
        expect(d.t).toHaveLength(s.length);
        expect(d.p).toHaveLength(s.length);
        for (const t of d.t!) {
          expect(t).toBeGreaterThanOrEqual(last);
          last = t;
        }
      });
    }
  });

  it('has no stroke data for fonts', () => {
    const r = layoutText('ab', singleLineProvider(BUILTIN_FONTS.hersheySans!), { xHeight: 3, width: 0 });
    expect(r.strokeData.every((d) => d === null)).toBe(true);
  });
});
