// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import {
  applySegmentation,
  autoSegment,
  BUILTIN_COLLECTIONS,
  builtinCollection,
  captureTarget,
  cellSegmentation,
  createProfile,
  JINMEIYO_KANJI,
  JOYO_KANJI,
  KANJI_BY_GRADE,
  KANJI_SECONDARY,
  kanjiGrade,
  makeCustomCollection,
  normalizeCapture,
  qualityReport,
  samplesFromSegments,
  suggestCaptures,
  suggestPhrases,
  textUsage,
  typicalWidth,
  validateProfile,
  writtenGraphemes,
  type RawStroke,
} from '../src/index.js';
import { cellGlyph, print, smp, style, XH } from './helpers/synthetic-handwriting.js';

describe('character collections', () => {
  it('has complete kana sets and the kanji lists with their published sizes', () => {
    expect(builtinCollection('hiragana')!.chars).toHaveLength(81);
    expect(builtinCollection('katakana')!.chars).toHaveLength(84);
    expect(builtinCollection('katakana')!.chars).toContain('ヴ');
    expect(KANJI_BY_GRADE.map((s) => [...s].length)).toEqual([80, 160, 200, 202, 193, 191]);
    expect([...JOYO_KANJI]).toHaveLength(2136);
    expect([...KANJI_BY_GRADE.join(''), ...KANJI_SECONDARY].sort()).toEqual([...JOYO_KANJI].sort());
    expect([...JINMEIYO_KANJI].some((c) => JOYO_KANJI.includes(c))).toBe(false);
    for (const c of BUILTIN_COLLECTIONS) expect(new Set(c.chars).size, c.id).toBe(c.chars.length);
    expect(kanjiGrade('一')).toBe(1);
    expect(kanjiGrade('愛')).toBe(4);
    expect(kanjiGrade('亜')).toBeNull();
  });

  it('counts the characters a text uses, without spaces and furigana notation', () => {
    expect([...textUsage('漢字《かんじ》 a a\n｜東京《とうきょう》')]).toEqual([
      ['漢', 1], ['字', 1], ['か', 1], ['ん', 1], ['じ', 1], ['a', 2], ['東', 1], ['京', 1], ['と', 1], ['う', 2], ['き', 1], ['ょ', 1],
    ]);
    const c = makeCustomCollection('col_a', '  Names ', 'Lena Lüdtke 山田');
    expect(c).toEqual({ id: 'col_a', name: 'Names', chars: [...'Lenaüdtk山田'] });
  });

  it('keeps custom collections in a valid profile and refuses broken ones', () => {
    const p = { ...createProfile('Test', { confirmed: true }), collections: [makeCustomCollection('col_a', 'Names', 'ab')] };
    expect(validateProfile(JSON.parse(JSON.stringify(p))).collections![0]!.chars).toEqual(['a', 'b']);
    expect(() => validateProfile({ ...p, collections: [{ id: 'col_a', name: 'x', chars: 'ab' }] })).toThrow(/chars/);
  });
});

describe('training suggestions', () => {
  const st = style([
    ...Array.from({ length: 12 }, () => print('a')),
    smp('b', [[[0, -3], [0, 0]]], { source: { type: 'pdf-vector', exact: false } }),
    cellGlyph('か', 3),
  ]);

  it('sets targets by character and use', () => {
    expect([captureTarget('e'), captureTarget('漢'), captureTarget('の'), captureTarget('ア'), captureTarget('!')]).toEqual([12, 3, 8, 4, 5]);
    expect(captureTarget('漢', 60)).toBe(12);
    expect(captureTarget('漢', 12)).toBe(4);
  });

  it('puts missing characters first, then composed, approximate and too few', () => {
    const s = suggestCaptures(st, { text: 'a b c、c が か' });
    expect(s.map((x) => [x.grapheme, x.reason])).toEqual([
      ['c', 'missing'],
      ['、', 'missing'],
      ['が', 'composed'],
      ['b', 'approximate'],
      ['か', 'few'],
    ]);
    expect(s[0]).toMatchObject({ uses: 2, count: 0 });
    expect(suggestCaptures(st, { chars: ['a', 'ａ', 'z'] }).map((x) => x.grapheme)).toEqual(['z']);
    expect(suggestCaptures(st, { chars: builtinCollection('hiragana')!.chars }, 3)).toHaveLength(3);
  });

  it('flags a sample far from the other samples of its character', () => {
    const odd = smp('n', [[[0, 0], [9, -9]]]);
    const st2 = style([print('n'), print('n', 1), print('n', 2), print('n', 3), odd]);
    const q = qualityReport(st2);
    expect(q.outliers.map((o) => o.id)).toEqual([odd.id]);
    expect(q.warnings).toContain('outliers');
    expect(q.graphemes[0]!.spread).toBeGreaterThan(0);
    expect(q.graphemes[0]!.target).toBe(12);
    expect(qualityReport(style([print('n'), print('n', 1), print('n', 2)])).outliers).toEqual([]);
  });

  it('proposes short phrases from the text that cover what is missing', () => {
    const text = 'aaa bab zebra zoo. おはようございます。かかか';
    // Dense in missing characters first; the long Japanese run is halved, not cut after eight.
    expect(suggestPhrases(st, text, 3)).toEqual(['おはようご', 'ざいます', 'zebra']);
    // か is captured once already, so the two kanji weigh more than the reading.
    expect(suggestPhrases(st, '漢字《かんじ》', 5)).toEqual(['漢字', 'かんじ']);
    expect(suggestPhrases(style([print('a')]), 'a a a', 3)).toEqual(['a']);
  });
});

/** A print letter of width w (x-heights) at x0, as raw strokes in units where x-height = 10. */
const U = 10;
function blob(x0: number, w: number, t0: number): number[][][] {
  const x1 = x0 + w * U;
  return [
    [[x0, 0, t0], [x0, -U, t0 + 10]],
    [[x0, -U * 0.6, t0 + 20], [(x0 + x1) / 2, -U, t0 + 30], [x1, -U * 0.6, t0 + 40], [x1, 0, t0 + 50]],
  ];
}
/** A line of blobs for `text` with gaps (x-heights) between letters and wider ones at spaces. */
function written(text: string, gap = 0.3, space = 1.2) {
  const strokes: number[][][] = [];
  const edges: [number, number][] = [];
  let x = 0;
  let t = 0;
  for (const g of [...text]) {
    if (g === ' ') {
      x += (space - gap) * U;
      continue;
    }
    const w = typicalWidth(g);
    strokes.push(...blob(x, w, t));
    edges.push([x, x + w * U]);
    x += (w + gap) * U;
    t += 100;
  }
  return { strokes, edges };
}

describe('assisted segmentation', () => {
  it('cuts printed words in the gaps between letters', () => {
    const { strokes, edges } = written('Hallo Welt');
    const seg = autoSegment(strokes, 'Hallo Welt', { xHeight: U });
    expect(seg.graphemes).toEqual([...'HalloWelt']);
    for (let j = 1; j < edges.length; j++) {
      expect(seg.bounds[j]).toBeGreaterThan(edges[j - 1]![1]);
      expect(seg.bounds[j]).toBeLessThan(edges[j]![0]);
    }
    const parts = applySegmentation(strokes, seg);
    expect(parts.map((p) => p.strokes.length)).toEqual(Array(9).fill(2));
    expect(parts.every((p) => !p.cutStart && !p.cutEnd)).toBe(true);
    expect(parts[4]!.context).toEqual({ before: 'l' });
    expect(parts[5]!.context).toEqual({ after: 'e' });
  });

  it('finds word spaces even when letters inside a word are far apart', () => {
    const { strokes, edges } = written('ab cd', 0.6, 1.6);
    const seg = autoSegment(strokes, 'ab cd', { xHeight: U });
    expect(seg.bounds[2]).toBeGreaterThan(edges[1]![1]);
    expect(seg.bounds[2]).toBeLessThan(edges[2]![0]);
  });

  it('cuts the joining stroke of cursive writing and keeps the pieces continuous', () => {
    // "uuu" in one stroke: each u is a dip from the x-height to the baseline and up again.
    const pts: number[][] = [];
    for (let i = 0; i <= 90; i++) {
      const x = (i / 90) * 3 * U;
      pts.push([x, -U * (0.5 + 0.5 * Math.cos(((x / U) * 2 * Math.PI))), i * 5]);
    }
    const seg = autoSegment([pts], 'uuu', { xHeight: U });
    expect(seg.bounds[1]).toBeCloseTo(U, -0.5);
    expect(seg.bounds[2]).toBeCloseTo(2 * U, -0.5);
    const parts = applySegmentation([pts], seg);
    expect(parts.map((p) => [p.cutStart, p.cutEnd])).toEqual([[false, true], [true, true], [true, false]]);
    for (let i = 0; i < 2; i++) {
      const end = parts[i]!.strokes.at(-1)!.at(-1)!;
      const start = parts[i + 1]!.strokes[0]![0]!;
      expect(end).toEqual(start);
      expect(end[0]).toBeCloseTo(seg.bounds[i + 1]!, 9);
    }
    // Timing is interpolated at the cut.
    expect(parts[1]!.strokes[0]![0]![2]).toBeGreaterThan(0);
  });

  it('gives an i-dot written last to its letter, and follows corrections by hand', () => {
    const strokes: number[][][] = [
      [[0, 0], [0, -U]],
      [[8, 0], [8, -1.6 * U]],
      [[0.3, -1.5 * U]],
    ];
    const seg = autoSegment(strokes, 'il', { xHeight: U });
    expect(applySegmentation(strokes, seg).map((p) => p.sources)).toEqual([[0, 2], [1]]);
    expect(applySegmentation(strokes, { ...seg, assigned: { 2: 1 } }).map((p) => p.sources)).toEqual([[0], [1, 2]]);
  });

  it('never cuts strokes written in cells', () => {
    const strokes: number[][][] = [
      [[2, 2], [8, 8]],
      [[8, 5], [14, 5]], // mostly in the second cell
      [[12, 2], [18, 8]],
    ];
    const seg = cellSegmentation('あい', [[0, 10], [10, 20]]);
    expect(seg.whole).toBe(true);
    expect(applySegmentation(strokes, seg).map((p) => p.sources)).toEqual([[0], [1, 2]]);
    expect(() => cellSegmentation('あいう', [[0, 10], [10, 20]])).toThrow();
  });

  it('turns segments into samples: joined letters keep their cut edges, cells their place', () => {
    const metrics = style([]).metrics;
    const pts: number[][] = [];
    for (let i = 0; i <= 60; i++) pts.push([(i / 60) * 2 * U, -U * (0.5 + 0.5 * Math.cos((i / 30) * 2 * Math.PI))]);
    const seg = autoSegment([pts], 'uu', { xHeight: U });
    const parts = applySegmentation([pts], seg);
    const { samples } = samplesFromSegments(parts, seg, { baselineY: 0, xHeightPx: U }, metrics, { type: 'capture', exact: true });
    const k = XH / U;
    expect(samples[0]!.advance).toBeCloseTo((seg.bounds[1]! - seg.bounds[0]!) * k, 3);
    expect(samples[1]!.strokes[0]!.points[0]![0]).toBe(0);
    expect(samples[0]!.context).toEqual({ after: 'u' });

    const cells = [{ left: 0, top: 0, size: 20 }, { left: 20, top: 0, size: 20 }, { left: 40, top: 0, size: 20 }];
    const cellStrokes: number[][][] = [[[10, 10]], [[30, 2], [30, 18]]];
    const cs = cellSegmentation('あいう', cells.map((c) => [c.left, c.left + c.size] as [number, number]));
    const out = samplesFromSegments(applySegmentation(cellStrokes, cs), cs, { cells }, metrics, { type: 'capture', exact: true });
    expect(out.empty).toEqual(['う']);
    expect(out.samples.map((s) => s.grapheme)).toEqual(['あ', 'い']);
    const C = metrics.cellSize!;
    expect(out.samples[0]!.strokes[0]!.points[0]!.slice(0, 2)).toEqual([C / 2, -0.38 * C]);
    expect(out.samples[1]!.advance).toBeCloseTo(C, 3);
  });

  it('puts kana written on a line into cells of the line’s pitch', () => {
    // Two kanji-sized blobs 20 units apart on a line, and a small っ low in between.
    const strokes: RawStroke[] = [
      [[0, -18], [16, -2]],
      [[22, -12], [26, -6]],
      [[30, -18], [46, -2]],
    ];
    const seg = autoSegment(strokes, 'あっい', { xHeight: 9 });
    const parts = applySegmentation(strokes, seg);
    expect(parts.map((p) => p.sources)).toEqual([[0], [1], [2]]);
    const { samples } = samplesFromSegments(parts, seg, { baselineY: 0, xHeightPx: 9 }, style([]).metrics, { type: 'capture', exact: true });
    const C = style([]).metrics.cellSize!;
    expect(samples.every((s) => Math.abs(s.advance - C) < 1e-3)).toBe(true);
    // Big kana centred in their cells; っ lower than the cell centre.
    const cy = (s: (typeof samples)[number]) => s.strokes.flatMap((st) => st.points.map((p) => p[1])).reduce((a, b) => a + b) / s.strokes.flatMap((st) => st.points).length;
    expect(cy(samples[0]!)).toBeCloseTo(-0.38 * C, 3);
    expect(cy(samples[1]!)).toBeGreaterThan(-0.38 * C);
  });

  it('lists written characters with their word neighbours', () => {
    expect(writtenGraphemes('ab  c')).toEqual({
      graphemes: ['a', 'b', 'c'],
      context: [{ after: 'b' }, { before: 'a' }, {}],
      spaceBefore: [false, false, true],
    });
  });

  it('keeps a character’s place in a capture cell', () => {
    const metrics = style([]).metrics;
    const s = normalizeCapture([[[150, 150], [160, 190]]], { cell: { left: 100, top: 100, size: 100 } }, metrics, '十');
    const C = metrics.cellSize!;
    expect(s.strokes[0]!.points[0]!.slice(0, 2)).toEqual([0.5 * C, Math.round(-0.38 * C * 1000) / 1000]);
    expect(s.advance).toBeCloseTo(C, 3);
  });
});
