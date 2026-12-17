// SPDX-License-Identifier: AGPL-3.0-only
import { strFromU8, unzipSync, unzlibSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { createDocument, createPage, exportPlotPdf, exportPlotSvg, identityTransform, NO_RESOURCES, pageFileName, plotPage, zipFiles, type InkDocument } from '../src/index.js';

function twoPages(): InkDocument {
  const doc = createDocument('Zwei Seiten', 210, 297);
  doc.pages.push(createPage(100, 148));
  doc.pages[0]!.layers[0]!.objects.push(
    { id: 'line1', type: 'line', transform: identityTransform(20, 30), x2: 50, y2: 0 },
    { id: 'dot', type: 'ink', transform: identityTransform(5, 5), strokes: [{ points: [[0, 0]] }] },
  );
  doc.pages[1]!.layers[0]!.objects.push({ id: 'rect1', type: 'rect', transform: identityTransform(10, 10), width: 20, height: 10 });
  return doc;
}

const latin1 = (b: Uint8Array) => Array.from(b, (c) => String.fromCharCode(c)).join('');

/** Reads a PDF the way a viewer starts: trailer → startxref → xref table → objects at their offsets. */
function readPdf(bytes: Uint8Array) {
  const text = latin1(bytes);
  const startxref = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(text)![1]);
  expect(text.slice(startxref, startxref + 4)).toBe('xref');
  const size = Number(/xref\n0 (\d+)\n/.exec(text.slice(startxref))![1]);
  const entries = text.slice(startxref).split('\n').slice(2, 2 + size);
  const objects = new Map<number, string>();
  entries.forEach((e, n) => {
    expect(e.length).toBe(19); // 20 bytes with the newline
    if (n === 0) return;
    const at = Number(e.slice(0, 10));
    expect(text.slice(at).startsWith(`${n} 0 obj\n`)).toBe(true);
    objects.set(n, text.slice(at, text.indexOf('\nendobj\n', at)));
  });
  const streams = (n: number) => {
    const obj = objects.get(n)!;
    const len = Number(/\/Length (\d+)/.exec(obj)![1]);
    const start = obj.indexOf('stream\n') + 7;
    const raw = Uint8Array.from(obj.slice(start, start + len), (c) => c.charCodeAt(0));
    expect(obj.slice(start + len)).toBe('\nendstream');
    return obj.includes('/FlateDecode') ? latin1(unzlibSync(raw)) : latin1(raw);
  };
  return { text, objects, streams };
}

describe('PDF export', () => {
  it('writes one page per plot page at true size, with a valid cross-reference table', () => {
    const doc = twoPages();
    const plots = doc.pages.map((_, i) => plotPage(doc, i, NO_RESOURCES));
    const pdf = exportPlotPdf(plots.map((p, i) => ({ paths: p.paths, pens: p.pens, page: doc.pages[i]! })), { title: doc.name });
    const { text, objects, streams } = readPdf(pdf);
    expect(text.startsWith('%PDF-1.4\n')).toBe(true);
    expect(objects.get(2)).toContain('/Count 2');
    expect(objects.get(4)).toContain('/MediaBox [0 0 595.276 841.89]');
    expect(objects.get(6)).toContain('/MediaBox [0 0 283.465 419.528]');
    const first = streams(5);
    expect(first).toContain('2.8346457 0 0 -2.8346457 0 841.89 cm');
    expect(first).toMatch(/20 30 m 70 30 l/);
    expect(first).toMatch(/5 5 m 5 5 l/); // a dot
    expect(first.match(/ S$/gm) ?? first.match(/^S$/gm)).toHaveLength(1);
    expect(streams(7)).toMatch(/10 10 m 30 10 l 30 20 l 10 20 l 10 10 l/);
  });

  it('encodes titles, colours and widths and stays reproducible', () => {
    const doc = twoPages();
    doc.pens[0]!.color = '#336699';
    doc.pens[0]!.width = 0.5;
    const plot = plotPage(doc, 0, NO_RESOURCES);
    const make = () => exportPlotPdf([{ ...plot, page: doc.pages[0]! }], { title: 'はがき (1)', compress: false });
    const a = make();
    expect(a).toEqual(make());
    const { objects, streams } = readPdf(a);
    expect(objects.get(3)).toContain('/Title <FEFF306F304C304D0020002800310029>');
    expect(streams(5)).toContain('0.2 0.4 0.6 RG\n0.5 w');
    expect(latin1(exportPlotPdf([{ ...plot, page: doc.pages[0]! }], { title: 'Brief (an Lena)' }))).toContain('/Title (Brief \\(an Lena\\))');
  });

  it('draws exactly the paths of the SVG export, never guides or images', () => {
    const doc = twoPages();
    doc.pages[0]!.marks = [{ kind: 'box', x: 1, y: 1, width: 5, height: 5 }];
    doc.pages[0]!.background = { kind: 'lines', spacing: 8 };
    doc.pages[0]!.layers[0]!.objects.push({ id: 'img', type: 'image', transform: identityTransform(), href: 'data:image/png;base64,AAAA', width: 10, height: 10 });
    const plot = plotPage(doc, 0, NO_RESOURCES);
    const content = readPdf(exportPlotPdf([{ ...plot, page: doc.pages[0]! }])).streams(5);
    const svg = exportPlotSvg(plot.paths, plot.pens, doc.pages[0]!);
    const pdfMoves = content.match(/ m /g)!.length;
    const svgMoves = (svg.match(/ d="([^"]*)"/g) ?? []).join('').match(/M/g)!.length;
    expect(pdfMoves).toBe(svgMoves);
    expect(pdfMoves).toBe(2);
  });

  it('refuses an empty document', () => {
    expect(() => exportPlotPdf([])).toThrow(RangeError);
  });
});

describe('batch export', () => {
  it('names page files so they sort in page order', () => {
    expect(pageFileName('Brief', 0, 9, 'svg')).toBe('Brief-1.svg');
    expect(pageFileName('Brief', 2, 12, 'gcode')).toBe('Brief-03.gcode');
  });

  it('zips files reproducibly and refuses unsafe or duplicate names', () => {
    const files = [
      { name: 'Brief-1.svg', data: '<svg/>' },
      { name: 'はがき-2.svg', data: new Uint8Array([1, 2, 3]) },
    ];
    const zip = zipFiles(files);
    expect(zip).toEqual(zipFiles(files));
    const back = unzipSync(zip);
    expect(strFromU8(back['Brief-1.svg']!)).toBe('<svg/>');
    expect([...back['はがき-2.svg']!]).toEqual([1, 2, 3]);
    expect(() => zipFiles([{ name: '../x', data: '' }])).toThrow(/Unsafe/);
    expect(() => zipFiles([{ name: '/x', data: '' }])).toThrow(/Unsafe/);
    expect(() => zipFiles([{ name: 'C:x', data: '' }])).toThrow(/Unsafe/);
    expect(() => zipFiles([{ name: '..', data: '' }])).toThrow(/Unsafe/);
    expect(Object.keys(unzipSync(zipFiles([{ name: 'a..b.svg', data: '' }])))).toEqual(['a..b.svg']);
    expect(() => zipFiles([files[0]!, files[0]!])).toThrow(/Duplicate/);
  });

  it('plots each page through the same pipeline as Plot Studio', () => {
    const doc = twoPages();
    const plain = plotPage(doc, 0, NO_RESOURCES, { optimize: false });
    const optimized = plotPage(doc, 0, NO_RESOURCES);
    expect(optimized.paths).toHaveLength(plain.paths.length);
    expect(plotPage(doc, 1, NO_RESOURCES).paths).toHaveLength(1);
    expect(() => plotPage(doc, 2, NO_RESOURCES)).toThrow(RangeError);
  });
});
