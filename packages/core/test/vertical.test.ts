// SPDX-License-Identifier: AGPL-3.0-only
// Japanese layout: vertical writing (縦書き), character orientation, tate-chū-yoko and
// furigana, through to plot export. All samples are synthetic.
import { describe, expect, it } from 'vitest';
import {
  BUILTIN_FONTS,
  buildProgram,
  checkProgramSafety,
  collectPlotPaths,
  createDocument,
  exportGcode,
  exportPlotSvg,
  fallbacksFor,
  getSingleLineGlyph,
  handwritingProvider,
  identityTransform,
  inspectGcode,
  layoutText,
  NO_LINE_END,
  NO_LINE_START,
  NO_RESOURCES,
  parseRuby,
  sidewinderX1Template,
  simulate,
  textGraphemes,
  validateDocument,
  verticalOrientation,
  type HandwritingSample,
  type LayoutOptions,
  type PrinterProfile,
  type TextLayout,
  type Vec2,
} from '../src/index.js';
import { cellGlyph, print, smp, style } from './helpers/synthetic-handwriting.js';

const C = 6.3; // cell size in style units = mm at x-height 3
const PITCH = 9; // the synthetic style's line height

function inCell(s: HandwritingSample): HandwritingSample {
  s.advance = C;
  return s;
}
/** 、 or 。 as written in horizontal text: small, in the lower left of the cell. */
const punct = (g: string) => inCell(smp(g, [[[0.12 * C, -0.25 * C], [0.3 * C, -0.05 * C]]]));
/** Small kana: in the lower part of the cell. */
const small = (g: string) => inCell(smp(g, [[[0.2 * C, -0.5 * C], [0.6 * C, -0.5 * C]], [[0.4 * C, -0.55 * C], [0.4 * C, -0.05 * C]]]));
/** ー: a line through the middle of the cell. */
const bar = (g: string) => inCell(smp(g, [[[0.1 * C, -0.38 * C], [0.9 * C, -0.38 * C]]]));
/** 「 sits in the right half of its cell, 」 in the left half. */
const open = (g: string) => inCell(smp(g, [[[0.9 * C, -0.85 * C], [0.55 * C, -0.85 * C], [0.55 * C, -0.1 * C]]]));
const close = (g: string) => inCell(smp(g, [[[0.45 * C, -0.65 * C], [0.45 * C, 0.1 * C], [0.1 * C, 0.1 * C]]]));

const kana = [...'あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわをん'];
const jpStyle = style([
  ...kana.map((g, i) => cellGlyph(g, 2 + (i % 3))),
  ...[...'っゃゅょ'].map(small),
  punct('、'),
  punct('。'),
  bar('ー'),
  open('「'),
  close('」'),
  ...([['日', 4], ['本', 5], ['語', 14], ['漢', 13], ['字', 6], ['月', 4], ['年', 6], ['東', 8], ['京', 8]] as const).map(([g, n]) => cellGlyph(g, n)),
  ...[...'0123456789abcdefghijklmnopqrstuvwxyz'].map((g) => print(g)),
]);
const jp = handwritingProvider(jpStyle);
const V: LayoutOptions = { xHeight: 3, width: 0, vertical: true, preset: 'exact' };
const H: LayoutOptions = { xHeight: 3, width: 0, preset: 'exact' };

function box(strokes: readonly (readonly Vec2[])[]) {
  const pts = strokes.flat();
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const b = { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
  return { ...b, w: b.maxX - b.minX, h: b.maxY - b.minY, cx: (b.minX + b.maxX) / 2, cy: (b.minY + b.maxY) / 2 };
}
const strokesOf = (r: TextLayout, glyph: number) => r.strokes.filter((_, i) => r.strokeGlyph[i] === glyph);

describe('vertical writing', () => {
  it('runs columns from top to bottom, ordered right to left from the box edge', () => {
    const r = layoutText('あいうえおかきくけ', jp, { ...V, width: 60, height: C * 3 + 0.5 });
    expect(r.lineCount).toBe(3);
    expect(r.width).toBe(60);
    expect(r.height).toBeCloseTo(C * 3 + 0.5, 9);
    r.glyphs.forEach((g, i) => {
      expect(g.line).toBe(Math.floor(i / 3));
      expect(g.x).toBeCloseTo(60 - C / 2 - g.line * PITCH, 9);
      expect(g.y).toBeCloseTo((i % 3) * C, 9);
    });
  });

  it('is as wide as its columns when the box has no width', () => {
    const r = layoutText('あい\nうえ', jp, V);
    expect(r.width).toBeCloseTo(C + PITCH, 9);
    expect(r.height).toBeCloseTo(2 * C, 9);
    expect(Math.min(...r.strokes.flat().map((p) => p[0]))).toBeGreaterThanOrEqual(0);
  });

  it('breaks columns between characters but never against kinsoku rules', () => {
    const text = 'きょうは「にほんご」のれんしゅうをしました。あしたも、がんばります。';
    for (let h = 20; h <= 60; h += 1.7) {
      const r = layoutText(text, jp, { ...V, height: h });
      const cols = new Map<number, string[]>();
      for (const g of r.glyphs) cols.set(g.line, [...(cols.get(g.line) ?? []), g.unit]);
      for (const [li, units] of cols) {
        if (li > 0) expect(NO_LINE_START.has(units[0]!)).toBe(false);
        if (li < cols.size - 1) expect(NO_LINE_END.has(units[units.length - 1]!)).toBe(false);
      }
    }
  });

  it('flags columns that do not fit into the box', () => {
    expect(layoutText('あいうえおかきく', jp, { ...V, width: 40, height: 2 * C }).overflow).toBe(false);
    expect(layoutText('あいうえおかきく', jp, { ...V, width: 10, height: 2 * C }).overflow).toBe(true);
  });

  it('classifies characters like UAX #50', () => {
    expect([...'日あア１Ａ①※'].map(verticalOrientation)).toEqual(['U', 'U', 'U', 'U', 'U', 'U', 'U']);
    expect([...'aZ1-'].map(verticalOrientation)).toEqual(['R', 'R', 'R', 'R']);
    expect([...'、。っャ'].map(verticalOrientation)).toEqual(['Tu', 'Tu', 'Tu', 'Tu']);
    expect([...'「」（）ー〜…'].map(verticalOrientation)).toEqual(['Tr', 'Tr', 'Tr', 'Tr', 'Tr', 'Tr', 'Tr']);
  });

  it('turns Latin letters sideways and keeps kanji upright', () => {
    const h = box(layoutText('a', jp, H).strokes);
    const vr = layoutText('a', jp, V);
    const v = box(vr.strokes);
    expect(v.w).toBeCloseTo(h.h, 6);
    expect(v.h).toBeCloseTo(h.w, 6);
    // The downstroke of the print "a" now runs right to left: turned clockwise.
    const [p0, p1] = vr.strokes[0]!;
    expect(p1![0] - p0![0]).toBeLessThan(0);
    expect(Math.abs(p1![1] - p0![1])).toBeLessThan(1e-9);
    const kh = box(layoutText('語', jp, H).strokes);
    const kv = box(layoutText('語', jp, V).strokes);
    expect(kv.w).toBeCloseTo(kh.w, 6);
    expect(kv.h).toBeCloseTo(kh.h, 6);
  });

  it('turns ー and brackets inside their cell', () => {
    const r = layoutText('「あー」', jp, V);
    const axis = r.glyphs[0]!.x;
    const [b0, b1] = strokesOf(r, 2)[0]!;
    expect(Math.abs(b1![0] - b0![0])).toBeLessThan(1e-9);
    expect(b0![0]).toBeCloseTo(axis, 9);
    expect(Math.abs(b1![1] - b0![1])).toBeCloseTo(0.8 * C, 9);
    // 「 hugs the text after it (lower half of its cell), 」 the text before it (upper half).
    const o = box(strokesOf(r, 0));
    const c = box(strokesOf(r, 3));
    expect(o.minY).toBeGreaterThanOrEqual(0.5 * C);
    expect(c.maxY).toBeLessThanOrEqual(3 * C + 0.5 * C);
  });

  it('moves 、。 and small kana to the upper right of their cell', () => {
    const r = layoutText('あ、っ', jp, V);
    const axis = r.glyphs[0]!.x;
    const comma = box(strokesOf(r, 1));
    expect(comma.cx).toBeCloseTo(axis + 0.25 * C, 9);
    expect(comma.cy).toBeCloseTo(C + 0.25 * C, 9);
    const tsu = box(strokesOf(r, 2));
    expect(tsu.cx).toBeCloseTo(axis + 0.1 * C, 9);
    expect(tsu.cy).toBeCloseTo(2 * C + 0.45 * C, 9);
  });

  it('lets 、 and 。 hang below a full column', () => {
    expect(layoutText('あいう。', jp, { ...V, height: 3 * C + 0.1 }).lineCount).toBe(1);
  });

  it('sets numbers of up to two digits across one cell (tate-chū-yoko), longer ones sideways', () => {
    const r = layoutText('12月25日', jp, V);
    expect(r.glyphs.map((g) => g.unit)).toEqual(['1', '2', '月', '2', '5', '日']);
    const one = box(strokesOf(r, 0));
    const two = box(strokesOf(r, 1));
    expect(r.glyphs[0]!.y).toBe(r.glyphs[1]!.y);
    expect(one.maxX).toBeLessThanOrEqual(two.minX);
    expect(two.maxX - one.minX).toBeLessThanOrEqual(0.9 * C + 1e-9);
    expect(r.glyphs[2]!.y - r.glyphs[0]!.y).toBeCloseTo(C, 9);
    // Digits keep their upright downstroke.
    const [d0, d1] = strokesOf(r, 0)[0]!;
    expect(Math.abs(d1![0] - d0![0])).toBeLessThan(1e-9);
    // Four digits are set sideways, one after another down the column.
    const y = layoutText('2026年', jp, V);
    const [s0, s1] = strokesOf(y, 0)[0]!;
    expect(Math.abs(s1![1] - s0![1])).toBeLessThan(1e-9);
    expect(y.glyphs[1]!.y).toBeGreaterThan(y.glyphs[0]!.y);
    // Off when asked, and never inside Latin words or decimals.
    expect(layoutText('12月', jp, { ...V, tcyDigits: 0 }).glyphs[1]!.y).toBeGreaterThan(0);
    expect(layoutText('a12', jp, V).glyphs[2]!.y).toBeGreaterThan(layoutText('a12', jp, V).glyphs[1]!.y);
  });
});

describe('furigana (ruby)', () => {
  it('reads Aozora notation and leaves ordinary brackets alone', () => {
    const gs = textGraphemes('｜東京タワー《とうきょうタワー》と漢字《かんじ》、あ《い》');
    const { spans, hidden } = parseRuby(gs);
    expect(spans.map((s) => gs.slice(s.baseStart, s.baseEnd + 1).join(''))).toEqual(['東京タワー', '漢字']);
    expect(spans.map((s) => gs.slice(s.rubyStart, s.rubyEnd + 1).join(''))).toEqual(['とうきょうタワー', 'かんじ']);
    expect(hidden.has(0)).toBe(true);
    expect(gs.filter((_, i) => !hidden.has(i)).join('')).toBe('東京タワーと漢字、あ《い》');
  });

  it('writes the reading small above its base, after the base, spread 1:2:1 when shorter', () => {
    const r = layoutText('漢字《かんじ》を', jp, H);
    // じ is not in the synthetic set: composed from し and a drawn ゛, reported where it stands.
    expect(r.issues).toEqual([{ grapheme: 'じ', resolution: 'composed', count: 1, positions: [5], approximate: true }]);
    expect(r.glyphs.map((g) => g.unit)).toEqual(['漢', '字', 'か', 'ん', 'じ', 'を']);
    expect(r.glyphs.map((g) => g.index)).toEqual([0, 1, 3, 4, 5, 7]);
    const base = box([...strokesOf(r, 0), ...strokesOf(r, 1)]);
    const ruby = box([2, 3, 4].flatMap((g) => strokesOf(r, g)));
    expect(ruby.maxY).toBeLessThan(base.minY);
    // Three reading characters over two cells: each centred in a third of the base (JLREQ 1:2:1).
    [2, 3, 4].forEach((g, j) => expect(box(strokesOf(r, g)).cx).toBeCloseTo(((j + 0.5) * 2 * C) / 3, 9));
    expect(Math.min(...r.strokes.flat().map((p) => p[1]))).toBeGreaterThanOrEqual(0);
    // A single reading character stays centred.
    const one = layoutText('日本《ほ》', jp, H);
    expect(box(strokesOf(one, 2)).cx).toBeCloseTo(C, 9);
  });

  it('lets a longer reading overhang neighbouring kana before it spaces out the base', () => {
    // Four reading characters (two cells) over one: half a cell is needed on each side.
    const r = layoutText('字《じじじじ》を', jp, H);
    expect(r.glyphs[0]!.x).toBeCloseTo(C / 2, 9); // nothing before it: spaced out
    expect(r.glyphs.find((g) => g.unit === 'を')!.x).toBeCloseTo(1.5 * C, 9); // overhung by half a cell
    const both = layoutText('を字《じじじじ》を', jp, H);
    expect(both.glyphs[1]!.x).toBeCloseTo(C, 9); // the base keeps its place right after を
    expect(both.glyphs[6]!.x).toBeCloseTo(2 * C, 9);
    const reading = box([2, 3, 4, 5].flatMap((g) => strokesOf(both, g)));
    expect(reading.minX).toBeLessThan(C);
    expect(reading.maxX).toBeGreaterThan(2 * C);
    // Kanji are never overhung, so the base is spaced out on that side.
    const k = layoutText('字《じじじじ》字', jp, H);
    expect(k.glyphs.filter((g) => g.unit === '字')[1]!.x).toBeCloseTo(2 * C, 9);
    // At a line end the overhang has no neighbour: the room comes back and を moves to the next line.
    const w = layoutText('字《じじじじ》を', jp, { ...H, width: 2 * C });
    expect(w.glyphs.find((g) => g.unit === 'を')!.line).toBe(1);
    expect(Math.max(...w.strokes.flat().map((p) => p[0]))).toBeLessThanOrEqual(2 * C + 1e-9);
  });

  it('gives each kanji its own reading when each is marked (mono-ruby)', () => {
    const r = layoutText('東《とう》京《きょう》', jp, H);
    expect(r.glyphs.map((g) => g.unit)).toEqual(['東', 'と', 'う', '京', 'き', 'ょ', 'う']);
    const east = box([1, 2].flatMap((g) => strokesOf(r, g)));
    const capital = box([4, 5, 6].flatMap((g) => strokesOf(r, g)));
    expect(east.cx).toBeCloseTo(r.glyphs[0]!.x + C / 2, 9);
    expect(capital.cx).toBeCloseTo(r.glyphs[3]!.x + C / 2, 9);
    expect(capital.minX).toBeGreaterThan(east.maxX);
  });

  it('puts the reading to the right of a vertical column', () => {
    const r = layoutText('漢字《かんじ》', jp, V);
    const base = box([...strokesOf(r, 0), ...strokesOf(r, 1)]);
    const ruby = box([2, 3, 4].flatMap((g) => strokesOf(r, g)));
    expect(ruby.minX).toBeGreaterThan(base.maxX);
    [2, 3, 4].forEach((g, j) => expect(box(strokesOf(r, g)).cy).toBeCloseTo(((j + 0.5) * 2 * C) / 3, 9));
    expect(ruby.maxX).toBeLessThanOrEqual(r.width + 1e-9);
  });

  it('leaves room for readings between lines', () => {
    const r = layoutText('日本\n漢字《かんじ》', jp, H);
    const line0 = box(r.strokes.filter((_, i) => r.glyphs[r.strokeGlyph[i]!]!.line === 0));
    const ruby = box([2, 3, 4].map((g) => g + 2).flatMap((g) => strokesOf(r, g)));
    expect(ruby.minY).toBeGreaterThan(line0.maxY);
  });

  it('accepts ｜ for any base, and can be switched off', () => {
    const r = layoutText('｜あい《かな》', jp, H);
    expect(r.glyphs.map((g) => g.unit)).toEqual(['あ', 'い', 'か', 'な']);
    expect(r.issues).toEqual([]);
    const off = layoutText('漢字《かんじ》', jp, { ...H, ruby: false });
    expect(off.missing.sort()).toEqual(['《', '》'].sort());
    expect(off.glyphs.map((g) => g.unit)).toEqual(['漢', '字', 'か', 'ん', 'じ']);
    // A bracket after kana is no furigana.
    expect(layoutText('あ《い》', jp, H).missing.sort()).toEqual(['《', '》'].sort());
  });

  it('reports characters of a reading at their place in the text', () => {
    const r = layoutText('日本《にっぽん》', jp, H);
    expect(r.issues).toEqual([{ grapheme: 'ぽ', resolution: 'composed', count: 1, positions: [5], approximate: true }]);
  });

  it('is deterministic', () => {
    const o: LayoutOptions = { xHeight: 3, width: 50, height: 40, vertical: true, preset: 'natural', seed: 7 };
    const t = '東京《とうきょう》は12月、「にほんご」のabc。';
    expect(layoutText(t, jp, o)).toEqual(layoutText(t, jp, o));
  });
});

describe('punctuation spacing (約物の詰め)', () => {
  it('gives up the doubled blank between adjacent marks', () => {
    const r = layoutText('あ。」「い', jp, H);
    const x = r.glyphs.map((g) => g.x);
    expect(x[1]).toBeCloseTo(C, 9);
    expect(x[2]! - x[1]!).toBeCloseTo(C / 2, 9); // 。」
    expect(x[3]! - x[2]!).toBeCloseTo(C / 2, 9); // 」「
    expect(x[4]! - x[3]!).toBeCloseTo(C, 9); // 「い keeps its cell
    // 「「 and 、」 too; 「」 (no blank between) and kana do not change.
    const y = layoutText('「「あ、」', jp, H).glyphs.map((g) => g.x);
    expect(y[1]! - y[0]!).toBeCloseTo(C / 2, 9);
    expect(y[4]! - y[3]!).toBeCloseTo(C / 2, 9);
    expect(layoutText('「」', jp, H).glyphs[1]!.x).toBeCloseTo(C, 9);
  });

  it('never brings handwritten marks closer than their ink allows', () => {
    // 」 written across most of its cell leaves only a fifth of it blank.
    const wide = handwritingProvider(style([inCell(smp('」', [[[0.2 * C, -0.7 * C], [0.8 * C, -0.7 * C], [0.8 * C, 0]]])), punct('。')]));
    const r = layoutText('」。', wide, H);
    expect(r.glyphs[1]!.x).toBeCloseTo(0.8 * C, 9);
    expect(box(strokesOf(r, 1)).minX - box(strokesOf(r, 0)).maxX).toBeCloseTo(0.12 * C, 9);
  });

  it('works down a column too, but not on manuscript paper', () => {
    const v = layoutText('あ。」', jp, V).glyphs.map((g) => g.y);
    expect(v[2]! - v[1]!).toBeCloseTo(C / 2, 9);
    const grid = layoutText('あ。」', jp, { ...H, ruling: { pitch: C, cell: C } }).glyphs.map((g) => g.x);
    expect(grid[2]! - grid[1]!).toBeCloseTo(C, 9);
  });
});

describe('vertical Japanese through to export', () => {
  function calibrated(): PrinterProfile {
    const p = sidewinderX1Template();
    p.id = 'printer_test';
    p.pen = { offsetX: 30, offsetY: 5, zDown: 1.2, zUp: 3 };
    p.paper = { originX: 40, originY: 280, xDir: 1, yDir: -1, swapAxes: false };
    p.limits = { xMin: 0, xMax: 300, yMin: 0, yMax: 300, zMin: 0.5, zMax: 50 };
    for (const s of ['home-without-pen', 'pen-contact', 'pen-clearance', 'xy-offset', 'paper-origin', 'plot-area'] as const) p.calibration[s] = { done: true };
    return p;
  }

  it('plots a vertical letter with furigana in the same geometry as the preview', () => {
    const doc = createDocument('縦書き');
    const page = doc.pages[0]!;
    page.layers[0]!.objects.push({
      id: 'txt_v',
      type: 'text',
      text: '東京《とうきょう》は、12月です。\n「にほんご」のれんしゅう',
      font: { kind: 'handwriting', profileId: 'prof_t', styleId: jpStyle.id },
      xHeight: 3,
      width: 80,
      height: 100,
      writingMode: 'vertical',
      align: 'left',
      lineHeight: 1,
      variation: { preset: 'natural', intensity: 1, seed: 3 },
      transform: identityTransform(100, 30),
    });
    expect(validateDocument(JSON.parse(JSON.stringify(doc)))).toBeTruthy();
    const resources = { getStyle: (p: string, s: string) => (p === 'prof_t' && s === jpStyle.id ? jpStyle : undefined) };
    const { paths, pens, warnings } = collectPlotPaths(doc, 0, resources);
    expect(warnings).toEqual([{ objectId: 'txt_v', code: 'composed-glyphs', detail: 'で ご' }]);
    const layout = layoutText('東京《とうきょう》は、12月です。\n「にほんご」のれんしゅう', jp, { xHeight: 3, width: 80, height: 100, vertical: true, preset: 'natural', intensity: 1, seed: 3 });
    expect(paths).toHaveLength(layout.strokes.length);
    for (const p of paths) for (const q of p.points) expect(q[0] >= 100 && q[0] <= 180 && q[1] >= 30 && q[1] <= 130 + 3).toBe(true);

    const preview = simulate(buildProgram(paths, pens, null, { preview: true }));
    const printer = calibrated();
    const prog = buildProgram(paths, pens, printer);
    expect(simulate(prog).stats.drawDistance).toBeCloseTo(preview.stats.drawDistance, 6);
    expect(checkProgramSafety(prog, printer, { page }).ok).toBe(true);
    const gcode = exportGcode(prog, printer, { page }, { date: new Date(0) });
    expect(inspectGcode(gcode).findings.filter((f) => f.severity === 'danger')).toEqual([]);
    const svg = exportPlotSvg(paths, pens, page);
    expect(svg.match(/<path /g)?.length ?? 0).toBeGreaterThan(0);
  });
});

describe('Japanese fallback font (Hershey)', () => {
  const font = BUILTIN_FONTS.hersheyJapanese!;
  const latinOnly = handwritingProvider(style([...'abcdefghijklmnopqrstuvwxyz'].map((g) => print(g))));

  it('has every kana with dakuten and handakuten, derives small kana, and the kanji it shows', () => {
    const gojuon = 'あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわをん';
    const voiced = 'がぎぐげござじずぜぞだぢづでどばびぶべぼぱぴぷぺぽ';
    const toKata = (s: string) => [...s].map((c) => String.fromCodePoint(c.codePointAt(0)! + 0x60)).join('');
    for (const c of [...gojuon, ...voiced, ...toKata(gojuon), ...toKata(voiced), ...'ゐゑヰヱ。、ー日本東京人大十九入']) expect(font.glyphs[c], c).toBeDefined();
    expect(Object.keys(font.glyphs)).toHaveLength(173);
    expect(font.glyphs['八']).toBeUndefined();
    const big = box(getSingleLineGlyph(font, 'つ')!.strokes);
    const little = box(getSingleLineGlyph(font, 'っ')!.strokes);
    expect(little.w / big.w).toBeCloseTo(0.7, 6);
    expect(little.maxY).toBeGreaterThan(big.cy);
  });

  it('draws kana missing from a handwriting in the handwriting’s cell size, and says so', () => {
    const r = layoutText('abあいう', latinOnly, { ...H, fallback: fallbacksFor(null) });
    expect(r.glyphs.map((g) => g.resolution)).toEqual(['sample', 'sample', 'fallback', 'fallback', 'fallback']);
    expect(r.fallbackUsed).toEqual(['あ', 'い', 'う']);
    expect(r.glyphs[3]!.x - r.glyphs[2]!.x).toBeCloseTo(C, 9);
    expect(layoutText('八', latinOnly, { ...H, fallback: fallbacksFor(null) }).missing).toEqual(['八']);
  });

  it('is the fallback of the Latin fonts too', () => {
    const doc = createDocument('t');
    doc.pages[0]!.layers[0]!.objects.push({
      id: 'txt_s',
      type: 'text',
      text: 'Tokyo 東京',
      font: { kind: 'single-line', fontId: 'hersheySans' },
      xHeight: 3,
      width: 0,
      align: 'left',
      lineHeight: 1,
      variation: { preset: 'exact', intensity: 0, seed: 1 },
      transform: identityTransform(10, 10),
    });
    expect(collectPlotPaths(doc, 0, NO_RESOURCES).warnings).toEqual([{ objectId: 'txt_s', code: 'fallback-font', detail: '東 京' }]);
  });
});
