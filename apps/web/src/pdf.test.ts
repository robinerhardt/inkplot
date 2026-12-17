// SPDX-License-Identifier: AGPL-3.0-only
// PDF import against the real pdf.js (in Node), with synthetic PDFs only.
import { exportPlotPdf, importSvg, MM_PER_PT, type Pen, type PlotPath } from '@inkplot/core';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { beforeAll, describe, expect, it } from 'vitest';
import { pageVectors } from './pdf';

beforeAll(async () => {
  // pdf.js runs its worker code in this thread when it finds it here.
  // @ts-expect-error -- pdf.js ships no types for the worker module
  (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
});

const open = (data: Uint8Array) => pdfjs.getDocument({ data, verbosity: pdfjs.VerbosityLevel.ERRORS, useSystemFonts: false, isOffscreenCanvasSupported: false }).promise;

/** A minimal PDF (ASCII only) with one content stream per page. */
function makePdf(pages: { box: [number, number]; content: string; rotate?: number }[]): Uint8Array {
  const objs: string[] = ['<< /Type /Catalog /Pages 2 0 R >>', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  const kids: string[] = [];
  for (const p of pages) {
    const pageNo = objs.length + 1;
    kids.push(`${pageNo} 0 R`);
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${p.box[0]} ${p.box[1]}]${p.rotate ? ` /Rotate ${p.rotate}` : ''} /Resources << /Font << /F1 3 0 R >> >> /Contents ${pageNo + 1} 0 R >>`);
    objs.push(`<< /Length ${p.content.length} >>\nstream\n${p.content}\nendstream`);
  }
  objs[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pages.length} >>`;
  let out = '%PDF-1.4\n';
  const offsets = objs.map((o, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

/** Points of each SVG path (M/L only) and its attributes. */
function svgLines(svg: string) {
  return [...svg.matchAll(/<path d="([^"]*)" ([^>]*)\/>/g)].map((m) => ({
    points: [...m[1]!.matchAll(/[ML]([-\d.]+) ([-\d.]+)/g)].map((q) => [Number(q[1]), Number(q[2])]),
    attrs: m[2]!,
  }));
}

describe('PDF import with pdf.js', () => {
  it('reads back what InkPlot exports as PDF, at the same positions', async () => {
    const pens: Pen[] = [
      { id: 'pen_a', name: 'Black', color: '#111111', width: 0.4 },
      { id: 'pen_b', name: 'Blue', color: '#1d4ed8', width: 0.7 },
    ];
    const line = (penId: string, points: [number, number][]): PlotPath => ({ points, penId, sourceId: 's', preserveDirection: false, orderGroup: 'g', role: 'outline' });
    const paths = [
      line('pen_a', [
        [20, 30],
        [60.5, 30],
        [60.5, 80.25],
      ]),
      line('pen_b', [
        [100, 150],
        [120, 190],
      ]),
    ];
    const bytes = exportPlotPdf([{ paths, pens, page: { width: 148, height: 210 } }]);
    const doc = await open(bytes);
    const page = await doc.getPage(1);
    const { svg, report } = await pageVectors(pdfjs, doc, page);
    expect(report).toMatchObject({ paths: 2, text: 0, images: 0, truncated: false });
    expect(svg).toContain('width="148mm" height="210mm"');
    const lines = svgLines(svg);
    expect(lines).toHaveLength(2);
    lines.forEach((l, i) => {
      expect(l.points).toHaveLength(paths[i]!.points.length);
      l.points.forEach((q, j) => {
        expect(q[0]).toBeCloseTo(paths[i]!.points[j]![0], 2);
        expect(q[1]).toBeCloseTo(paths[i]!.points[j]![1], 2);
      });
    });
    expect(lines[0]!.attrs).toContain('stroke="#111111" stroke-width="0.4"');
    expect(lines[1]!.attrs).toContain('stroke="#1d4ed8" stroke-width="0.7"');
    await doc.loadingTask.destroy();
  });

  it('converts curves, rectangles and fills, and counts text', async () => {
    const content = ['0 0 1 RG 2 w 10 10 m 50 90 l S', '1 0 0 rg 60 10 30 30 re f', '0 g 100 10 m 100 50 140 50 140 10 c h f', 'BT /F1 12 Tf 150 50 Td (Hi) Tj ET'].join('\n');
    const doc = await open(makePdf([{ box: [200, 100], content }]));
    const { svg, report } = await pageVectors(pdfjs, doc, await doc.getPage(1));
    expect(report).toMatchObject({ paths: 3, text: 1 });
    const mm = (pt: number) => Math.round(pt * MM_PER_PT * 1000) / 1000;
    expect(svg).toContain(`d="M${mm(10)} ${mm(90)}L${mm(50)} ${mm(10)}" stroke="#0000ff" stroke-width="0.706" fill="none"`);
    expect(svg).toMatch(/fill="#ff0000"/);
    expect(svg).toContain(`C${mm(100)} ${mm(50)} ${mm(140)} ${mm(50)} ${mm(140)} ${mm(90)}`);
    const r = importSvg(svg, { fillStrategy: 'outline' });
    expect(r.report.imported).toBe(3);
    expect(r.report.widthMm).toBeCloseTo(mm(200), 2);
    await doc.loadingTask.destroy();
  });

  it('places rotated pages like pdf.js does', async () => {
    const doc = await open(makePdf([{ box: [200, 100], rotate: 90, content: '0 G 1 w 10 20 m 30 20 l S' }]));
    const page = await doc.getPage(1);
    const { svg } = await pageVectors(pdfjs, doc, page);
    expect(svg).toContain(`width="${Math.round(100 * MM_PER_PT * 1000) / 1000}mm"`);
    const v = page.getViewport({ scale: 1 });
    const [[x0, y0], [x1, y1]] = svgLines(svg)[0]!.points as [[number, number], [number, number]];
    const a = v.convertToViewportPoint(10, 20);
    const b = v.convertToViewportPoint(30, 20);
    expect(x0).toBeCloseTo(a[0]! * MM_PER_PT, 2);
    expect(y0).toBeCloseTo(a[1]! * MM_PER_PT, 2);
    expect(x1).toBeCloseTo(b[0]! * MM_PER_PT, 2);
    expect(y1).toBeCloseTo(b[1]! * MM_PER_PT, 2);
    await doc.loadingTask.destroy();
  });

  it('uses the path commands pdf.js uses', async () => {
    // PDF_DRAW_OPS mirrors pdf.js's internal DrawOPS; a change there shows up here.
    const doc = await open(makePdf([{ box: [100, 100], content: '0 G 10 10 m 20 20 l 30 10 40 10 50 20 c h S' }]));
    const list = await (await doc.getPage(1)).getOperatorList();
    const i = Array.from(list.fnArray).indexOf(pdfjs.OPS.constructPath);
    const [, [data]] = list.argsArray[i] as [number, [ArrayLike<number>]];
    expect(Array.from(data)).toEqual([0, 10, 10, 1, 20, 20, 2, 30, 10, 40, 10, 50, 20, 4]);
    await doc.loadingTask.destroy();
  });
});
