// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { importSvg, PDF_DRAW_OPS as D, pdfVectorsToSvg, type PdfOperatorList } from '../src/index.js';

// pdf.js operator names with codes as in pdf.js 6 (only the names matter to the converter).
const OPS = {
  setLineWidth: 2,
  setGState: 9,
  save: 10,
  restore: 11,
  transform: 12,
  stroke: 20,
  closeStroke: 21,
  fill: 22,
  eoFill: 23,
  fillStroke: 24,
  endPath: 28,
  clip: 29,
  showText: 44,
  setFillColorN: 55,
  setStrokeRGBColor: 58,
  setFillRGBColor: 59,
  shadingFill: 62,
  paintFormXObjectBegin: 74,
  paintFormXObjectEnd: 75,
  beginMarkedContent: 69,
  beginMarkedContentProps: 70,
  endMarkedContent: 71,
  beginAnnotation: 80,
  endAnnotation: 81,
  paintImageXObject: 85,
  constructPath: 91,
};
type Op = [keyof typeof OPS, unknown[]?];
const W = 595.276; // A4 in pt
const H = 841.89;
const page = { ops: OPS, viewportTransform: [1, 0, 0, -1, 0, H], width: W, height: H };
const list = (ops: Op[]): PdfOperatorList => ({ fnArray: ops.map(([n]) => OPS[n]), argsArray: ops.map(([, a]) => a ?? null) });
const path = (paint: keyof typeof OPS, ...data: number[]): Op => ['constructPath', [OPS[paint], [new Float32Array(data)], null]];
const paths = (svg: string) => [...svg.matchAll(/<path ([^>]*)\/>/g)].map((m) => m[1]!);

describe('pdfVectorsToSvg', () => {
  it('converts strokes to mm with y down, colour and width', () => {
    const { svg, report } = pdfVectorsToSvg(list([['setStrokeRGBColor', ['#FF0000']], ['setLineWidth', [2]], path('stroke', D.moveTo, 0, 0, D.lineTo, 100, 100)]), page);
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" width="210mm" height="297mm" viewBox="0 0 210 297">/);
    expect(paths(svg)).toEqual(['d="M0 297L35.278 261.722" stroke="#ff0000" stroke-width="0.706" fill="none"']);
    expect(report).toMatchObject({ paths: 1, segments: 2, text: 0, images: 0, white: 0, clipped: false, truncated: false });
  });

  it('follows transforms, save and restore, curves and closing', () => {
    const { svg } = pdfVectorsToSvg(
      list([
        ['save'],
        ['transform', [2, 0, 0, 2, 72, 72]],
        path('closeStroke', D.moveTo, 0, 0, D.curveTo, 0, 36, 36, 36, 36, 0, D.quadraticCurveTo, 18, -18, 0, 0),
        ['restore'],
        path('stroke', D.moveTo, 0, 0, D.lineTo, 72, 0, D.closePath),
      ]),
      page,
    );
    const [a, b] = paths(svg);
    // (0,0) → 72 pt from the left and bottom = 25.4 mm; 36 user units × 2 = 72 pt = 25.4 mm.
    expect(a).toContain('d="M25.4 271.6C25.4 246.2 50.8 246.2 50.8 271.6Q38.1 284.3 25.4 271.6Z"');
    expect(a).toContain('stroke-width="0.706"'); // 1 pt scaled by 2
    expect(b).toContain('d="M0 297L25.4 297Z"');
  });

  it('keeps fills for the SVG importer and leaves out white and transparent paint', () => {
    const { svg, report } = pdfVectorsToSvg(
      list([
        ['setFillRGBColor', ['#ffffff']],
        path('fill', D.moveTo, 0, 0, D.lineTo, W, 0, D.lineTo, W, H, D.lineTo, 0, H, D.closePath),
        ['setFillRGBColor', [0, 0, 255]],
        path('eoFill', D.moveTo, 10, 10, D.lineTo, 20, 10, D.lineTo, 20, 20, D.closePath),
        ['setGState', [[['ca', 0]]]],
        path('fill', D.moveTo, 30, 30, D.lineTo, 40, 30, D.lineTo, 40, 40, D.closePath),
        ['setGState', [[['ca', 1], ['LW', 4]]]],
        ['setStrokeRGBColor', ['#fefefe']],
        path('fillStroke', D.moveTo, 50, 50, D.lineTo, 60, 50, D.lineTo, 60, 60, D.closePath),
      ]),
      page,
    );
    const ps = paths(svg);
    expect(ps).toHaveLength(2);
    expect(ps[0]).toContain('stroke="none" fill="#0000ff" fill-rule="evenodd"');
    expect(ps[1]).toContain('stroke="none" fill="#0000ff"'); // the white stroke is left out, the fill kept
    expect(report.white).toBe(1);
  });

  it('counts what it does not convert', () => {
    const { report } = pdfVectorsToSvg(
      list([['showText', [[]]], ['showText', [[]]], ['paintImageXObject', ['img_1', 10, 10]], ['shadingFill', ['sh']], ['setFillColorN', ['TilingPattern']], path('fill', D.moveTo, 1, 1, D.lineTo, 2, 2, D.lineTo, 1, 2)]),
      page,
    );
    expect(report).toMatchObject({ text: 2, images: 1, other: 2, paths: 1 });
  });

  it('reports clips only when they are smaller than the page', () => {
    const fullPage = pdfVectorsToSvg(list([['clip'], path('endPath', D.moveTo, 0, 0, D.lineTo, W, 0, D.lineTo, W, H, D.lineTo, 0, H, D.closePath)]), page);
    expect(fullPage.report.clipped).toBe(false);
    const smaller = pdfVectorsToSvg(list([['clip'], path('endPath', D.moveTo, 0, 0, D.lineTo, 100, 0, D.lineTo, 100, 100, D.closePath)]), page);
    expect(smaller.report.clipped).toBe(true);
    expect(smaller.report.paths).toBe(0);
  });

  it('draws annotation appearances from the page space and forms with their matrix', () => {
    const { svg } = pdfVectorsToSvg(
      list([
        ['transform', [0.5, 0, 0, 0.5, 0, 0]],
        ['beginAnnotation', ['a1', [0, 0, 100, 100], [1, 0, 0, 1, 72, 0], [1, 0, 0, 1, 0, 0], false]],
        path('stroke', D.moveTo, 0, 0, D.lineTo, 72, 0),
        ['endAnnotation'],
        ['paintFormXObjectBegin', [[1, 0, 0, 1, 144, 0], [0, 0, 10, 10]]],
        path('stroke', D.moveTo, 0, 0, D.lineTo, 72, 0),
        ['paintFormXObjectEnd'],
      ]),
      page,
    );
    const [annot, form] = paths(svg);
    expect(annot).toContain('d="M25.4 297L50.8 297"'); // not scaled by the page's 0.5
    expect(form).toContain('d="M25.4 297L38.1 297"'); // (144 + x) × 0.5
  });

  it('leaves out hidden optional content (PDF layers)', () => {
    const ops: Op[] = [
      ['beginMarkedContentProps', ['OC', { id: 'hidden-layer' }]],
      ['beginMarkedContent', ['Span']],
      path('stroke', D.moveTo, 0, 0, D.lineTo, 10, 0),
      ['showText', [[]]],
      ['endMarkedContent'],
      ['endMarkedContent'],
      ['beginMarkedContentProps', ['OC', { id: 'visible-layer' }]],
      path('stroke', D.moveTo, 0, 0, D.lineTo, 20, 0),
      ['endMarkedContent'],
      path('stroke', D.moveTo, 0, 0, D.lineTo, 30, 0),
    ];
    const isVisible = (p: unknown) => (p as { id: string }).id !== 'hidden-layer';
    const { report } = pdfVectorsToSvg(list(ops), { ...page, isVisible });
    expect(report).toMatchObject({ paths: 2, text: 0 });
    expect(pdfVectorsToSvg(list(ops), page).report).toMatchObject({ paths: 3, text: 1 });
  });

  it('stops at the limits and says so', () => {
    const ops: Op[] = Array.from({ length: 5 }, (_, i) => path('stroke', D.moveTo, i, 0, D.lineTo, i, 10));
    const { report } = pdfVectorsToSvg(list(ops), page, { maxPaths: 3 });
    expect(report).toMatchObject({ paths: 3, truncated: true });
    expect(pdfVectorsToSvg(list(ops), page, { maxSegments: 4 }).report).toMatchObject({ segments: 4, truncated: true });
  });

  it('feeds the SVG importer at true size', () => {
    const { svg } = pdfVectorsToSvg(list([['setStrokeRGBColor', ['#ff0000']], path('stroke', D.moveTo, 0, 0, D.lineTo, 100, 100), path('fill', D.moveTo, 10, 10, D.lineTo, 20, 10, D.lineTo, 20, 20, D.closePath)]), page);
    const r = importSvg(svg, { pens: [{ id: 'pen_1', name: 'Black', color: '#000000', width: 0.4 }] });
    expect(r.report.widthMm).toBeCloseTo(210, 3);
    expect(r.report.heightMm).toBeCloseTo(297, 3);
    expect(r.report.imported).toBe(2);
    expect(r.pens.map((p) => p.color)).toEqual(['#000000', '#ff0000']);
  });
});
