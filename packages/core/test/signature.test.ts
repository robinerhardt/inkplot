// SPDX-License-Identifier: AGPL-3.0-only
// Signature library and document templates. Synthetic strokes only.
import { describe, expect, it } from 'vitest';
import {
  buildLetter,
  copyDocument,
  createDocument,
  DEFAULT_FONT_ID,
  documentSignatures,
  normalizeSignatureStrokes,
  SIGNATURE_FORMAT,
  signatureInk,
  summarizeSignature,
  validateDocument,
  validateSignature,
  type InkObject,
  type LetterSpec,
  type SignatureRecord,
} from '../src/index.js';

/** A synthetic squiggle, captured in screen pixels with timing and pressure. */
const SQUIGGLE: number[][][] = [
  Array.from({ length: 40 }, (_, i) => [100 + i * 10, 200 + Math.sin(i / 3) * 30, i * 16, 0.5]),
  [[480, 150, 700, 0.4], [500, 260, 760, 0.6]],
];

function record(extra: Partial<SignatureRecord> = {}): SignatureRecord {
  const n = normalizeSignatureStrokes(SQUIGGLE, 50);
  return { format: SIGNATURE_FORMAT, version: 1, id: 'sig_test1', name: 'Alex', createdAt: '2026-12-17T00:00:00Z', updatedAt: '2026-12-17T00:00:00Z', ...n, consent: { basis: 'own', signer: 'Alex Example', at: '2026-12-17T00:00:00Z' }, ...extra };
}

describe('signatures', () => {
  it('scales captured strokes to the chosen width and moves them to the origin', () => {
    const n = normalizeSignatureStrokes(SQUIGGLE, 50);
    const pts = n.strokes.flatMap((s) => s.points);
    expect(n.width).toBeCloseTo(50, 3);
    expect(Math.min(...pts.map((p) => p[0]))).toBe(0);
    expect(Math.min(...pts.map((p) => p[1]))).toBe(0);
    expect(Math.max(...pts.map((p) => p[1]))).toBeCloseTo(n.height, 3);
    expect(n.strokes[0]!.points[3]).toEqual([expect.any(Number), expect.any(Number), 48, 0.5]); // timing and pressure kept
    expect(() => normalizeSignatureStrokes([], 50)).toThrow(RangeError);
  });

  it('refuses signatures without consent, strokes or a signer', () => {
    expect(validateSignature(JSON.parse(JSON.stringify(record())))).toBeTruthy();
    const noConsent = JSON.parse(JSON.stringify(record())) as Record<string, unknown>;
    delete noConsent.consent;
    expect(() => validateSignature(noConsent)).toThrow(/consent/);
    expect(() => validateSignature({ ...record(), consent: { basis: 'permission', signer: ' ', at: 'x' } })).toThrow(/signer/);
    expect(() => validateSignature({ ...record(), consent: { basis: 'maybe', signer: 'A', at: 'x' } })).toThrow(/basis/);
    expect(() => validateSignature({ ...record(), strokes: [] })).toThrow(/at least one stroke/);
    expect(() => validateSignature({ ...record(), strokes: [{ points: [[0, Infinity]] }] })).toThrow(/points/);
    expect(() => validateSignature({ ...record(), id: '../x' })).toThrow(/invalid id/);
  });

  it('becomes a marked ink object that documents validate and exports can find', () => {
    const sig = record();
    const ink = signatureInk(sig, { id: 'obj_sig', x: 20, y: 250, width: 25 });
    expect(ink).toMatchObject({ type: 'ink', signature: { id: 'sig_test1', name: 'Alex' }, transform: { x: 20, y: 250, rotation: 0, scaleX: 1, scaleY: 1 } });
    const xs = ink.strokes.flatMap((s) => s.points.map((p) => p[0]));
    expect(Math.max(...xs)).toBeCloseTo(25, 2);
    const doc = createDocument('Brief');
    doc.pages[0]!.layers[0]!.objects.push(ink);
    expect(() => validateDocument(JSON.parse(JSON.stringify(doc)))).not.toThrow();
    expect(documentSignatures(doc)).toEqual([{ page: 1, name: 'Alex', id: 'sig_test1' }]);
    expect(summarizeSignature(sig)).toMatchObject({ signer: 'Alex Example', basis: 'own' });
  });
});

describe('letters with a signature', () => {
  const resources = { getStyle: () => undefined };
  const spec = (template: string, body: string, extra: Partial<LetterSpec> = {}): LetterSpec => ({
    template,
    fields: { body },
    font: { kind: 'single-line', fontId: DEFAULT_FONT_ID },
    xHeight: 3,
    lineHeight: 1,
    paragraphSpacing: 0.5,
    indent: 0,
    align: 'left',
    variation: { preset: 'exact', intensity: 0, seed: 1 },
    signature: { id: 'sig_test1', width: 40 },
    ...extra,
  });
  const inks = (r: ReturnType<typeof buildLetter>) => r.pages.flatMap((p, i) => p.layers[0]!.objects.filter((o): o is InkObject => o.type === 'ink').map((o) => ({ page: i, o })));

  it('places the signature below the last line of the body', () => {
    const r = buildLetter(spec('letter-a4', 'Dear Lena,\nsee you soon.\nYours'), resources, { signature: record() });
    expect(r.signature).toBe('placed');
    const [{ page, o }] = inks(r) as [{ page: number; o: InkObject }];
    expect(page).toBe(0);
    const text = r.pages[0]!.layers[0]!.objects.find((x) => x.type === 'text')!;
    expect(o.transform.x).toBe(text.transform.x);
    expect(o.transform.y).toBeGreaterThan(text.transform.y + 10);
    expect(o.transform.y).toBeLessThan(text.transform.y + 40);
  });

  it('moves the signature to a new page when the last one is full, and reports problems', () => {
    const full = Array.from({ length: 52 }, (_, i) => `Line ${i + 1}`).join('\n');
    const r = buildLetter(spec('letter-a4', full, { paragraphSpacing: 0 }), resources, { signature: record() });
    const placed = inks(r);
    expect(r.signature).toBe('placed');
    expect(placed[0]!.page).toBe(r.pages.length - 1);
    expect(buildLetter(spec('letter-a4', 'Hi'), resources).signature).toBe('missing');
    expect(buildLetter(spec('binsen-vertical', 'こんにちは'), resources, { signature: record() }).signature).toBe('vertical');
    expect(buildLetter(spec('postcard-a6', 'x\n'.repeat(400)), resources, { signature: record() }).signature).toBe('no-room');
    expect(buildLetter(spec('letter-a4', 'Hi', { signature: undefined }), resources, { signature: record() }).signature).toBeUndefined();
  });
});

describe('document templates', () => {
  it('copies a document under a new id and name, with its pages and letter settings', () => {
    const doc = createDocument('Briefkopf');
    doc.pages[0]!.layers[0]!.objects.push({ id: 'l1', type: 'line', transform: { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 }, x2: 10, y2: 0 });
    const tpl = copyDocument(doc, 'tpl_abc', 'Briefkopf (Vorlage)', '2026-12-17T10:00:00Z');
    expect(tpl).toMatchObject({ id: 'tpl_abc', name: 'Briefkopf (Vorlage)', createdAt: '2026-12-17T10:00:00Z' });
    expect(tpl.pages).toEqual(doc.pages);
    tpl.pages[0]!.layers[0]!.objects.length = 0;
    expect(doc.pages[0]!.layers[0]!.objects).toHaveLength(1); // a deep copy
  });
});
