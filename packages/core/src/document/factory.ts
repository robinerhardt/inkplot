// SPDX-License-Identifier: AGPL-3.0-only
import { compose, rotateDeg, scale, translate, type Matrix } from '../geometry/index.js';
import { newId } from '../random.js';
import {
  DOCUMENT_FORMAT,
  DOCUMENT_VERSION,
  type DocObject,
  type DocumentSummary,
  type InkDocument,
  type Layer,
  type Margins,
  type Page,
  type Pen,
  type Transform,
} from './types.js';

export interface PaperSize {
  id: string;
  label: string;
  width: number;
  height: number;
}

export const PAPER_SIZES: readonly PaperSize[] = [
  { id: 'A3', label: 'A3', width: 297, height: 420 },
  { id: 'A4', label: 'A4', width: 210, height: 297 },
  { id: 'A5', label: 'A5', width: 148, height: 210 },
  { id: 'A6', label: 'A6', width: 105, height: 148 },
  { id: 'Letter', label: 'US Letter', width: 215.9, height: 279.4 },
  { id: 'Legal', label: 'US Legal', width: 215.9, height: 355.6 },
  { id: 'B4', label: 'B4 (JIS)', width: 257, height: 364 },
  { id: 'B5', label: 'B5 (JIS)', width: 182, height: 257 },
  { id: 'B6', label: 'B6 (JIS)', width: 128, height: 182 },
  { id: 'Hagaki', label: 'はがき (Hagaki)', width: 100, height: 148 },
  { id: 'DL', label: 'DL', width: 110, height: 220 },
  { id: 'C5', label: 'C5', width: 162, height: 229 },
  { id: 'C6', label: 'C6', width: 114, height: 162 },
  { id: 'US10', label: 'US #10', width: 104.8, height: 241.3 },
  { id: 'Naga3', label: '長形3号 (Naga 3)', width: 120, height: 235 },
  { id: 'Naga4', label: '長形4号 (Naga 4)', width: 90, height: 205 },
];

export function findPaperSize(width: number, height: number): { size: PaperSize; landscape: boolean } | null {
  for (const size of PAPER_SIZES) {
    if (Math.abs(size.width - width) < 0.6 && Math.abs(size.height - height) < 0.6) return { size, landscape: false };
    if (Math.abs(size.width - height) < 0.6 && Math.abs(size.height - width) < 0.6) return { size, landscape: true };
  }
  return null;
}

export const DEFAULT_MARGINS: Margins = { top: 15, right: 15, bottom: 15, left: 20 };

export const DEFAULT_PEN: Pen = { id: 'pen_default', name: 'Black fineliner', color: '#1f2937', width: 0.4 };

/**
 * Names the core gives to the layers and pens it creates. They are stored in documents, so user
 * interfaces pass names in the user's language; the defaults are English.
 */
export interface DefaultNames {
  /** The first layer of a new page. */
  layer: string;
  /** The pen of a new document. */
  pen: string;
  /** A pen made for a colour found in an imported file. */
  colourPen(color: string): string;
  /** Goodnotes pages: the layer with the handwriting. */
  handwritingLayer: string;
  /** Goodnotes pages: the layer with the shapes. */
  shapesLayer: string;
}

export const ENGLISH_NAMES: DefaultNames = {
  layer: 'Layer 1',
  pen: DEFAULT_PEN.name,
  colourPen: (color) => `Pen ${color}`,
  handwritingLayer: 'Handwriting',
  shapesLayer: 'Shapes',
};

/** English names, replaced by those given. */
export function defaultNames(names: Partial<DefaultNames> = {}): DefaultNames {
  return { ...ENGLISH_NAMES, ...names };
}

export function identityTransform(x = 0, y = 0): Transform {
  return { x, y, rotation: 0, scaleX: 1, scaleY: 1 };
}

/** Local → page matrix: translate · rotate · scale. */
export function transformMatrix(t: Transform): Matrix {
  return compose(translate(t.x, t.y), rotateDeg(t.rotation), scale(t.scaleX, t.scaleY));
}

export function createLayer(name = ENGLISH_NAMES.layer): Layer {
  return { id: newId('layer'), name, visible: true, locked: false, objects: [] };
}

export function createPage(width = 210, height = 297, margins: Margins = DEFAULT_MARGINS, layerName = ENGLISH_NAMES.layer): Page {
  return {
    id: newId('page'),
    width,
    height,
    margins: { ...margins },
    background: { kind: 'none', spacing: 5 },
    layers: [createLayer(layerName)],
  };
}

/** What document lists show; the server and the app's offline copies make it the same way. */
export function summarizeDocument(d: InkDocument): DocumentSummary {
  const first = d.pages[0];
  return { id: d.id, name: d.name, updatedAt: d.updatedAt, pageCount: d.pages.length, firstPage: first ? { width: first.width, height: first.height } : undefined };
}

/** A deep copy under a new id and name: duplicates, templates and documents made from templates. */
export function copyDocument(doc: InkDocument, id: string, name: string, now = new Date().toISOString()): InkDocument {
  return { ...structuredClone(doc), id, name, createdAt: now, updatedAt: now };
}

export function createDocument(name = 'Untitled', width = 210, height = 297, names: Partial<DefaultNames> = {}): InkDocument {
  const now = new Date().toISOString();
  const n = defaultNames(names);
  return {
    format: DOCUMENT_FORMAT,
    version: DOCUMENT_VERSION,
    id: newId('doc'),
    name,
    createdAt: now,
    updatedAt: now,
    pens: [{ ...DEFAULT_PEN, name: n.pen }],
    pages: [createPage(width, height, DEFAULT_MARGINS, n.layer)],
  };
}

/** Deep clone an object tree, giving every object (and group child) a fresh id. */
export function cloneWithNewIds<T extends DocObject>(obj: T): T {
  const copy = structuredClone(obj) as DocObject;
  const visit = (o: DocObject) => {
    o.id = newId('obj');
    if (o.type === 'group') o.children.forEach(visit);
  };
  visit(copy);
  return copy as T;
}

export function clonePage(page: Page): Page {
  const copy = structuredClone(page);
  copy.id = newId('page');
  for (const layer of copy.layers) {
    layer.id = newId('layer');
    layer.objects = layer.objects.map((o) => cloneWithNewIds(o));
  }
  return copy;
}

/** Walk all objects (depth-first, including group children) on a page. */
export function* walkObjects(objects: readonly DocObject[]): Generator<DocObject> {
  for (const o of objects) {
    yield o;
    if (o.type === 'group') yield* walkObjects(o.children);
  }
}

export function findObject(page: Page, id: string): { layer: Layer; object: DocObject; parent: DocObject[] } | null {
  for (const layer of page.layers) {
    const search = (list: DocObject[]): { object: DocObject; parent: DocObject[] } | null => {
      for (const o of list) {
        if (o.id === id) return { object: o, parent: list };
        if (o.type === 'group') {
          const r = search(o.children);
          if (r) return r;
        }
      }
      return null;
    };
    const r = search(layer.objects);
    if (r) return { layer, ...r };
  }
  return null;
}

export function resolvePen(doc: InkDocument, layer: Layer | undefined, obj: DocObject | undefined): Pen {
  const id = obj?.penId ?? layer?.penId;
  return doc.pens.find((p) => p.id === id) ?? doc.pens[0] ?? DEFAULT_PEN;
}

/** The text of all text objects of a document (also inside groups), one object per line, page by page. */
export function documentText(doc: InkDocument): string {
  const out: string[] = [];
  const walk = (objs: readonly DocObject[]) => {
    for (const o of objs) {
      if (o.type === 'text') out.push(o.text);
      else if (o.type === 'group') walk(o.children);
    }
  };
  for (const p of doc.pages) for (const l of p.layers) walk(l.objects);
  return out.join('\n');
}
