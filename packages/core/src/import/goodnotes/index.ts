// SPDX-License-Identifier: AGPL-3.0-only
import { unzipSync } from 'fflate';
import { flattenQuad, type Vec2 } from '../../geometry/index.js';
import {
  GoodnotesFormatError,
  decodeAppleLz4,
  decodeMessage,
  decodeTpl,
  f32,
  field,
  fields,
  splitDelimited,
  str,
  tryDecodeMessage,
  type PbField,
  type TplValue,
} from './wire.js';

export { GoodnotesFormatError } from './wire.js';

/** Goodnotes page space is 132 dpi. */
export const GN_TO_MM = 25.4 / 132;

export interface GoodnotesLimits {
  maxEntries: number;
  maxEntryBytes: number;
  maxTotalBytes: number;
}

export const DEFAULT_GOODNOTES_LIMITS: GoodnotesLimits = {
  maxEntries: 20_000,
  maxEntryBytes: 256 * 1024 * 1024,
  maxTotalBytes: 1024 * 1024 * 1024,
};

export interface GnStroke {
  id: string;
  /** Sequence number from the element header (writing / z order). */
  order: number;
  /** #rrggbb */
  color: string;
  alpha: number;
  /** Nominal width in mm. */
  width: number;
  tool: number;
  /** Polylines in page mm. More than one when the stroke contains pen lifts. */
  polylines: Vec2[][];
  /** True when the source stroke carried a pressure array. */
  hasPressure: boolean;
  /** Raw TPL values. The format does not establish a timing or flattened-point mapping. */
  pressure?: number[];
  kind: 'ink' | 'shape';
  shape?: 'polyline' | 'rectangle' | 'ellipse';
}

export interface GnPage {
  id: string;
  index: number;
  /** Page size in mm; from the background PDF MediaBox when available. */
  width: number;
  height: number;
  sizeSource: 'pdf-mediabox' | 'default-a4';
  strokes: GnStroke[];
  deleted: number;
  unsupported: { type: string; count: number }[];
  backgroundAttachment?: string;
}

export interface GnDocument {
  schemaVersion: number | null;
  pages: GnPage[];
  attachments: { id: string; path: string; kind: 'pdf' | 'image' | 'other'; size: number; data?: Uint8Array }[];
  warnings: string[];
}

function rgbHex(r: number, g: number, b: number): string {
  const h = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255))).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`;
}

function point(fs: PbField[] | null): Vec2 | null {
  if (!fs) return null;
  const x = f32(field(fs, 1));
  const y = f32(field(fs, 2));
  return x === undefined || y === undefined ? null : [x, y];
}

const nums = (v: TplValue | undefined): number[] => (Array.isArray(v) ? (v as TplValue[]).map((x) => (typeof x === 'number' ? x : NaN)) : []);
const tuples = (v: TplValue | undefined): number[][] => (Array.isArray(v) ? (v as TplValue[]).filter(Array.isArray).map((x) => (x as TplValue[]).map(Number)) : []);

/** Decode stroke geometry from the TPL `vuA(v)A(S(uu))A(S(uuuu))vA(f)` ink format into polylines (GN units). */
export function inkPolylines(values: TplValue[], tolerance = 0.25): Vec2[][] {
  const flags = nums(values[2]);
  const starts = tuples(values[3]);
  const segs = tuples(values[4]);
  if (!starts.length) return [];
  const out: Vec2[][] = [];
  let cur: Vec2[] = [[starts[0]![0]!, starts[0]![1]!]];
  let pos: Vec2 = cur[0]!;
  segs.forEach((q, i) => {
    if (q.length < 4 || q.some((n) => !Number.isFinite(n))) return;
    const ctrl: Vec2 = [q[0]!, q[1]!];
    const end: Vec2 = [q[2]!, q[3]!];
    if (flags[i + 1] === 0) {
      // Pen lift before this segment.
      if (cur.length) out.push(cur);
      cur = [end];
    } else flattenQuad(pos, ctrl, end, tolerance, cur);
    pos = end;
  });
  if (cur.length) out.push(cur);
  return out;
}

function mediaBoxMm(pdf: Uint8Array): { width: number; height: number } | null {
  // Scan the first MediaBox; sufficient for single-page Goodnotes template attachments.
  const text = new TextDecoder('latin1').decode(pdf.subarray(0, Math.min(pdf.length, 4 * 1024 * 1024)));
  const m = /\/MediaBox\s*\[\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s*\]/.exec(text);
  if (!m) return null;
  const w = parseFloat(m[3]!) - parseFloat(m[1]!);
  const h = parseFloat(m[4]!) - parseFloat(m[2]!);
  if (!(w > 0 && h > 0)) return null;
  return { width: (w * 25.4) / 72, height: (h * 25.4) / 72 };
}

interface ElementPair {
  head?: PbField[];
  body?: PbField[];
}

function parsePage(id: string, index: number, data: Uint8Array): Omit<GnPage, 'width' | 'height' | 'sizeSource'> {
  const records = splitDelimited(data);
  const byId = new Map<string, ElementPair & { revision: number }>();
  const unsupported = new Map<string, number>();
  for (const rec of records) {
    const fs = decodeMessage(rec);
    const f7 = field(fs, 7);
    if (f7?.bytes) {
      const body = decodeMessage(f7.bytes);
      const eid = str(field(body, 1));
      if (!eid) continue;
      const e = byId.get(eid) ?? { revision: -1 };
      e.body = body;
      byId.set(eid, e);
      continue;
    }
    const eid = str(field(fs, 1));
    if (!eid) continue;
    const revMsg = field(fs, 2)?.bytes ? tryDecodeMessage(field(fs, 2)!.bytes!) : null;
    const revision = revMsg ? (field(revMsg, 1)?.int ?? 0) : 0;
    const e = byId.get(eid) ?? { revision: -1 };
    if (revision >= e.revision) {
      e.head = fs;
      e.revision = revision;
    }
    byId.set(eid, e);
  }
  const strokes: GnStroke[] = [];
  let deleted = 0;
  for (const [eid, { head, body }] of byId) {
    if (!head) continue;
    if (field(head, 3)?.int === 1) {
      deleted++;
      continue;
    }
    const type = field(head, 16)?.int;
    if (type !== 24 || !body) {
      const key = type === undefined ? 'unknown' : `type-${type}`;
      unsupported.set(key, (unsupported.get(key) ?? 0) + 1);
      continue;
    }
    const order = field(head, 9)?.int ?? 0;
    const colorMsg = field(body, 4)?.bytes ? tryDecodeMessage(field(body, 4)!.bytes!) : null;
    const r = colorMsg ? (f32(field(colorMsg, 1)) ?? 0) : 0;
    const g = colorMsg ? (f32(field(colorMsg, 2)) ?? 0) : 0;
    const b = colorMsg ? (f32(field(colorMsg, 3)) ?? 0) : 0;
    const a = colorMsg ? (f32(field(colorMsg, 4)) ?? 1) : 1;
    const offMsg = field(body, 6)?.bytes?.length ? tryDecodeMessage(field(body, 6)!.bytes!) : null;
    const dx = offMsg ? (f32(field(offMsg, 1)) ?? 0) : 0;
    const dy = offMsg ? (f32(field(offMsg, 2)) ?? 0) : 0;
    const blob = field(body, 2)?.bytes;
    let tool = 0;
    let width = 0;
    let gnPolys: Vec2[][] = [];
    let pressure: number[] = [];
    let kind: GnStroke['kind'] = 'ink';
    let shape: GnStroke['shape'];
    if (blob && blob.length >= 4) {
      const { data: raw } = decodeAppleLz4(blob);
      const tpl = decodeTpl(raw);
      if (tpl.format.startsWith('vuA(v)A(S(uu))A(S(uuuu))')) {
        tool = typeof tpl.values[0] === 'number' ? tpl.values[0] : 0;
        width = typeof tpl.values[1] === 'number' ? tpl.values[1] : 0;
        gnPolys = inkPolylines(tpl.values);
        if (tpl.format === 'vuA(v)A(S(uu))A(S(uuuu))vA(f)') pressure = nums(tpl.values[6]);
      } else {
        const key = `tpl:${tpl.format}`;
        unsupported.set(key, (unsupported.get(key) ?? 0) + 1);
        continue;
      }
    }
    // Shapes (auto-recognised lines/rectangles/ellipses) are stored in body field 9.
    const shapeMsg = field(body, 9)?.bytes?.length ? tryDecodeMessage(field(body, 9)!.bytes!) : null;
    if (shapeMsg) {
      const sw = f32(field(shapeMsg, 15));
      if (sw !== undefined) width = sw;
      // Polyline: 9 → 1 (message) → repeated 1 {1: x, 2: y}  (verified on a real sample)
      const polyMsg = field(shapeMsg, 1)?.bytes ? tryDecodeMessage(field(shapeMsg, 1)!.bytes!) : null;
      const polyPts = (polyMsg ? fields(polyMsg, 1) : [])
        .map((f) => (f.bytes ? point(tryDecodeMessage(f.bytes)) : null))
        .filter((p): p is Vec2 => p !== null);
      const rect = field(shapeMsg, 3)?.bytes ? tryDecodeMessage(field(shapeMsg, 3)!.bytes!) : null;
      const ell = field(shapeMsg, 4)?.bytes ? tryDecodeMessage(field(shapeMsg, 4)!.bytes!) : null;
      if (polyPts.length >= 2) {
        gnPolys = [polyPts];
        kind = 'shape';
        shape = 'polyline';
      } else if (rect) {
        const c = point(field(rect, 1)?.bytes ? tryDecodeMessage(field(rect, 1)!.bytes!) : null);
        const s = point(field(rect, 2)?.bytes ? tryDecodeMessage(field(rect, 2)!.bytes!) : null);
        if (c && s) {
          const [cx, cy] = c;
          const [w, h] = s;
          gnPolys = [[[cx - w / 2, cy - h / 2], [cx + w / 2, cy - h / 2], [cx + w / 2, cy + h / 2], [cx - w / 2, cy + h / 2], [cx - w / 2, cy - h / 2]]];
          kind = 'shape';
          shape = 'rectangle';
        }
      } else if (ell) {
        // Documented by others (centre, radii, rotation) but not verified on a real sample.
        const c = point(field(ell, 1)?.bytes ? tryDecodeMessage(field(ell, 1)!.bytes!) : null);
        const rr = point(field(ell, 2)?.bytes ? tryDecodeMessage(field(ell, 2)!.bytes!) : null);
        const rot = f32(field(ell, 3)) ?? 0;
        if (c && rr) {
          const pts: Vec2[] = [];
          for (let k = 0; k <= 96; k++) {
            const t = (k / 96) * Math.PI * 2;
            const x = rr[0] * Math.cos(t);
            const y = rr[1] * Math.sin(t);
            pts.push([c[0] + x * Math.cos(rot) - y * Math.sin(rot), c[1] + x * Math.sin(rot) + y * Math.cos(rot)]);
          }
          gnPolys = [pts];
          kind = 'shape';
          shape = 'ellipse';
        }
      } else {
        unsupported.set('shape', (unsupported.get('shape') ?? 0) + 1);
      }
    }
    const polylines = gnPolys
      .map((pl) => pl.map((p) => [(p[0] + dx) * GN_TO_MM, (p[1] + dy) * GN_TO_MM] as Vec2))
      .filter((pl) => pl.length > 0);
    if (!polylines.length) {
      deleted++; // empty geometry behaves like an erased element
      continue;
    }
    const s: GnStroke = { id: eid, order, color: rgbHex(r, g, b), alpha: a, width: width * GN_TO_MM, tool, polylines, hasPressure: pressure.length > 0, kind };
    if (pressure.length && pressure.length <= 100_000 && pressure.every(Number.isFinite)) s.pressure = pressure;
    else if (pressure.length) unsupported.set('pressure', (unsupported.get('pressure') ?? 0) + 1);
    if (shape) s.shape = shape;
    strokes.push(s);
  }
  strokes.sort((x, y) => x.order - y.order);
  return { id, index, strokes, deleted, unsupported: [...unsupported.entries()].map(([type, count]) => ({ type, count })) };
}

/**
 * Parse a .goodnotes archive. Throws GoodnotesFormatError for unreadable files; per-page problems become warnings.
 * Only the verified subset is decoded (see docs/goodnotes-format.md); everything else is reported as unsupported.
 */
export function parseGoodnotes(bytes: Uint8Array, limits: GoodnotesLimits = DEFAULT_GOODNOTES_LIMITS): GnDocument {
  if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new GoodnotesFormatError('Not a ZIP archive — is this really a .goodnotes file?');
  let total = 0;
  let count = 0;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, {
      filter: (f) => {
        count++;
        if (f.compression === 0 && f.size !== f.originalSize) throw new GoodnotesFormatError('Invalid stored entry size');
        if (count > limits.maxEntries) throw new GoodnotesFormatError('Archive has too many entries');
        if (f.originalSize > limits.maxEntryBytes) throw new GoodnotesFormatError(`Archive entry too large: ${f.name}`);
        total += f.originalSize;
        if (total > limits.maxTotalBytes) throw new GoodnotesFormatError('Archive expands beyond the size limit');
        // Only read what we need; names are used as map keys, never as filesystem paths.
        return /^(schema\.pb|index\.[a-z]+\.pb|notes\/[A-Za-z0-9-]+|attachments\/[A-Za-z0-9-]+)$/.test(f.name);
      },
    });
  } catch (e) {
    if (e instanceof GoodnotesFormatError) throw e;
    throw new GoodnotesFormatError(`Could not read archive: ${(e as Error).message}`);
  }
  const warnings: string[] = [];
  const schema = files['schema.pb'];
  const schemaVersion = schema ? (field(decodeMessage(schema), 1)?.int ?? null) : null;
  if (schemaVersion === null) warnings.push('schema.pb missing — format version unknown');
  else if (schemaVersion !== 24) warnings.push(`Schema version ${schemaVersion} has not been verified; strokes may be incomplete`);
  const index = files['index.notes.pb'];
  if (!index) throw new GoodnotesFormatError('index.notes.pb missing — unsupported or older Goodnotes format');
  const pageRefs = splitDelimited(index).map((r) => {
    const fs = decodeMessage(r);
    return { id: str(field(fs, 1)) ?? '', path: str(field(fs, 2)) ?? '' };
  });
  const attachments: GnDocument['attachments'] = [];
  const attIndex = files['index.attachments.pb'];
  if (attIndex) {
    for (const r of splitDelimited(attIndex)) {
      const fs = decodeMessage(r);
      const id = str(field(fs, 1)) ?? '';
      const path = str(field(fs, 2)) ?? '';
      if (!/^attachments\/[A-Za-z0-9-]+$/.test(path)) continue;
      const data = files[path];
      if (!data) continue;
      const kind = data[0] === 0x25 && data[1] === 0x50 ? 'pdf' : data[0] === 0x89 || (data[0] === 0xff && data[1] === 0xd8) ? 'image' : 'other';
      attachments.push({ id, path, kind, size: data.length, data: kind === 'other' ? undefined : data });
    }
  }
  // Page↔background mapping lives in index.events.pb and is not decoded yet; with exactly one PDF attachment we use it.
  const pdfs = attachments.filter((a) => a.kind === 'pdf');
  let defaultSize: { width: number; height: number } | null = null;
  if (pdfs.length > 1) warnings.push('Several background PDFs found; page sizes use the first one');
  if (pdfs.length >= 1) defaultSize = mediaBoxMm(files[pdfs[0]!.path]!);
  const pages: GnPage[] = [];
  if (pageRefs.length > 2000) throw new GoodnotesFormatError('Too many pages');
  const seen = new Set<string>();
  pageRefs.forEach((ref, i) => {
    if (!/^notes\/[A-Za-z0-9-]+$/.test(ref.path) || seen.has(ref.path)) {
      warnings.push(`Page ${i + 1}: invalid or repeated page reference`);
      return;
    }
    seen.add(ref.path);
    const data = files[ref.path];
    if (!data) {
      warnings.push(`Page ${i + 1}: data file missing`);
      return;
    }
    try {
      const parsed = parsePage(ref.id, i, data);
      const size = defaultSize ?? { width: 210, height: 297 };
      const page: GnPage = { ...parsed, width: size.width, height: size.height, sizeSource: defaultSize ? 'pdf-mediabox' : 'default-a4' };
      if (pdfs.length === 1) page.backgroundAttachment = pdfs[0]!.id;
      pages.push(page);
    } catch (e) {
      warnings.push(`Page ${i + 1}: ${(e as Error).message}`);
    }
  });
  return { schemaVersion, pages, attachments, warnings };
}

/** Quick check used by the import dialog: a ZIP named *.goodnotes. */
export function looksLikeGoodnotes(name: string, bytes: Uint8Array): boolean {
  return /\.goodnotes$/i.test(name) && bytes[0] === 0x50 && bytes[1] === 0x4b;
}
