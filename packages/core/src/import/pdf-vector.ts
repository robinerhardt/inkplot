// SPDX-License-Identifier: AGPL-3.0-only
// Vector content of a PDF page, from a pdf.js operator list, as an SVG in millimetres. The SVG
// then goes through `importSvg`, so fills, pens and limits work exactly as for SVG files.
// No pdf.js code here: the caller passes the operator list and pdf.js's `OPS` table.
import { apply, compose, MM_PER_PT, scale, type Matrix } from '../geometry/index.js';

/**
 * Path commands inside a pdf.js `constructPath` operation (pdf.js calls them `DrawOPS` and does
 * not export them). The round-trip test in the web app checks them against the installed pdf.js.
 */
export const PDF_DRAW_OPS = { moveTo: 0, lineTo: 1, curveTo: 2, quadraticCurveTo: 3, closePath: 4 } as const;

export interface PdfOperatorList {
  fnArray: ArrayLike<number>;
  argsArray: ArrayLike<unknown>;
}

export interface PdfVectorPage {
  /** pdf.js `OPS`: operator names to codes. */
  ops: Readonly<Record<string, number>>;
  /** PDF user space → page points, y down: pdf.js `page.getViewport({ scale: 1 }).transform`. */
  viewportTransform: readonly number[];
  /** Page size in points (the viewport at scale 1). */
  width: number;
  height: number;
  /** Optional content (PDF layers): pdf.js `optionalContentConfig.isVisible`. Hidden content is left out. */
  isVisible?: (properties: unknown) => boolean;
}

export interface PdfVectorReport {
  /** Painted paths written to the SVG. */
  paths: number;
  segments: number;
  /** Text-showing operations: text is not converted to lines. */
  text: number;
  images: number;
  /** Shadings (not drawn) and pattern colours (shapes drawn in black). */
  other: number;
  /** White shapes left out (they would draw nothing on white paper). */
  white: number;
  /** A clip smaller than the page was ignored: clipped shapes are imported whole. */
  clipped: boolean;
  /** The page has more than `maxPaths` paths or `maxSegments` segments; the rest was left out. */
  truncated: boolean;
}

interface State {
  ctm: Matrix;
  lineWidth: number;
  stroke: string;
  fill: string;
  strokeAlpha: number;
  fillAlpha: number;
}

const num = (n: number) => {
  const s = (Math.round(n * 1000) / 1000).toString();
  return s === '-0' ? '0' : s;
};

/** A pdf.js colour (`#rrggbb`, or RGB bytes) as `#rrggbb`; anything else is black. */
function colour(v: unknown): string {
  if (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v)) return v.toLowerCase();
  if (typeof v === 'string' && /^#[0-9a-f]{3}$/i.test(v)) return ('#' + [...v.slice(1)].map((c) => c + c).join('')).toLowerCase();
  const arr = Array.isArray(v) || ArrayBuffer.isView(v) ? Array.from(v as ArrayLike<number>) : null;
  if (arr && arr.length >= 3) return '#' + arr.slice(0, 3).map((c) => Math.max(0, Math.min(255, Math.round(c))).toString(16).padStart(2, '0')).join('');
  return '#000000';
}

/** Near-white ink draws nothing on white paper. */
function isWhite(hex: string): boolean {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! > 245;
}

const IDENTITY_M: Matrix = [1, 0, 0, 1, 0, 0];

const asMatrix = (v: unknown): Matrix | null => {
  const a = Array.isArray(v) || ArrayBuffer.isView(v) ? Array.from(v as ArrayLike<number>) : null;
  return a && a.length >= 6 && a.slice(0, 6).every(Number.isFinite) ? (a.slice(0, 6) as unknown as Matrix) : null;
};

/** Whether the points of a path (in page mm through `m`) reach every edge of the page. */
function coversPage(data: ArrayLike<number>, m: Matrix, w: number, h: number): boolean {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const add = (x: number, y: number) => {
    const q = apply(m, [x, y]);
    x0 = Math.min(x0, q[0]);
    y0 = Math.min(y0, q[1]);
    x1 = Math.max(x1, q[0]);
    y1 = Math.max(y1, q[1]);
  };
  const size = [2, 2, 6, 4, 0];
  for (let k = 0; k < data.length; ) {
    const op = data[k++]!;
    const n = size[op];
    if (n === undefined) break;
    for (let j = 0; j < n; j += 2) add(data[k + j]!, data[k + j + 1]!);
    k += n;
  }
  const tol = 0.5;
  return x0 <= tol && y0 <= tol && x1 >= w - tol && y1 >= h - tol;
}

/**
 * Convert the drawing operations of one page to an SVG (in mm, y down). Strokes keep their
 * colour and width; fills are written as fills, and `importSvg` decides how to plot them.
 * Text, images and shadings are counted, not converted. Clipping is ignored.
 */
export function pdfVectorsToSvg(list: PdfOperatorList, page: PdfVectorPage, limits: { maxPaths?: number; maxSegments?: number } = {}): { svg: string; report: PdfVectorReport } {
  const maxPaths = limits.maxPaths ?? 100_000;
  const maxSegments = limits.maxSegments ?? 400_000;
  const pageW = page.width * MM_PER_PT;
  const pageH = page.height * MM_PER_PT;
  const O = page.ops;
  const view = compose(scale(MM_PER_PT), (asMatrix(page.viewportTransform) ?? [1, 0, 0, -1, 0, page.height]) as Matrix);
  const report: PdfVectorReport = { paths: 0, segments: 0, text: 0, images: 0, other: 0, white: 0, clipped: false, truncated: false };
  const out: string[] = [];
  let st: State = { ctm: IDENTITY_M, lineWidth: 1, stroke: '#000000', fill: '#000000', strokeAlpha: 1, fillAlpha: 1 };
  let pendingClip = false;
  const marked: boolean[] = [];
  let hidden = 0; // marked-content levels that are hidden
  const stack: State[] = [];
  const codes = new Map<number, string>(Object.entries(O).map(([k, v]) => [v, k]));
  const textOps = new Set(['showText', 'showSpacedText', 'nextLineShowText', 'nextLineSetSpacingShowText']);
  const imageOps = new Set(['paintImageXObject', 'paintInlineImageXObject', 'paintInlineImageXObjectGroup', 'paintImageXObjectRepeat', 'paintImageMaskXObject', 'paintImageMaskXObjectGroup', 'paintImageMaskXObjectRepeat', 'paintSolidColorImageMask']);
  const otherOps = new Set(['shadingFill', 'rawFillPath']);
  const strokeOps = new Set(['stroke', 'closeStroke', 'fillStroke', 'eoFillStroke', 'closeFillStroke', 'closeEOFillStroke']);
  const fillOps = new Set(['fill', 'eoFill', 'fillStroke', 'eoFillStroke', 'closeFillStroke', 'closeEOFillStroke']);

  const n = list.fnArray.length;
  for (let i = 0; i < n && !report.truncated; i++) {
    const name = codes.get(list.fnArray[i]!);
    const args = (list.argsArray[i] ?? []) as unknown[];
    if (!name) continue;
    if (name === 'beginMarkedContent' || name === 'beginMarkedContentProps') {
      const visible = name === 'beginMarkedContentProps' && args[0] === 'OC' ? (page.isVisible?.(args[1]) ?? true) : true;
      marked.push(visible);
      if (!visible) hidden++;
      continue;
    }
    if (name === 'endMarkedContent') {
      if (marked.pop() === false) hidden--;
      continue;
    }
    // Like pdf.js: hidden content draws nothing (state changes still apply).
    if (hidden > 0 && (name === 'constructPath' || name === 'clip' || name === 'eoClip' || textOps.has(name) || imageOps.has(name) || otherOps.has(name))) continue;
    switch (name) {
      case 'save':
        stack.push({ ...st });
        break;
      case 'restore':
        st = stack.pop() ?? st;
        break;
      case 'transform': {
        const m = asMatrix(args);
        if (m) st.ctm = compose(st.ctm, m);
        break;
      }
      case 'paintFormXObjectBegin': {
        stack.push({ ...st });
        const m = asMatrix(args[0]);
        if (m) st.ctm = compose(st.ctm, m);
        break;
      }
      case 'paintFormXObjectEnd':
      case 'endAnnotation':
      case 'endGroup':
        st = stack.pop() ?? st;
        break;
      case 'beginGroup':
        stack.push({ ...st });
        break;
      case 'beginAnnotation': {
        // Appearance streams start from the page's own user space: transform, then matrix.
        stack.push({ ...st });
        st = { ...st, ctm: compose(asMatrix(args[2]) ?? IDENTITY_M, asMatrix(args[3]) ?? IDENTITY_M), lineWidth: 1, stroke: '#000000', fill: '#000000', strokeAlpha: 1, fillAlpha: 1 };
        break;
      }
      case 'setLineWidth':
        if (typeof args[0] === 'number' && Number.isFinite(args[0])) st.lineWidth = Math.abs(args[0]);
        break;
      case 'setGState':
        for (const pair of (Array.isArray(args[0]) ? args[0] : []) as unknown[]) {
          if (!Array.isArray(pair) || typeof pair[1] !== 'number' || !Number.isFinite(pair[1])) continue;
          if (pair[0] === 'LW') st.lineWidth = Math.abs(pair[1]);
          else if (pair[0] === 'CA') st.strokeAlpha = pair[1];
          else if (pair[0] === 'ca') st.fillAlpha = pair[1];
        }
        break;
      case 'setStrokeRGBColor':
        st.stroke = colour(args.length >= 3 ? args : args[0]);
        break;
      case 'setFillRGBColor':
        st.fill = colour(args.length >= 3 ? args : args[0]);
        break;
      case 'setStrokeColorN':
        // A pattern or shading as the colour: keep the shape, in black.
        st.stroke = '#000000';
        report.other++;
        break;
      case 'setFillColorN':
        st.fill = '#000000';
        report.other++;
        break;
      case 'setStrokeTransparent':
        st.stroke = 'none';
        break;
      case 'setFillTransparent':
        st.fill = 'none';
        break;
      case 'clip':
      case 'eoClip':
        pendingClip = true;
        break;
      case 'constructPath': {
        const paint = codes.get(args[0] as number) ?? '';
        const data = (Array.isArray(args[1]) ? args[1][0] : null) as ArrayLike<number> | null;
        const m = compose(view, st.ctm);
        if (pendingClip) {
          // Most PDFs clip to the whole page; only a smaller clip can hide something.
          pendingClip = false;
          if (data && !coversPage(data, m, pageW, pageH)) report.clipped = true;
        }
        const stroke = strokeOps.has(paint) && st.stroke !== 'none' && st.strokeAlpha > 0;
        const fill = fillOps.has(paint) && st.fill !== 'none' && st.fillAlpha > 0;
        if (!data || (!stroke && !fill)) break;
        const whiteStroke = stroke && isWhite(st.stroke);
        const whiteFill = fill && isWhite(st.fill);
        if ((!stroke || whiteStroke) && (!fill || whiteFill)) {
          report.white++;
          break;
        }
        if (report.paths >= maxPaths) {
          report.truncated = true;
          break;
        }
        const p = (x: number, y: number) => {
          const q = apply(m, [x, y]);
          return `${num(q[0])} ${num(q[1])}`;
        };
        const d: string[] = [];
        for (let k = 0; k < data.length; ) {
          const op = data[k++];
          if (op === PDF_DRAW_OPS.moveTo) {
            d.push('M' + p(data[k]!, data[k + 1]!));
            k += 2;
          } else if (op === PDF_DRAW_OPS.lineTo) {
            d.push('L' + p(data[k]!, data[k + 1]!));
            k += 2;
          } else if (op === PDF_DRAW_OPS.curveTo) {
            d.push(`C${p(data[k]!, data[k + 1]!)} ${p(data[k + 2]!, data[k + 3]!)} ${p(data[k + 4]!, data[k + 5]!)}`);
            k += 6;
          } else if (op === PDF_DRAW_OPS.quadraticCurveTo) {
            d.push(`Q${p(data[k]!, data[k + 1]!)} ${p(data[k + 2]!, data[k + 3]!)}`);
            k += 4;
          } else if (op === PDF_DRAW_OPS.closePath) d.push('Z');
          else break; // unknown command: stop rather than misread the rest
          if (++report.segments >= maxSegments) {
            report.truncated = true;
            break;
          }
        }
        if (!d.length || d[0]![0] !== 'M') break;
        if (paint.startsWith('close') && d[d.length - 1] !== 'Z') d.push('Z');
        // Line widths scale with the transform (PDF: the user space unit at the time of painting).
        const k = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
        const width = Math.max(0.05, st.lineWidth * k);
        const attrs = [
          `d="${d.join('')}"`,
          stroke && !whiteStroke ? `stroke="${st.stroke}" stroke-width="${num(width)}"` : 'stroke="none"',
          fill && !whiteFill ? `fill="${st.fill}"${paint.startsWith('eo') || paint === 'closeEOFillStroke' ? ' fill-rule="evenodd"' : ''}` : 'fill="none"',
        ];
        out.push(`<path ${attrs.join(' ')}/>`);
        report.paths++;
        break;
      }
      default:
        if (textOps.has(name)) report.text++;
        else if (imageOps.has(name)) report.images++;
        else if (otherOps.has(name)) report.other++;
    }
  }
  const w = num(pageW);
  const h = num(pageH);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}mm" height="${h}mm" viewBox="0 0 ${w} ${h}">${out.join('')}</svg>`;
  return { svg, report };
}
