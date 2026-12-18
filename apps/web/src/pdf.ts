// SPDX-License-Identifier: AGPL-3.0-only
// PDF pages for import, read with pdf.js (Apache-2.0) in this browser tab and its worker. pdf.js is
// loaded only when a PDF is opened. Its character maps and image decoders are served by InkPlot
// itself under ./pdfjs/ (see vite.config.ts), so nothing is fetched from anywhere else.
import { MM_PER_PT, pdfVectorsToSvg, type PdfVectorReport } from '@inkplot/core';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';

// The legacy build: the modern one needs very recent browsers (it uses Map.getOrInsertComputed).
type PdfJs = typeof import('pdfjs-dist/legacy/build/pdf.mjs');
let loading: Promise<PdfJs> | null = null;

export function loadPdfJs(): Promise<PdfJs> {
  loading ??= Promise.all([import('pdfjs-dist/legacy/build/pdf.mjs'), import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')])
    .then(([lib, worker]) => {
      lib.GlobalWorkerOptions.workerSrc = worker.default;
      return lib;
    })
    .catch((e: unknown) => {
      loading = null;
      throw e;
    });
  return loading;
}

export const MAX_PDF_BYTES = 128 * 1024 * 1024;

export interface OpenPdf {
  lib: PdfJs;
  doc: PDFDocumentProxy;
}

/** pdf.js's own error names: a password, a damaged file. */
export function pdfErrorKind(e: unknown): 'password' | 'invalid' | null {
  const name = (e as { name?: unknown })?.name;
  if (name === 'PasswordException') return 'password';
  if (name === 'InvalidPDFException') return 'invalid';
  return null;
}

export async function openPdf(bytes: Uint8Array): Promise<OpenPdf> {
  const lib = await loadPdfJs();
  const base = new URL('pdfjs/', document.baseURI).href;
  const task = lib.getDocument({
    data: bytes.slice(), // pdf.js hands the buffer to its worker
    cMapUrl: `${base}cmaps/`,
    cMapPacked: true,
    // The CSP allows no WebAssembly: pdf.js then uses its JavaScript decoders from this folder.
    wasmUrl: `${base}wasm/`,
    useWasm: false,
    enableXfa: false,
    maxImageSize: 50_000_000,
    stopAtErrors: false,
    verbosity: lib.VerbosityLevel.ERRORS,
  });
  return { lib, doc: await task.promise };
}

export function pageSizeMm(page: PDFPageProxy): { width: number; height: number } {
  const v = page.getViewport({ scale: 1 });
  return { width: v.width * MM_PER_PT, height: v.height * MM_PER_PT };
}

/** A page's drawing as an SVG in mm (see `pdfVectorsToSvg`); hidden PDF layers are left out. */
export async function pageVectors(lib: Pick<PdfJs, 'OPS'>, doc: PDFDocumentProxy, page: PDFPageProxy): Promise<{ svg: string; report: PdfVectorReport }> {
  const v = page.getViewport({ scale: 1 });
  const [list, config] = await Promise.all([page.getOperatorList(), doc.getOptionalContentConfig()]);
  return pdfVectorsToSvg(list, {
    ops: lib.OPS,
    viewportTransform: v.transform,
    width: v.width,
    height: v.height,
    isVisible: (p) => config.isVisible(p as Parameters<typeof config.isVisible>[0]),
  });
}

const MAX_SIDE_PX = 2480;

/**
 * Render a page as a picture (white paper, 150 dpi, at most 2480 px a side): PNG or JPEG,
 * whichever is smaller. `width`/`height` are the page size in mm.
 */
export async function renderPage(page: PDFPageProxy, dpi = 150): Promise<{ href: string; width: number; height: number; px: [number, number] }> {
  const canvas = await renderCanvas(page, dpi);
  const v1 = page.getViewport({ scale: 1 });
  try {
    const png = canvas.toDataURL('image/png');
    const jpeg = canvas.toDataURL('image/jpeg', 0.88);
    return { href: jpeg.length < png.length ? jpeg : png, width: v1.width * MM_PER_PT, height: v1.height * MM_PER_PT, px: [canvas.width, canvas.height] };
  } finally { canvas.width = canvas.height = 0; }
}

/** The caller owns the canvas. Scans are traced before lossy encoding. */
export async function renderCanvas(page: PDFPageProxy, dpi = 150) {
  const v1 = page.getViewport({ scale: 1 });
  const scale = Math.min(dpi / 72, MAX_SIDE_PX / Math.max(v1.width, v1.height));
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  try {
    await page.render({ canvas, viewport, background: '#ffffff' }).promise;
    return canvas;
  } catch (e) {
    canvas.width = canvas.height = 0;
    throw e;
  }
}

/** A small preview for the page list. */
export async function renderThumb(page: PDFPageProxy, widthPx = 160): Promise<string> {
  const v1 = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: Math.min(widthPx / v1.width, 320 / v1.height) });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  try {
    await page.render({ canvas, viewport, background: '#ffffff' }).promise;
    return canvas.toDataURL('image/jpeg', 0.8);
  } finally {
    canvas.width = canvas.height = 0;
  }
}
