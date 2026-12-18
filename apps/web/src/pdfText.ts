// SPDX-License-Identifier: AGPL-3.0-only
import { identityTransform, MM_PER_PT, newId, type FontRef, type TextObject } from '@inkplot/core';
import type { PDFPageProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { TextContent, TextItem } from 'pdfjs-dist/types/src/display/api';

export interface PdfLine {
  text: string;
  x: number;
  y: number;
  em: number;
  vertical: boolean;
  end: number;
}
export interface PdfText {
  lines: PdfLine[];
  body: string;
  uncertain: boolean;
}
export const MAX_PDF_TEXT = 100_000;

// Project PDF baselines into the same rotated, cropped viewport as the drawing.
// Keep each reconstructed line independently editable. Never infer text from pixels.
export function reconstruct(items: TextItem[], matrix: number[]): PdfText {
  const [a, b, c, d, e, f] = matrix as [number, number, number, number, number, number];
  const unit = Math.hypot(a, b) * MM_PER_PT;
  let uncertain = false;
  const runs: PdfLine[] = [];
  for (const item of items) {
    if (!item.str.trim()) continue;
    const [u, v, , , px, py] = item.transform as number[];
    const x = (a * px! + c * py! + e) * MM_PER_PT;
    const y = (b * px! + d * py! + f) * MM_PER_PT;
    const em = Math.hypot(u!, v!) * unit;
    const dx = a * u! + c * v!, dy = b * u! + d * v!;
    const vertical = item.dir === 'ttb';
    const end = (vertical ? y : x) + (vertical ? item.height : item.width) * unit;
    if (![x, y, em, end].every(Number.isFinite) || em < 0.1 || em > 500 || Math.max(Math.abs(x), Math.abs(y)) > 10000) {
      uncertain = true;
      continue;
    }
    if (item.dir === 'rtl' || dx <= 0 || Math.abs(dy) > 0.05 * dx || /[\uFFFD\uE000-\uF8FF]/u.test(item.str)) uncertain = true;
    runs.push({ text: item.str.normalize('NFC'), x, y, end, em, vertical });
  }
  const lines: PdfLine[] = [];
  const mixed = runs.some(r => r.vertical) && runs.some(r => !r.vertical);
  // Mixed directions retain PDF stream order. Within a uniform page group by
  // baseline before sorting words, so small baseline differences do not swap words.
  const baseline = (r: PdfLine) => r.vertical ? -r.x : r.y;
  const start = (r: PdfLine) => r.vertical ? r.y : r.x;
  if (!mixed) runs.sort((l, r) => baseline(l) - baseline(r));
  for (let i = 0; i < runs.length;) {
    const first = runs[i++]!;
    const row = [first];
    while (i < runs.length && runs[i]!.vertical === first.vertical && Math.abs(baseline(runs[i]!) - baseline(first)) < first.em * 0.28) row.push(runs[i++]!);
    row.sort((l, r) => start(l) - start(r));
    let line: PdfLine | undefined;
    for (const run of row) {
      const gap = start(run) - (line?.end ?? 0);
      if (!line || gap > 2 * run.em) {
        if (line) uncertain = true;
        line = { ...run };
        lines.push(line);
      } else {
        if (gap < -run.em * 0.3) uncertain = true;
        const space = gap > run.em * 0.14 && !line.text.endsWith(' ') && !run.text.startsWith(' ');
        line.text += (space ? ' ' : '') + run.text;
        line.end = Math.max(line.end, run.end);
      }
    }
  }
  const body = lines.map((line, i) => {
    const prev = lines[i - 1];
    const paragraph = prev && (prev.vertical !== line.vertical || baseline(line) - baseline(prev) > 1.65 * prev.em);
    return (paragraph ? '\n' : '') + line.text;
  }).join('\n');
  return { lines, body, uncertain: uncertain || mixed };
}

export async function extractPdfText(page: PDFPageProxy, remaining: number): Promise<PdfText | null> {
  const reader = page.streamTextContent().getReader();
  const items: TextItem[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      for (const item of (value as TextContent).items) {
        if (!('str' in item)) continue;
        length += item.str.length;
        if (length > remaining || items.length >= 25_000) {
          await reader.cancel();
          return null;
        }
        items.push(item);
      }
    }
  } finally {
    reader.releaseLock();
  }
  const data = reconstruct(items, page.getViewport({ scale: 1 }).transform);
  return data.body.length > remaining || data.lines.length > 3000 ? null : data;
}

export function asTextObjects(data: PdfText, font: FontRef): TextObject[] {
  return data.lines.map(({ x, y, text, em, vertical }, seed) => ({
    type: 'text', id: newId('txt'), text, font, align: 'left', lineHeight: 1, width: 0,
    xHeight: Math.max(0.1, em * 0.48), writingMode: vertical ? 'vertical' : 'horizontal',
    transform: identityTransform(vertical ? x - em / 2 : x, vertical ? y : y - em * 0.8),
    variation: { preset: font.kind === 'handwriting' ? 'natural' : 'exact', intensity: 1, seed },
  }));
}
