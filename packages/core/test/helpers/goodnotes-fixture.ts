// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Builds synthetic .goodnotes archives that mirror the structure observed in real files
 * (see docs/goodnotes-format.md). Contains no user data — safe for the public repository.
 */
import { zipSync } from 'fflate';

const enc = new TextEncoder();

function varint(n: number): number[] {
  const out: number[] = [];
  while (n >= 0x80) {
    out.push((n % 128) | 0x80);
    n = Math.floor(n / 128);
  }
  out.push(n);
  return out;
}

type PbVal = { n: number; v: number } | { n: number; s: string } | { n: number; b: Uint8Array } | { n: number; f: number } | { n: number; m: PbVal[] };

export function pb(fields: PbVal[]): Uint8Array {
  const bytes: number[] = [];
  for (const fl of fields) {
    if ('v' in fl) bytes.push(...varint(fl.n * 8), ...varint(fl.v));
    else if ('f' in fl) {
      const b = new Uint8Array(4);
      new DataView(b.buffer).setFloat32(0, fl.f, true);
      bytes.push(...varint(fl.n * 8 + 5), ...b);
    } else {
      const payload = 's' in fl ? enc.encode(fl.s) : 'b' in fl ? fl.b : pb(fl.m);
      bytes.push(...varint(fl.n * 8 + 2), ...varint(payload.length), ...payload);
    }
  }
  return new Uint8Array(bytes);
}

export function delimited(msgs: Uint8Array[]): Uint8Array {
  const parts: number[] = [];
  for (const m of msgs) parts.push(...varint(m.length), ...m);
  return new Uint8Array(parts);
}

/** TPL image for the ink format `vuA(v)A(S(uu))A(S(uuuu))vA(f)`. */
export function inkTpl(width: number, start: [number, number], segs: [number, number, number, number][], flags?: number[], pressure: number[] = []): Uint8Array {
  const fmt = 'vuA(v)A(S(uu))A(S(uuuu))vA(f)';
  const fl = flags ?? [0, ...segs.map(() => 1)];
  const size = 8 + fmt.length + 1 + 2 + 4 + 4 + fl.length * 2 + 4 + 8 + 4 + segs.length * 16 + 2 + 4 + pressure.length * 8;
  const b = new Uint8Array(size);
  const dv = new DataView(b.buffer);
  b.set(enc.encode('tpl'), 0);
  b[3] = 0;
  dv.setUint32(4, size, true);
  b.set(enc.encode(fmt), 8);
  let p = 8 + fmt.length + 1;
  dv.setUint16(p, 2, true); p += 2;
  dv.setFloat32(p, width, true); p += 4;
  dv.setUint32(p, fl.length, true); p += 4;
  for (const f of fl) { dv.setUint16(p, f, true); p += 2; }
  dv.setUint32(p, 1, true); p += 4;
  dv.setFloat32(p, start[0], true); dv.setFloat32(p + 4, start[1], true); p += 8;
  dv.setUint32(p, segs.length, true); p += 4;
  for (const s of segs) { for (let k = 0; k < 4; k++) dv.setFloat32(p + 4 * k, s[k]!, true); p += 16; }
  dv.setUint16(p, 1, true); p += 2;
  dv.setUint32(p, pressure.length, true); p += 4;
  for (const v of pressure) { dv.setFloat64(p, v, true); p += 8; }
  return b;
}

/** Wrap bytes in Apple LZ4 framing using a valid literal-only LZ4 block ("bv41"). */
export function appleLz4(data: Uint8Array): Uint8Array {
  const lit = data.length;
  const block: number[] = [];
  if (lit >= 15) {
    block.push(0xf0);
    let rest = lit - 15;
    while (rest >= 255) { block.push(255); rest -= 255; }
    block.push(rest);
  } else block.push(lit << 4);
  block.push(...data);
  const header = new Uint8Array(12);
  header.set(enc.encode('bv41'), 0);
  new DataView(header.buffer).setUint32(4, data.length, true);
  new DataView(header.buffer).setUint32(8, block.length, true);
  return new Uint8Array([...header, ...block, ...enc.encode('bv4$')]);
}

export interface FixtureStroke {
  id: string;
  order: number;
  color?: [number, number, number, number];
  offset?: [number, number];
  deleted?: boolean;
  revision?: number;
  start: [number, number];
  segs: [number, number, number, number][];
  flags?: number[];
  pressure?: number[];
  shape?: PbVal[];
}

export function pageRecords(strokes: FixtureStroke[]): Uint8Array {
  const recs: Uint8Array[] = [];
  for (const s of strokes) {
    const head: PbVal[] = [{ n: 1, s: s.id }, { n: 2, m: [{ n: 1, v: s.revision ?? 2 }, { n: 2, v: 12345 }] }];
    if (s.deleted) head.push({ n: 3, v: 1 });
    head.push({ n: 8, v: 1 }, { n: 9, v: s.order }, { n: 14, v: 5381 }, { n: 16, v: 24 });
    recs.push(pb(head));
    const c = s.color ?? [0.0118, 0.2745, 0.5608, 1];
    const body: PbVal[] = [
      { n: 1, s: s.id },
      { n: 2, b: appleLz4(s.deleted ? inkTpl(0, [0, 0], []).subarray(0, 0) : inkTpl(2.34, s.start, s.segs, s.flags, s.pressure)) },
      { n: 4, m: [{ n: 1, f: c[0] }, { n: 2, f: c[1] }, { n: 3, f: c[2] }, { n: 4, f: c[3] }] },
      s.offset ? { n: 6, m: [{ n: 1, f: s.offset[0] }, { n: 2, f: s.offset[1] }] } : { n: 6, b: new Uint8Array() },
      { n: 21, v: 24 },
    ];
    if (s.shape) body.push({ n: 9, m: s.shape });
    recs.push(pb([{ n: 7, m: body }]));
  }
  return delimited(recs);
}

const A4_PDF = enc.encode('%PDF-1.7\n1 0 obj << /Type /Page /MediaBox [0 0 595.28 841.89] >> endobj\n%%EOF\n');

export function buildGoodnotes(pages: FixtureStroke[][], opts: { schema?: number; withPdf?: boolean; background?: Uint8Array } = {}): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  files['schema.pb'] = pb([{ n: 1, v: opts.schema ?? 24 }]);
  const ids = pages.map((_, i) => `0000000${i}-AAAA-BBBB-CCCC-DDDDDDDDDDDD`);
  files['index.notes.pb'] = delimited(ids.map((id) => pb([{ n: 1, s: id }, { n: 2, s: `notes/${id}` }])));
  pages.forEach((strokes, i) => (files[`notes/${ids[i]}`] = pageRecords(strokes)));
  if (opts.withPdf !== false) {
    const att = 'FFFFFFFF-0000-1111-2222-333333333333';
    files['index.attachments.pb'] = delimited([pb([{ n: 1, s: att }, { n: 2, s: `attachments/${att}` }])]);
    files[`attachments/${att}`] = opts.background ?? A4_PDF;
  }
  return zipSync(files);
}
