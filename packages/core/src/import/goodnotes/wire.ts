// SPDX-License-Identifier: AGPL-3.0-only
/** Schema-free protobuf wire decoding, Apple LZ4 ("bv41") framing and tpl images, as found in .goodnotes files. */

export class GoodnotesFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GoodnotesFormatError';
  }
}

export interface PbField {
  num: number;
  /** 0 varint, 1 fixed64, 2 length-delimited, 5 fixed32 */
  wt: 0 | 1 | 2 | 5;
  /** varint value (as number; may lose precision above 2^53 — only used for small ints/sequence numbers) */
  int?: number;
  bytes?: Uint8Array;
}

function readVarint(b: Uint8Array, pos: number): [number, number] {
  let result = 0;
  let mul = 1;
  for (let i = 0; i < 10; i++) {
    if (pos >= b.length) throw new GoodnotesFormatError('Truncated varint');
    const byte = b[pos++]!;
    result += (byte & 0x7f) * mul;
    mul *= 128;
    if (!(byte & 0x80)) return [result, pos];
  }
  throw new GoodnotesFormatError('Varint too long');
}

export function decodeMessage(b: Uint8Array): PbField[] {
  const out: PbField[] = [];
  let p = 0;
  while (p < b.length) {
    let key: number;
    [key, p] = readVarint(b, p);
    const num = Math.floor(key / 8);
    const wt = key % 8;
    if (num === 0) throw new GoodnotesFormatError('Invalid field number 0');
    if (wt === 0) {
      let v: number;
      [v, p] = readVarint(b, p);
      out.push({ num, wt: 0, int: v });
    } else if (wt === 1 || wt === 5) {
      const n = wt === 1 ? 8 : 4;
      if (p + n > b.length) throw new GoodnotesFormatError('Truncated fixed field');
      out.push({ num, wt, bytes: b.subarray(p, p + n) });
      p += n;
    } else if (wt === 2) {
      let len: number;
      [len, p] = readVarint(b, p);
      if (p + len > b.length) throw new GoodnotesFormatError('Truncated length-delimited field');
      out.push({ num, wt: 2, bytes: b.subarray(p, p + len) });
      p += len;
    } else throw new GoodnotesFormatError(`Unsupported wire type ${wt}`);
  }
  return out;
}

export function tryDecodeMessage(b: Uint8Array): PbField[] | null {
  try {
    const f = decodeMessage(b);
    return f.length ? f : null;
  } catch {
    return null;
  }
}

/** Split a stream of varint-length-prefixed messages. */
export function splitDelimited(b: Uint8Array, maxRecords = 2_000_000): Uint8Array[] {
  const out: Uint8Array[] = [];
  let p = 0;
  while (p < b.length) {
    let len: number;
    [len, p] = readVarint(b, p);
    if (p + len > b.length) throw new GoodnotesFormatError('Truncated record');
    out.push(b.subarray(p, p + len));
    p += len;
    if (out.length > maxRecords) throw new GoodnotesFormatError('Too many records');
  }
  return out;
}

export const field = (fs: readonly PbField[], num: number): PbField | undefined => fs.find((f) => f.num === num);
export const fields = (fs: readonly PbField[], num: number): PbField[] => fs.filter((f) => f.num === num);

const td = new TextDecoder('utf-8', { fatal: false });
export const str = (f: PbField | undefined): string | undefined => (f?.bytes ? td.decode(f.bytes) : undefined);

export function f32(f: PbField | undefined): number | undefined {
  if (!f?.bytes || f.wt !== 5) return undefined;
  return new DataView(f.bytes.buffer, f.bytes.byteOffset, 4).getFloat32(0, true);
}

const ascii = (b: Uint8Array, p: number, n: number) => String.fromCharCode(...b.subarray(p, p + n));

/** Decompress an LZ4 raw block into `out` starting at `op`, with back-references allowed into earlier output. */
function lz4Block(src: Uint8Array, out: Uint8Array, op: number, end: number): number {
  let ip = 0;
  while (ip < src.length) {
    const token = src[ip++]!;
    let lit = token >> 4;
    if (lit === 15) {
      let x: number;
      do {
        if (ip >= src.length) throw new GoodnotesFormatError('LZ4: truncated literal length');
        x = src[ip++]!;
        lit += x;
      } while (x === 255);
    }
    if (ip + lit > src.length || op + lit > end) throw new GoodnotesFormatError('LZ4: literal overflow');
    out.set(src.subarray(ip, ip + lit), op);
    ip += lit;
    op += lit;
    if (ip >= src.length) break;
    if (ip + 2 > src.length) throw new GoodnotesFormatError('LZ4: truncated offset');
    const offset = src[ip]! | (src[ip + 1]! << 8);
    ip += 2;
    if (offset === 0 || offset > op) throw new GoodnotesFormatError('LZ4: invalid offset');
    let ml = token & 15;
    if (ml === 15) {
      let x: number;
      do {
        if (ip >= src.length) throw new GoodnotesFormatError('LZ4: truncated match length');
        x = src[ip++]!;
        ml += x;
      } while (x === 255);
    }
    ml += 4;
    if (op + ml > end) throw new GoodnotesFormatError('LZ4: match overflow');
    for (let i = 0; i < ml; i++) {
      out[op] = out[op - offset]!;
      op++;
    }
  }
  return op;
}

/**
 * Decode an Apple LZ4 frame stream (bv41 / bv4- blocks, terminated by bv4$).
 * Returns the decompressed bytes and the number of input bytes consumed (a protobuf trailer may follow).
 */
export function decodeAppleLz4(b: Uint8Array, maxOutput = 64 * 1024 * 1024): { data: Uint8Array; consumed: number } {
  // First pass: sizes, so we allocate exactly once and can enforce limits before allocating.
  let p = 0;
  let total = 0;
  const blocks: { magic: string; usz: number; start: number; ssz: number }[] = [];
  for (;;) {
    if (p + 4 > b.length) throw new GoodnotesFormatError('Apple LZ4: missing end marker');
    const magic = ascii(b, p, 4);
    p += 4;
    if (magic === 'bv4$') break;
    if (magic !== 'bv41' && magic !== 'bv4-') throw new GoodnotesFormatError(`Apple LZ4: unexpected block ${JSON.stringify(magic)}`);
    if (p + 8 > b.length) throw new GoodnotesFormatError('Apple LZ4: truncated block header');
    const dv = new DataView(b.buffer, b.byteOffset + p, 8);
    const usz = dv.getUint32(0, true);
    const ssz = magic === 'bv4-' ? usz : dv.getUint32(4, true);
    p += magic === 'bv4-' ? 4 : 8;
    if (p + ssz > b.length) throw new GoodnotesFormatError('Apple LZ4: truncated block');
    total += usz;
    if (total > maxOutput) throw new GoodnotesFormatError('Apple LZ4: output exceeds limit');
    blocks.push({ magic, usz, start: p, ssz });
    p += ssz;
  }
  const out = new Uint8Array(total);
  let op = 0;
  for (const blk of blocks) {
    const src = b.subarray(blk.start, blk.start + blk.ssz);
    if (blk.magic === 'bv4-') {
      out.set(src, op);
      op += blk.usz;
    } else {
      const end = op + blk.usz;
      const reached = lz4Block(src, out, op, end);
      if (reached !== end) throw new GoodnotesFormatError('Apple LZ4: size mismatch');
      op = end;
    }
  }
  return { data: out, consumed: p };
}

export type TplValue = number | TplValue[];

export interface TplImage {
  format: string;
  values: TplValue[];
}

interface FmtNode {
  c: string;
  inner?: FmtNode[];
}

function parseTplFormat(s: string): FmtNode[] {
  let i = 0;
  const seq = (closing: boolean): FmtNode[] => {
    const items: FmtNode[] = [];
    while (i < s.length) {
      const c = s[i++]!;
      if (c === ')') {
        if (!closing) throw new GoodnotesFormatError('tpl: unbalanced format');
        return items;
      }
      if (c === 'A' || c === 'S') {
        if (s[i++] !== '(') throw new GoodnotesFormatError('tpl: expected "("');
        items.push({ c, inner: seq(true) });
      } else if ('cjvuiIUf'.includes(c)) items.push({ c });
      else throw new GoodnotesFormatError(`tpl: unsupported format char ${JSON.stringify(c)}`);
    }
    if (closing) throw new GoodnotesFormatError('tpl: unbalanced format');
    return items;
  };
  return seq(false);
}

const SIZES: Record<string, number> = { c: 1, j: 2, v: 2, i: 4, u: 4, I: 8, U: 8, f: 8 };

/** Decode a tpl image. `u` (uint32) values are reinterpreted as float32, as Goodnotes stores floats this way. */
export function decodeTpl(b: Uint8Array, maxElements = 5_000_000): TplImage {
  if (b.length < 9 || ascii(b, 0, 3) !== 'tpl') throw new GoodnotesFormatError('Not a tpl image');
  if (b[3]! & 1) throw new GoodnotesFormatError('tpl: big-endian images are not supported');
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let p = 8;
  const nul = b.indexOf(0, p);
  if (nul < 0) throw new GoodnotesFormatError('tpl: unterminated format string');
  const format = ascii(b, p, nul - p);
  p = nul + 1;
  const tree = parseTplFormat(format);
  let elements = 0;
  const need = (n: number) => {
    if (p + n > b.length) throw new GoodnotesFormatError('tpl: truncated data');
  };
  const readScalar = (c: string): number => {
    const n = SIZES[c]!;
    need(n);
    let v: number;
    switch (c) {
      case 'c': v = dv.getInt8(p); break;
      case 'j': v = dv.getInt16(p, true); break;
      case 'v': v = dv.getUint16(p, true); break;
      case 'i': v = dv.getInt32(p, true); break;
      case 'u': v = dv.getFloat32(p, true); break;
      case 'I': v = Number(dv.getBigInt64(p, true)); break;
      case 'U': v = Number(dv.getBigUint64(p, true)); break;
      default: v = dv.getFloat64(p, true);
    }
    p += n;
    return v;
  };
  const readNode = (node: FmtNode): TplValue => {
    if (node.c === 'A') {
      need(4);
      const count = dv.getUint32(p, true);
      p += 4;
      elements += count;
      if (elements > maxElements) throw new GoodnotesFormatError('tpl: too many elements');
      const inner = node.inner!;
      // Minimal size check before allocating.
      const minSize = inner.reduce((s, n) => s + (SIZES[n.c] ?? 4), 0);
      if (count * Math.max(minSize, 1) > b.length - p) throw new GoodnotesFormatError('tpl: array larger than data');
      const arr: TplValue[] = [];
      for (let k = 0; k < count; k++) arr.push(inner.length === 1 ? readNode(inner[0]!) : inner.map(readNode));
      return arr;
    }
    if (node.c === 'S') return node.inner!.map(readNode).flat();
    return readScalar(node.c);
  };
  const values = tree.map(readNode);
  return { format, values };
}
