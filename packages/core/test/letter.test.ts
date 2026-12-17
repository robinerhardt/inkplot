// SPDX-License-Identifier: AGPL-3.0-only
// Letters: paragraphs, justification, page flow, ruled and manuscript paper, stationery
// templates and the letter builder. Synthetic samples and the bundled Hershey font only.
import { describe, expect, it } from 'vitest';
import {
  BUILTIN_FONTS,
  buildLetter,
  collectPlotPaths,
  createDocument,
  DEFAULT_FONT_ID,
  findTemplate,
  flowText,
  GRID_FILL,
  gridXHeight,
  handwritingProvider,
  kanjiNumber,
  layoutText,
  newYearDate,
  PAGE_TEMPLATES,
  singleLineProvider,
  validateDocument,
  type LayoutOptions,
  type LetterSpec,
  type PageMark,
  type ResourceResolver,
  type TextObject,
} from '../src/index.js';
import { cellGlyph, style } from './helpers/synthetic-handwriting.js';

const sans = singleLineProvider(BUILTIN_FONTS[DEFAULT_FONT_ID]!);
const base: LayoutOptions = { xHeight: 3, width: 80, preset: 'exact' };
const SENTENCE = 'The quick brown fox jumps over the lazy dog while the band plays on. ';
const LONG = Array.from({ length: 4 }, (_, p) => `${p + 1}. ${SENTENCE.repeat(3)}`.trim()).join('\n');

/** Baseline (horizontal) of each line, from the first glyph placed on it. */
function lineYs(layout: ReturnType<typeof layoutText>): number[] {
  const ys = new Map<number, number>();
  for (const g of layout.glyphs) if (!ys.has(g.line)) ys.set(g.line, g.y);
  return [...ys.values()];
}

describe('paragraphs', () => {
  it('adds space between paragraphs, not inside them', () => {
    const text = `${SENTENCE.repeat(2)}\n${SENTENCE}`;
    const a = lineYs(layoutText(text, sans, base));
    const b = lineYs(layoutText(text, sans, { ...base, paragraphSpacing: 1 }));
    const pitch = a[1]! - a[0]!;
    expect(b[1]! - b[0]!).toBeCloseTo(pitch, 6); // wrapped line of the same paragraph
    const para = a.findIndex((_, i) => i > 0 && b[i]! - a[i]! > 1e-6);
    expect(para).toBeGreaterThan(1);
    expect(b[para]! - a[para]!).toBeCloseTo(pitch, 6);
  });

  it('indents the first line of each paragraph unless the text continues one', () => {
    const text = `${SENTENCE.repeat(2)}\n${SENTENCE}`;
    const firstX = (l: ReturnType<typeof layoutText>, line: number) => l.glyphs.find((g) => g.line === line)!.x;
    const plain = layoutText(text, sans, base);
    const ind = layoutText(text, sans, { ...base, indent: 8 });
    expect(firstX(ind, 0) - firstX(plain, 0)).toBeCloseTo(8, 6);
    expect(firstX(ind, 1)).toBeCloseTo(firstX(plain, 1), 6);
    const para = ind.glyphs.find((g) => g.index > SENTENCE.length * 2)!.line;
    expect(firstX(ind, para) - firstX(plain, para)).toBeCloseTo(8, 6);
    const cont = layoutText(text, sans, { ...base, indent: 8, continued: true });
    expect(firstX(cont, 0)).toBeCloseTo(firstX(plain, 0), 6);
  });

  it('justifies full lines to the box edge and leaves the last line of a paragraph ragged', () => {
    const text = SENTENCE.repeat(3).trim();
    const l = layoutText(text, sans, { ...base, align: 'justify' });
    const right = (line: number) => {
      const strokes = l.strokes.filter((_, s) => l.glyphs[l.strokeGlyph[s]!]!.line === line);
      return Math.max(...strokes.flat().map((p) => p[0]));
    };
    expect(l.lineCount).toBeGreaterThan(2);
    for (let i = 0; i < l.lineCount - 1; i++) expect(right(i)).toBeGreaterThan(80 - 1.2);
    expect(right(l.lineCount - 1)).toBeLessThan(76);
  });
});

describe('boxes and page flow', () => {
  it('reports where the text stops fitting and can leave the rest out', () => {
    const open = layoutText(LONG, sans, base);
    const boxed = layoutText(LONG, sans, { ...base, boxHeight: 40 });
    expect(open.rest).toBeUndefined();
    expect(boxed.rest).toBeGreaterThan(0);
    expect(boxed.lineCount).toBe(open.lineCount);
    const cut = layoutText(LONG, sans, { ...base, boxHeight: 40, truncate: true });
    expect(cut.lineCount).toBeLessThan(open.lineCount);
    expect(cut.height).toBeLessThanOrEqual(40 + 1e-6);
    expect(cut.glyphs.every((g) => g.index < boxed.rest!)).toBe(true);
  });

  it('splits a text into parts that fit and join back to the text', () => {
    const flow = flowText(LONG, sans, () => ({ ...base, boxHeight: 40, indent: 6 }));
    expect(flow.complete).toBe(true);
    expect(flow.parts.length).toBeGreaterThan(2);
    expect(flow.parts.map((p) => p.text).join('')).toBe(LONG);
    for (const p of flow.parts) {
      expect(p.layout.rest).toBeUndefined();
      expect(Math.max(...p.layout.strokes.flat().map((q) => q[1]))).toBeLessThanOrEqual(40 + 1e-6);
      expect(p.text.startsWith(' ')).toBe(false);
    }
    // A part that starts inside a paragraph is marked as continuing it.
    for (const [i, p] of flow.parts.entries()) if (i > 0) expect(p.continued).toBe(!flow.parts[i - 1]!.text.endsWith('\n'));
  });

  it('keeps blank lines at a break with the earlier part', () => {
    const text = `${SENTENCE.repeat(4)}\n\n\n${SENTENCE}`;
    const flow = flowText(text, sans, () => ({ ...base, boxHeight: 25 }));
    expect(flow.parts.map((p) => p.text).join('')).toBe(text);
    for (const p of flow.parts.slice(1)) expect(p.text.startsWith('\n')).toBe(false);
  });

  it('never splits furigana notation from its base', () => {
    const japanese = handwritingProvider(style([...'東京はです'].map((g, i) => cellGlyph(g, 3, i))));
    const text = 'はです'.repeat(6) + '｜東京《とうきょう》はです'.repeat(4);
    const flow = flowText(text, japanese, () => ({ xHeight: 3, width: 20, height: 60, vertical: true, preset: 'exact' }));
    expect(flow.parts.map((p) => p.text).join('')).toBe(text);
    for (const p of flow.parts) {
      expect(p.text.endsWith('｜')).toBe(false);
      expect((p.text.match(/《/g) ?? []).length).toBe((p.text.match(/》/g) ?? []).length);
    }
    expect(flow.parts.length).toBeGreaterThan(1);
  });

  it('stops after the boxes it is given', () => {
    const flow = flowText(LONG, sans, () => ({ ...base, boxHeight: 20 }), 2);
    expect(flow.complete).toBe(false);
    expect(flow.parts).toHaveLength(2);
  });
});

describe('ruled and manuscript paper', () => {
  const kana = 'あいうえおかきくけこさしすせそたちつてとなにぬねの';
  const provider = handwritingProvider(style([...kana].map((g, i) => cellGlyph(g, 2 + (i % 3), i))));

  it('puts horizontal lines on the rules and vertical columns between them', () => {
    const l = layoutText(LONG, sans, { ...base, ruling: { pitch: 9 }, boxHeight: 45 });
    lineYs(l).forEach((y, i) => expect(y).toBeCloseTo((i + 1) * 9, 6));
    expect(l.rest).toBeDefined(); // five rules hold five lines
    expect(new Set(l.glyphs.filter((g) => g.index < l.rest!).map((g) => g.line)).size).toBe(5);
    const v = layoutText(kana, provider, { xHeight: 3, width: 44, height: 50, vertical: true, preset: 'exact', ruling: { pitch: 11 } });
    const cols = [...new Set(v.glyphs.map((g) => g.x))];
    cols.forEach((x, i) => expect(x).toBeCloseTo(44 - 5.5 - i * 11, 6));
  });

  it('writes one character per square on manuscript paper (原稿用紙)', () => {
    const cell = 8;
    const pitch = 10.5;
    // Vertical: 3 columns of 6 squares; the box's right edge is the first column's right edge.
    const width = 3 * cell + 2 * (pitch - cell);
    const v = layoutText(kana, provider, { xHeight: 1, width, height: 6 * cell, vertical: true, preset: 'exact', ruling: { pitch, cell } });
    expect(v.rest).toBe(18);
    v.glyphs
      .filter((g) => g.index < 18)
      .forEach((g, j) => {
        expect(g.x).toBeCloseTo(width - cell / 2 - Math.floor(j / 6) * pitch, 6);
        expect(g.y).toBeCloseTo((j % 6) * cell, 6);
      });
    // Horizontal: rows of squares from the top left.
    const h = layoutText(kana, provider, { xHeight: 1, width: 5 * cell, preset: 'exact', ruling: { pitch, cell } });
    h.glyphs.forEach((g, j) => expect(g.x).toBeCloseTo((j % 5) * cell, 6));
    const rowTops = [...new Set(h.glyphs.map((g) => Math.round((g.y - h.glyphs[0]!.y) * 1000) / 1000))];
    rowTops.forEach((y, i) => expect(y).toBeCloseTo(i * pitch, 6));
    // The character's cell fills the square to GRID_FILL.
    expect(gridXHeight(provider.metrics, cell)).toBeCloseTo((cell * GRID_FILL) / 2.1, 6);
  });

  it('leaves an empty square for a kanji nobody can draw', () => {
    const cell = 8;
    const l = layoutText('あ漢い', provider, { xHeight: 1, width: 5 * cell, preset: 'exact', ruling: { pitch: 10, cell } });
    expect(l.missing).toEqual(['漢']);
    expect(l.glyphs.map((g) => g.x)).toEqual([0, 2 * cell]);
    const free = layoutText('あ漢い', provider, { xHeight: 3, width: 0, preset: 'exact' });
    expect(free.glyphs[1]!.x - free.glyphs[0]!.x).toBeGreaterThan(1.9 * 6.3 * (3 / 3) - 1e-6);
  });

  it('gives a full-width space and an indent whole squares', () => {
    const cell = 8;
    const opts = { xHeight: 1, width: 5 * cell, preset: 'exact' as const, ruling: { pitch: 10, cell } };
    const a = layoutText('　あい', provider, opts);
    expect(a.glyphs[0]!.x).toBeCloseTo(cell, 6);
    const b = layoutText('あい', provider, { ...opts, indent: 7 });
    expect(b.glyphs[0]!.x).toBeCloseTo(cell, 6);
  });
});

describe('stationery templates', () => {
  const inside = (t: (typeof PAGE_TEMPLATES)[number], x: number, y: number, w: number, h: number) =>
    x >= -1e-6 && y >= -1e-6 && x + w <= t.width + 1e-6 && y + h <= t.height + 1e-6;

  it('keeps every area and guide on the page', () => {
    expect(new Set(PAGE_TEMPLATES.map((t) => t.id)).size).toBe(PAGE_TEMPLATES.length);
    for (const t of PAGE_TEMPLATES) {
      expect(t.frames.some((f) => f.role === 'body' || f.role === 'recipient')).toBe(true);
      for (const f of t.frames) expect(inside(t, f.x, f.y, f.width, f.height), `${t.id} ${f.role}`).toBe(true);
      for (const m of t.marks) {
        const ok =
          m.kind === 'line'
            ? inside(t, Math.min(m.x1, m.x2), Math.min(m.y1, m.y2), Math.abs(m.x2 - m.x1), Math.abs(m.y2 - m.y1))
            : m.kind === 'cells'
              ? inside(t, m.x, m.y, m.vertical ? m.cols * m.cell + (m.cols - 1) * m.gap : m.cols * m.cell, m.vertical ? m.rows * m.cell : m.rows * m.cell + (m.rows - 1) * m.gap)
              : inside(t, m.x, m.y, m.width, m.height);
        expect(ok, `${t.id} ${m.kind}`).toBe(true);
      }
    }
  });

  it('lines manuscript areas up with their squares', () => {
    for (const id of ['genko-vertical', 'genko-horizontal']) {
      const t = findTemplate(id)!;
      const cells = t.marks.filter((m): m is Extract<PageMark, { kind: 'cells' }> => m.kind === 'cells');
      const bodies = t.frames.filter((f) => f.role === 'body');
      expect(bodies).toHaveLength(cells.length);
      bodies.forEach((f, i) => {
        const c = cells[i]!;
        expect([f.x, f.y]).toEqual([c.x, c.y]);
        expect(f.ruling).toEqual({ pitch: c.cell + c.gap, cell: c.cell });
        expect(f.width).toBeCloseTo(c.vertical ? c.cols * c.cell + (c.cols - 1) * c.gap : c.cols * c.cell, 6);
      });
    }
  });

  it('writes Japanese dates in kanji', () => {
    expect(['一', '九', '十', '十一', '二十', '九十九'].join()).toBe([1, 9, 10, 11, 20, 99].map(kanjiNumber).join());
    expect(newYearDate(new Date(2026, 11, 17))).toBe('令和九年　元旦');
    expect(newYearDate(new Date(2027, 0, 2))).toBe('令和九年　元旦');
    expect(newYearDate(new Date(2018, 11, 1))).toBe('令和元年　元旦');
  });
});

describe('letter builder', () => {
  const resources: ResourceResolver = { getStyle: () => undefined };
  const spec = (template: string, fields: LetterSpec['fields'], extra: Partial<LetterSpec> = {}): LetterSpec => ({
    template,
    fields,
    font: { kind: 'single-line', fontId: DEFAULT_FONT_ID },
    xHeight: 3,
    lineHeight: 1,
    paragraphSpacing: 0.5,
    indent: 0,
    align: 'left',
    variation: { preset: 'natural', intensity: 1, seed: 7 },
    ...extra,
  });
  const texts = (pages: ReturnType<typeof buildLetter>['pages']) => pages.map((p) => p.layers[0]!.objects.filter((o): o is TextObject => o.type === 'text'));

  it('flows a long letter over pages and keeps the whole text', () => {
    const body = Array.from({ length: 14 }, () => LONG).join('\n');
    const r = buildLetter(spec('letter-a4', { body, date: 'Berlin, 17 December 2026' }), resources);
    expect(r.fontAvailable).toBe(true);
    expect(r.overflow).toEqual([]);
    expect(r.pages.length).toBeGreaterThan(1);
    const all = texts(r.pages);
    expect(all.flatMap((list) => list.filter((o) => !o.text.startsWith('Berlin'))).map((o) => o.text).join('')).toBe(body);
    // The first body area starts below the date; later pages use the full height.
    const date = all[0]!.find((o) => o.text.startsWith('Berlin'))!;
    expect(all[0]!.at(-1)!.transform.y).toBeGreaterThan(date.transform.y);
    expect(all[1]![0]!.transform.y).toBe(20);
    expect(all[1]![0]!.height).toBe(257);
    // Every page is a valid document page and plots.
    const doc = { ...createDocument('Letter'), pages: r.pages };
    expect(() => validateDocument(doc)).not.toThrow();
    expect(collectPlotPaths(doc, 1, resources).paths.length).toBeGreaterThan(10);
  });

  it('moves the body and the date up when the areas above them stay empty', () => {
    const r = buildLetter(spec('letter-a4', { body: 'Hello' }), resources);
    expect(texts(r.pages)[0]![0]!.transform.y).toBe(20);
    const dated = texts(buildLetter(spec('letter-a4', { body: 'Hello', date: '1 May' }), resources).pages)[0]!;
    expect(dated.map((o) => o.text)).toEqual(['1 May', 'Hello']);
    expect(dated[0]!.transform.y).toBe(20);
    expect(dated[1]!.transform.y).toBeGreaterThan(20);
    expect(dated[1]!.transform.y).toBeLessThan(40);
    const addressed = texts(buildLetter(spec('letter-a4', { body: 'Hello', date: '1 May', recipient: 'Lena' }), resources).pages)[0]!;
    expect(addressed.find((o) => o.text === 'Lena')!.transform.y).toBe(45); // window envelope position
  });

  it('fills the areas of a Japanese postcard and reports what does not fit', () => {
    const fields = { recipient: '東京都千代田区一番町１２３', name: '山田花子様', sender: '大阪府', body: 'あ'.repeat(3000) };
    const r = buildLetter(spec('hagaki-address', fields), resources);
    expect(r.pages).toHaveLength(1);
    const objs = texts(r.pages)[0]!;
    expect(objs.map((o) => o.writingMode)).toEqual(['vertical', 'vertical', 'vertical']);
    expect(objs.find((o) => o.text === '山田花子様')!.xHeight).toBeCloseTo(3 * 1.5, 6);
    expect(r.issues.some((i) => i.resolution === 'fallback' || i.resolution === 'missing')).toBe(true);
    const card = buildLetter(spec('hagaki-message', { body: 'あ'.repeat(3000) }), resources);
    expect(card.pages).toHaveLength(1);
    expect(card.overflow).toEqual(['body']);
  });

  it('writes on manuscript squares and ruled lines, or freely when asked', () => {
    const body = 'あいうえお'.repeat(100);
    const r = buildLetter(spec('genko-vertical', { body }), resources);
    const objs = texts(r.pages).flat();
    expect(objs.every((o) => o.ruling?.cell === 7.8)).toBe(true);
    expect(objs.map((o) => o.text).join('')).toBe(body);
    expect(objs[0]!.text).toHaveLength(200); // a half page holds 10 × 20 squares
    const free = buildLetter(spec('binsen-vertical', { body }, { followRuling: false }), resources);
    expect(texts(free.pages).flat().every((o) => o.ruling === undefined)).toBe(true);
  });

  it('reports a missing handwriting style instead of guessing', () => {
    const r = buildLetter(spec('letter-a4', { body: 'x' }, { font: { kind: 'handwriting', profileId: 'prof_x', styleId: 'style_x' } }), resources);
    expect(r.fontAvailable).toBe(false);
    expect(texts(r.pages)[0]).toHaveLength(0);
  });

  it('validates the letter and template guides with the document', () => {
    const doc = { ...createDocument('Letter'), pages: buildLetter(spec('hagaki-address', { name: '様' }), resources).pages, letter: spec('hagaki-address', { name: '様' }) };
    expect(() => validateDocument(doc)).not.toThrow();
    const bad = structuredClone(doc) as unknown as { pages: { marks: unknown[] }[]; letter: { align: string } };
    bad.pages[0]!.marks.push({ kind: 'circle' });
    bad.letter.align = 'middle';
    expect(() => validateDocument(bad)).toThrow();
  });
});
