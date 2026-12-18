// SPDX-License-Identifier: AGPL-3.0-only
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { zipSync } from 'fflate';
import {
  collectPlotPaths,
  createDocument,
  decodeAppleLz4,
  decodeTpl,
  flattenPathData,
  goodnotesToPages,
  GoodnotesFormatError,
  NO_RESOURCES,
  importSvg,
  parseGoodnotes,
  parseXml,
  XmlError,
} from '../src/index.js';
import { appleLz4, buildGoodnotes, inkTpl, pb } from './helpers/goodnotes-fixture.js';

const GN = 25.4 / 132;

describe('Goodnotes: low-level decoders', () => {
  it('decodes Apple LZ4 literal and back-reference blocks', () => {
    const raw = new TextEncoder().encode('abcabcabcabcabcabc-xyz');
    expect(decodeAppleLz4(appleLz4(raw)).data).toEqual(raw);
    // Hand-made block: literal "ab", then match offset 2 length 6 → "abababab", then final literal "!"
    const block = [0x22, 0x61, 0x62, 0x02, 0x00, 0x10, 0x21];
    const frame = new Uint8Array([...'bv41'].map((c) => c.charCodeAt(0)).concat([9, 0, 0, 0, block.length, 0, 0, 0], block, [...'bv4$'].map((c) => c.charCodeAt(0))));
    expect(new TextDecoder().decode(decodeAppleLz4(frame).data)).toBe('abababab!');
  });

  it('rejects corrupt LZ4 (bad offset, missing end, oversize)', () => {
    const bad = new Uint8Array([...'bv41'].map((c) => c.charCodeAt(0)).concat([8, 0, 0, 0, 4, 0, 0, 0, 0x10, 0x61, 0x09, 0x00, ...[...'bv4$'].map((c) => c.charCodeAt(0))]));
    expect(() => decodeAppleLz4(bad)).toThrow(GoodnotesFormatError);
    expect(() => decodeAppleLz4(new TextEncoder().encode('bv41'))).toThrow(GoodnotesFormatError);
    const huge = new Uint8Array([...'bv4-'].map((c) => c.charCodeAt(0)).concat([0xff, 0xff, 0xff, 0x7f]));
    expect(() => decodeAppleLz4(huge, 1024)).toThrow(/limit|truncated/);
  });

  it('decodes the ink TPL format and rejects absurd array counts', () => {
    const t = decodeTpl(inkTpl(2.5, [1, 2], [[3, 4, 5, 6]]));
    expect(t.format).toBe('vuA(v)A(S(uu))A(S(uuuu))vA(f)');
    expect(t.values[1]).toBeCloseTo(2.5);
    expect(t.values[3]).toEqual([[1, 2]]);
    expect(t.values[4]).toEqual([[3, 4, 5, 6]]);
    const evil = inkTpl(1, [0, 0], []);
    // Patch the flags array count to 2^31.
    new DataView(evil.buffer).setUint32(8 + 'vuA(v)A(S(uu))A(S(uuuu))vA(f)'.length + 1 + 6, 0x7fffffff, true);
    expect(() => decodeTpl(evil)).toThrow(GoodnotesFormatError);
  });
});

describe('Goodnotes: archive parsing (synthetic fixture)', () => {
  const file = buildGoodnotes([
    [
      { id: 'S2', order: 20, start: [200, 100], segs: [[201, 100, 202, 100], [203, 100, 204, 100]] },
      { id: 'S1', order: 10, start: [100, 100], segs: [[110, 100, 120, 100]], offset: [10, -20], color: [1, 0, 0, 1] },
      { id: 'DEL', order: 15, deleted: true, start: [0, 0], segs: [] },
      { id: 'LIFT', order: 30, start: [300, 300], segs: [[301, 300, 302, 300], [310, 300, 320, 300]], flags: [0, 1, 0] },
      {
        id: 'RECT',
        order: 40,
        start: [0, 0],
        segs: [],
        shape: [{ n: 3, m: [{ n: 1, m: [{ n: 1, f: 500 }, { n: 2, f: 500 }] }, { n: 2, m: [{ n: 1, f: 100 }, { n: 2, f: 50 }] }] }, { n: 15, f: 2.3 }],
      },
      {
        id: 'LINE',
        order: 50,
        start: [0, 0],
        segs: [],
        offset: [-10, 0],
        shape: [{ n: 1, m: [{ n: 1, m: [{ n: 1, f: 300 }, { n: 2, f: 60 }] }, { n: 1, m: [{ n: 1, f: 800 }, { n: 2, f: 60 }] }] }, { n: 15, f: 2.3 }],
      },
    ],
  ]);

  const doc = parseGoodnotes(file);
  const page = doc.pages[0]!;

  it('reads schema, page size from the background PDF, and attachments', () => {
    expect(doc.schemaVersion).toBe(24);
    expect(doc.warnings).toEqual([]);
    expect(page.sizeSource).toBe('pdf-mediabox');
    expect(page.width).toBeCloseTo(210, 1);
    expect(page.height).toBeCloseTo(297, 1);
    expect(doc.attachments[0]!.kind).toBe('pdf');
  });

  it('orders strokes by sequence number, skips tombstones and applies lasso offsets', () => {
    expect(page.strokes.map((s) => s.id)).toEqual(['S1', 'S2', 'LIFT', 'RECT', 'LINE']);
    expect(page.deleted).toBe(1);
    const s1 = page.strokes[0]!;
    expect(s1.color).toBe('#ff0000');
    expect(s1.polylines[0]![0]![0]).toBeCloseTo(110 * GN, 4);
    expect(s1.polylines[0]![0]![1]).toBeCloseTo(80 * GN, 4);
  });

  it('splits strokes at pen-lift flags and decodes rectangle shapes', () => {
    const lift = page.strokes.find((s) => s.id === 'LIFT')!;
    expect(lift.polylines).toHaveLength(2);
    const rect = page.strokes.find((s) => s.id === 'RECT')!;
    expect(rect.kind).toBe('shape');
    expect(rect.polylines[0]).toHaveLength(5);
    expect(rect.polylines[0]![0]![0]).toBeCloseTo(450 * GN, 4);
    const line = page.strokes.find((s) => s.id === 'LINE')!;
    expect(line.shape).toBe('polyline');
    expect(line.polylines[0]!.map((p) => p[0] / GN)).toEqual([expect.closeTo(290, 3), expect.closeTo(790, 3)]);
  });

  it('converts to editable ink objects that plot in writing order', () => {
    const r = goodnotesToPages(doc, { pens: createDocument().pens });
    expect(r.pages).toHaveLength(1);
    expect(r.pens.some((p) => p.color === '#ff0000')).toBe(true);
    const d = createDocument('Import');
    d.pens = r.pens;
    d.pages = r.pages;
    const paths = collectPlotPaths(d, 0, NO_RESOURCES).paths;
    expect(paths.every((p) => p.preserveDirection)).toBe(true);
    expect(paths.length).toBe(6); // S1, S2, LIFT×2, RECT, LINE
  });

  it('names new layers and pens in the language it is given', () => {
    const names = { layer: 'レイヤー1', pen: '黒の細字ペン', colourPen: (c: string) => `ペン ${c}`, handwritingLayer: '手書き', shapesLayer: '図形' };
    const d = createDocument('手紙', 210, 297, names);
    expect(d.pens[0]!.name).toBe('黒の細字ペン');
    expect(d.pages[0]!.layers[0]!.name).toBe('レイヤー1');
    expect(createDocument().pens[0]!.name).toBe('Black fineliner');
    const r = goodnotesToPages(doc, { pens: d.pens, names });
    expect(r.pages[0]!.layers.map((l) => l.name)).toEqual(['手書き', '図形']);
    expect(r.pens.find((p) => p.color === '#ff0000')!.name).toBe('ペン #ff0000');
    const svg = importSvg('<svg xmlns="http://www.w3.org/2000/svg" width="10mm" height="10mm" viewBox="0 0 10 10"><path d="M0 0L5 5" stroke="#00ff00"/></svg>', { names });
    expect(svg.pens.map((p) => p.name)).toEqual(['ペン #00ff00']);
  });

  it('skips translucent highlighter strokes and reports how many', () => {
    const hl = parseGoodnotes(
      buildGoodnotes([
        [
          { id: 'PEN', order: 1, start: [10, 10], segs: [[20, 10, 30, 10]] },
          { id: 'HL', order: 2, color: [1, 1, 0, 0.3], start: [10, 30], segs: [[20, 30, 30, 30]] },
        ],
      ]),
    );
    const r = goodnotesToPages(hl);
    expect(r.skippedHighlighter).toBe(1);
    expect(r.strokeCount).toBe(1);
  });

  it('warns about unverified schema versions and fails cleanly on garbage', () => {
    expect(parseGoodnotes(buildGoodnotes([[]], { schema: 35 })).warnings[0]).toMatch(/not been verified/);
    expect(() => parseGoodnotes(new TextEncoder().encode('hello'))).toThrow(GoodnotesFormatError);
    expect(() => parseGoodnotes(zipSync({ 'foo.txt': new Uint8Array([1]) }))).toThrow(/index.notes.pb missing/);
    const corrupt = zipSync({ 'schema.pb': pb([{ n: 1, v: 24 }]), 'index.notes.pb': new Uint8Array([0x52, 0x0a]) });
    expect(() => parseGoodnotes(corrupt)).toThrow(GoodnotesFormatError);
  });

  it('enforces archive limits (decompression bombs)', () => {
    expect(() => parseGoodnotes(file, { maxEntries: 2, maxEntryBytes: 1e9, maxTotalBytes: 1e9 })).toThrow(/too many entries/);
    expect(() => parseGoodnotes(file, { maxEntries: 100, maxEntryBytes: 10, maxTotalBytes: 1e9 })).toThrow(/too large/);
  });
});

// Optional: verify against a real notebook supplied locally (never committed).
const sample = process.env.INKPLOT_GOODNOTES_SAMPLE;
describe.skipIf(!sample)('Goodnotes: real sample (INKPLOT_GOODNOTES_SAMPLE)', () => {
  it('extracts strokes', () => {
    const doc = parseGoodnotes(new Uint8Array(fs.readFileSync(sample!)));
    const strokes = doc.pages.reduce((n, p) => n + p.strokes.length, 0);
    const unsupported = doc.pages.flatMap((p) => p.unsupported);
    console.log(`pages=${doc.pages.length} strokes=${strokes} deleted=${doc.pages.reduce((n, p) => n + p.deleted, 0)} unsupported=${JSON.stringify(unsupported)} warnings=${JSON.stringify(doc.warnings)}`);
    expect(strokes).toBeGreaterThan(0);
    if (process.env.INKPLOT_GOODNOTES_EXPECT_STROKES) expect(strokes).toBe(Number(process.env.INKPLOT_GOODNOTES_EXPECT_STROKES));
  });
});

describe('XML parser safety', () => {
  it('rejects entity declarations (XXE / billion laughs)', () => {
    const evil = '<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;">]><svg>&b;</svg>';
    expect(() => parseXml(evil)).toThrow(XmlError);
  });
  it('rejects mismatched and unclosed tags', () => {
    expect(() => parseXml('<svg><g></svg>')).toThrow(XmlError);
    expect(() => parseXml('<svg><g>')).toThrow(XmlError);
  });
  it('decodes predefined entities only', () => {
    expect(parseXml('<a t="&lt;&amp;&#65;&foo;"/>').attrs.t).toBe('<&A&foo;');
  });
});

describe('SVG import', () => {
  it('converts units and viewBox to millimetres', () => {
    const r = importSvg('<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="50mm" viewBox="0 0 200 100"><line x1="0" y1="0" x2="200" y2="0" stroke="black"/></svg>');
    expect(r.report.widthMm).toBe(100);
    const line = r.group.children[0]!;
    expect(line.type).toBe('path');
    const pts = flattenPathData((line as { d: string }).d)[0]!.points;
    expect(pts[1]![0] - pts[0]![0]).toBeCloseTo(100);
  });

  it('treats px as 96 dpi and applies nested transforms', () => {
    const r = importSvg('<svg width="96" height="96"><g transform="translate(96 0)"><rect x="0" y="0" width="96" height="96" stroke="#f00" fill="none" transform="scale(0.5)"/></g></svg>');
    const rect = r.group.children[0]!;
    expect(rect.transform.x).toBeCloseTo(25.4);
    const pts = flattenPathData((rect as { d: string }).d)[0]!.points;
    expect(Math.max(...pts.map((p) => p[0]))).toBeCloseTo(12.7);
    expect(r.pens[0]!.color).toBe('#ff0000');
  });

  it('strips scripts, event handlers, foreignObject and external references', () => {
    const r = importSvg(
      '<svg width="10mm" height="10mm" viewBox="0 0 10 10" onload="alert(1)"><script>alert(1)</script><foreignObject><div/></foreignObject>' +
        '<use href="https://evil.example/x.svg#a"/><path d="M0 0L5 5" stroke="black" onclick="x()"/></svg>',
    );
    expect(r.report.removedUnsafe).toEqual(expect.arrayContaining(['script', 'foreignObject', 'use(external)', 'path@onclick', 'svg@onload']));
    expect(r.group.children).toHaveLength(1);
  });

  it('handles fill strategies and skips text/images', () => {
    const svg = '<svg width="10mm" height="10mm" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="blue"/><text>Hi</text><image href="x.png"/></svg>';
    expect(importSvg(svg, { fillStrategy: 'ignore' }).group.children).toHaveLength(0);
    const hatched = importSvg(svg, { fillStrategy: 'hatch' }).group.children[0] as { fill?: { mode: string } };
    expect(hatched.fill?.mode).toBe('hatch');
    expect(importSvg(svg).report.skipped).toMatchObject({ text: 1, image: 1 });
  });

  it('bounds <use> expansion', () => {
    let s = '<svg width="1mm" height="1mm"><g id="l0"><path d="M0 0L1 1" stroke="black"/></g>';
    for (let i = 1; i < 30; i++) s += `<g id="l${i}"><use href="#l${i - 1}"/><use href="#l${i - 1}"/></g>`;
    s += '</svg>';
    expect(() => importSvg(s)).toThrow(/too many elements/);
  });

  it('rejects non-SVG XML', () => {
    expect(() => importSvg('<html></html>')).toThrow(/Not an SVG/);
  });
});

it('keeps raw pressure once across a pen lift without inventing timestamps', () => {
  const pressure = [0.2, 0.6, 0.5];
  const notebook = parseGoodnotes(buildGoodnotes([[], [{
    id: 'A', order: 1, pressure, start: [1, 2], segs: [[4, 6, 10, 12], [20, 20, 21, 21]], flags: [0, 1, 0],
  }]]));
  const result = goodnotesToPages(notebook, { pages: [1] });
  expect(result.pages).toHaveLength(1);
  const object = result.pages[0]!.layers[0]!.objects[0]!;
  if (object.type !== 'ink') throw Error('Expected ink');
  expect(object.strokes[0]!.sourcePressure).toEqual(pressure);
  expect(object.strokes[1]!.sourcePressure).toBeUndefined();
  expect(object.strokes[0]!.points[0]).toHaveLength(2);
});
