// SPDX-License-Identifier: AGPL-3.0-only
import { Checker } from '../validate.js';
import { identityTransform } from './factory.js';
import type { DocObject, InkDocument, InkObject, InkPoint, InkStroke } from './types.js';

export const SIGNATURE_FORMAT = 'inkplot-signature';
export const SIGNATURE_VERSION = 1;

/**
 * A signature in the signature library. It is kept apart from handwriting profiles: it is never
 * used to generate text, and it is only placed in a document by an explicit user action.
 */
export interface SignatureRecord {
  format: typeof SIGNATURE_FORMAT;
  version: typeof SIGNATURE_VERSION;
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  /** Strokes in mm, in writing order, with the top-left of their bounding box at 0, 0. */
  strokes: InkStroke[];
  width: number;
  height: number;
  /** Recorded when the signature is saved. A signature without consent is not stored. */
  consent: { basis: 'own' | 'permission'; signer: string; at: string };
}

export interface SignatureSummary {
  id: string;
  name: string;
  signer: string;
  basis: SignatureRecord['consent']['basis'];
  width: number;
  height: number;
  updatedAt: string;
}

export const MAX_SIGNATURE_POINTS = 50_000;

export function summarizeSignature(s: SignatureRecord): SignatureSummary {
  return { id: s.id, name: s.name, signer: s.consent.signer, basis: s.consent.basis, width: s.width, height: s.height, updatedAt: s.updatedAt };
}

const round = (n: number) => Math.round(n * 1000) / 1000;

/**
 * Scale captured strokes (any unit, y down, points `[x, y, t?, p?]`) so the signature is `width`
 * mm wide, and move it to the origin. Timing and pressure are kept.
 */
export function normalizeSignatureStrokes(strokes: readonly (readonly number[])[][], width: number): { strokes: InkStroke[]; width: number; height: number } {
  const pts = strokes.flat();
  if (!pts.length) throw new RangeError('The signature is empty');
  const xs = pts.map((p) => p[0]!);
  const ys = pts.map((p) => p[1]!);
  const [minX, minY] = [Math.min(...xs), Math.min(...ys)];
  const span = Math.max(Math.max(...xs) - minX, Math.max(...ys) - minY, 1e-6);
  const w = Math.max(...xs) - minX;
  const k = width / (w > span * 0.05 ? w : span);
  const out: InkStroke[] = strokes
    .filter((s) => s.length)
    .map((s) => ({ points: s.map((p) => [round((p[0]! - minX) * k), round((p[1]! - minY) * k), ...p.slice(2, 4)] as InkPoint) }));
  return { strokes: out, width: round((Math.max(...xs) - minX) * k), height: round((Math.max(...ys) - minY) * k) };
}

/** The signature as an ink object at `x, y` (page mm), `width` mm wide, marked as a signature. */
export function signatureInk(sig: SignatureRecord, at: { id: string; x: number; y: number; width?: number }): InkObject {
  const k = at.width && sig.width > 0 ? at.width / sig.width : 1;
  return {
    id: at.id,
    type: 'ink',
    name: sig.name,
    transform: identityTransform(at.x, at.y),
    strokes: sig.strokes.map((s) => ({ points: s.points.map((p) => [round(p[0] * k), round(p[1] * k), ...p.slice(2)] as InkPoint) })),
    source: { kind: 'capture', exact: true },
    signature: { id: sig.id, name: sig.name },
  };
}

/** Every signature placed in a document, with its page number (1-based). */
export function documentSignatures(doc: InkDocument): { page: number; name: string; id: string }[] {
  const out: { page: number; name: string; id: string }[] = [];
  const visit = (o: DocObject, page: number) => {
    if (o.type === 'ink' && o.signature) out.push({ page, name: o.signature.name, id: o.signature.id });
    if (o.type === 'group') o.children.forEach((c) => visit(c, page));
  };
  doc.pages.forEach((p, i) => p.layers.forEach((l) => l.objects.forEach((o) => visit(o, i + 1))));
  return out;
}

export function validateSignature(data: unknown): SignatureRecord {
  const c = new Checker();
  if (!c.obj('$', data)) c.throwIfAny();
  const s = data as Record<string, unknown>;
  if (s.format !== SIGNATURE_FORMAT) c.fail('$.format', `expected ${SIGNATURE_FORMAT}`);
  if (s.version !== SIGNATURE_VERSION) c.fail('$.version', `unsupported version ${String(s.version)}`);
  c.id('$.id', s.id);
  if (c.str('$.name', s.name, 200) && !s.name.trim()) c.fail('$.name', 'must not be empty');
  c.str('$.createdAt', s.createdAt, 40);
  c.str('$.updatedAt', s.updatedAt, 40);
  c.num('$.width', s.width, 0, 500);
  c.num('$.height', s.height, 0, 500);
  if (c.obj('$.consent', s.consent)) {
    const k = s.consent as Record<string, unknown>;
    c.oneOf('$.consent.basis', k.basis, ['own', 'permission'] as const);
    if (c.str('$.consent.signer', k.signer, 200) && !k.signer.trim()) c.fail('$.consent.signer', 'must not be empty');
    c.str('$.consent.at', k.at, 40);
  }
  let total = 0;
  if (c.arr('$.strokes', s.strokes, 5000)) {
    if (!s.strokes.length) c.fail('$.strokes', 'a signature needs at least one stroke');
    s.strokes.forEach((st, i) => {
      if (!c.obj(`$.strokes[${i}]`, st) || !c.arr(`$.strokes[${i}].points`, st.points, MAX_SIGNATURE_POINTS)) return;
      total += st.points.length;
      const bad = st.points.findIndex((p) => !Array.isArray(p) || p.length < 2 || p.length > 4 || !p.every((n) => typeof n === 'number' && Number.isFinite(n)) || Math.abs(p[0] as number) > 1000 || Math.abs(p[1] as number) > 1000);
      if (bad >= 0) c.fail(`$.strokes[${i}].points[${bad}]`, 'expected [x, y, t?, p?] in mm');
    });
    if (total > MAX_SIGNATURE_POINTS) c.fail('$.strokes', `too many points (${total} > ${MAX_SIGNATURE_POINTS})`);
  }
  c.throwIfAny();
  return data as SignatureRecord;
}
