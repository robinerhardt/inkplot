// SPDX-License-Identifier: AGPL-3.0-only
import { zlibSync } from 'fflate';
import type { Pen } from '../document/types.js';
import type { PlotPath } from './collect.js';

export interface PdfPageInput {
  paths: readonly PlotPath[];
  pens: readonly Pen[];
  /** Page size in mm. */
  page: { width: number; height: number };
}

export interface PdfOptions {
  title?: string;
  /** Written as the creation date when given (left out by default, so output is reproducible). */
  date?: Date;
  /** Deflate the page contents (default true). */
  compress?: boolean;
}

const PT_PER_MM = 72 / 25.4;

/** A number for PDF syntax: at most three decimals, never exponent notation. */
function num(n: number): string {
  if (!Number.isFinite(n)) throw new RangeError('PDF coordinates must be finite');
  const s = n.toFixed(3).replace(/\.?0+$/, '');
  return s === '-0' ? '0' : s;
}

/** `#rgb` / `#rrggbb` as PDF RGB components; anything else is black. */
function rgb(color: string): string {
  let hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim())?.[1] ?? '000000';
  if (hex.length === 3) hex = [...hex].map((c) => c + c).join('');
  return [0, 2, 4].map((i) => num(parseInt(hex.slice(i, i + 2), 16) / 255)).join(' ');
}

/** A PDF text string: literal when plain ASCII, otherwise UTF-16BE with a byte order mark. */
function pdfText(s: string): string {
  if (/^[\x20-\x7e]*$/.test(s)) return `(${s.replace(/[\\()]/g, (c) => '\\' + c)})`;
  let hex = 'FEFF';
  for (let i = 0; i < s.length; i++) hex += s.charCodeAt(i).toString(16).padStart(4, '0').toUpperCase();
  return `<${hex}>`;
}

function pdfDate(d: Date): string {
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `(D:${p(d.getUTCFullYear(), 4)}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z)`;
}

/** Bytes of a string whose characters are all below U+0100. */
function latin1(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}

/**
 * Page contents: millimetre coordinates with y down (the `cm` maps them to PDF points), the paths
 * stroked in plot order with round caps and joins, one colour and width per pen.
 */
function pageContent(input: PdfPageInput): string {
  // The scale needs more digits than coordinates: 2.835 instead of 2.8346457 would be 0.04 mm off on A4.
  const k = PT_PER_MM.toFixed(7);
  const out: string[] = ['q', `${k} 0 0 -${k} 0 ${num(input.page.height * PT_PER_MM)} cm`, '1 J 1 j'];
  const pens = new Map(input.pens.map((p) => [p.id, p]));
  let current: string | undefined;
  let open = false;
  for (const path of input.paths) {
    if (!path.points.length) continue;
    if (path.penId !== current) {
      if (open) out.push('S');
      current = path.penId;
      const pen = pens.get(path.penId);
      out.push(`${rgb(pen?.color ?? '#000000')} RG`, `${num(Math.max(0, pen?.width ?? 0.4))} w`);
    }
    const [first, ...rest] = path.points;
    const parts = [`${num(first![0])} ${num(first![1])} m`];
    // A single point is a zero-length line, drawn as a dot thanks to the round cap.
    for (const q of rest.length ? rest : [first!]) parts.push(`${num(q[0])} ${num(q[1])} l`);
    out.push(parts.join(' '));
    open = true;
  }
  if (open) out.push('S');
  out.push('Q');
  return out.join('\n') + '\n';
}

/**
 * Export plot paths as a vector PDF, one page per input page at true size. It shows exactly the
 * lines the plotter draws (the same paths as the SVG and G-code exports): no guides, no images.
 */
export function exportPlotPdf(pages: readonly PdfPageInput[], opts: PdfOptions = {}): Uint8Array<ArrayBuffer> {
  if (!pages.length) throw new RangeError('A PDF needs at least one page');
  const compress = opts.compress ?? true;
  const chunks: Uint8Array[] = [];
  let length = 0;
  const offsets: number[] = [];
  const write = (part: string | Uint8Array) => {
    const bytes = typeof part === 'string' ? latin1(part) : part;
    chunks.push(bytes);
    length += bytes.length;
  };
  const object = (n: number, body: string | (() => void)) => {
    offsets[n] = length;
    write(`${n} 0 obj\n`);
    if (typeof body === 'string') write(body);
    else body();
    write('\nendobj\n');
  };

  // The second line marks the file as binary for transfer tools.
  write('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n');
  const pageObj = (i: number) => 4 + i * 2;
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(2, `<< /Type /Pages /Kids [${pages.map((_, i) => `${pageObj(i)} 0 R`).join(' ')}] /Count ${pages.length} >>`);
  const info = [`/Producer (InkPlot)`, `/Creator (InkPlot)`];
  if (opts.title) info.unshift(`/Title ${pdfText(opts.title)}`);
  if (opts.date) info.push(`/CreationDate ${pdfDate(opts.date)}`);
  object(3, `<< ${info.join(' ')} >>`);
  pages.forEach((input, i) => {
    const { width, height } = input.page;
    if (!(width > 0 && height > 0)) throw new RangeError(`Page ${i + 1} has no size`);
    object(pageObj(i), `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(width * PT_PER_MM)} ${num(height * PT_PER_MM)}] /Resources << >> /Contents ${pageObj(i) + 1} 0 R >>`);
    const raw = latin1(pageContent(input));
    const data = compress ? zlibSync(raw, { level: 6 }) : raw;
    object(pageObj(i) + 1, () => {
      write(`<< /Length ${data.length}${compress ? ' /Filter /FlateDecode' : ''} >>\nstream\n`);
      write(data);
      write('\nendstream');
    });
  });

  const size = pageObj(pages.length);
  const xref = length;
  write(`xref\n0 ${size}\n0000000000 65535 f \n`);
  for (let n = 1; n < size; n++) write(`${String(offsets[n]).padStart(10, '0')} 00000 n \n`);
  write(`trailer\n<< /Size ${size} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`);

  const out = new Uint8Array(length);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}
