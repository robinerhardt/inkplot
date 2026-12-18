// SPDX-License-Identifier: AGPL-3.0-only
import { flattenCubic, flattenQuad, type Vec2 } from './index.js';

/** Absolute, normalised path segments (only M, L, C, Q, A, Z). */
export type PathSeg =
  | { c: 'M'; p: Vec2 }
  | { c: 'L'; p: Vec2 }
  | { c: 'C'; c1: Vec2; c2: Vec2; p: Vec2 }
  | { c: 'Q'; c1: Vec2; p: Vec2 }
  | { c: 'A'; rx: number; ry: number; rot: number; large: boolean; sweep: boolean; p: Vec2 }
  | { c: 'Z' };

export interface Subpath {
  points: Vec2[];
  closed: boolean;
}

export class PathParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PathParseError';
  }
}

const PARAMS: Record<string, number> = { m: 2, l: 2, h: 1, v: 1, c: 6, s: 4, q: 4, t: 2, a: 7, z: 0 };
const MAX_SEGMENTS = 2_000_000;

/** Parse SVG path data into absolute segments. Throws PathParseError on malformed input. */
export function parsePathData(d: string): PathSeg[] {
  const out: PathSeg[] = [];
  let i = 0;
  const n = d.length;
  let cmd = '';
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let lastC2: Vec2 | null = null;
  let lastQ: Vec2 | null = null;

  const skipWs = () => {
    while (i < n) {
      const ch = d.charCodeAt(i);
      if (ch === 32 || ch === 9 || ch === 10 || ch === 13 || ch === 12 || ch === 44) i++;
      else break;
    }
  };
  const numRe = /[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/y;
  const readNum = (): number => {
    skipWs();
    numRe.lastIndex = i;
    const m = numRe.exec(d);
    if (!m) throw new PathParseError(`Expected number at position ${i}`);
    i += m[0].length;
    return parseFloat(m[0]);
  };
  const readFlag = (): boolean => {
    skipWs();
    const ch = d[i];
    if (ch !== '0' && ch !== '1') throw new PathParseError(`Expected arc flag at position ${i}`);
    i++;
    return ch === '1';
  };

  for (;;) {
    skipWs();
    if (i >= n) break;
    const ch = d[i]!;
    if (/[a-zA-Z]/.test(ch)) {
      if (!(ch.toLowerCase() in PARAMS)) throw new PathParseError(`Unknown path command "${ch}"`);
      cmd = ch;
      i++;
    } else if (!cmd) throw new PathParseError('Path data must start with a command');
    if (out.length === 0 && cmd.toLowerCase() !== 'm') throw new PathParseError('Path data must start with M');
    if (out.length > MAX_SEGMENTS) throw new PathParseError('Path has too many segments');
    const rel = cmd === cmd.toLowerCase();
    const lc = cmd.toLowerCase();
    const ox = rel ? cx : 0;
    const oy = rel ? cy : 0;
    switch (lc) {
      case 'm': {
        const x = readNum() + ox;
        const y = readNum() + oy;
        out.push({ c: 'M', p: [x, y] });
        cx = sx = x;
        cy = sy = y;
        cmd = rel ? 'l' : 'L'; // subsequent pairs are implicit lineto
        lastC2 = lastQ = null;
        break;
      }
      case 'l': {
        const x = readNum() + ox;
        const y = readNum() + oy;
        out.push({ c: 'L', p: [x, y] });
        cx = x;
        cy = y;
        lastC2 = lastQ = null;
        break;
      }
      case 'h': {
        const x = readNum() + ox;
        out.push({ c: 'L', p: [x, cy] });
        cx = x;
        lastC2 = lastQ = null;
        break;
      }
      case 'v': {
        const y = readNum() + oy;
        out.push({ c: 'L', p: [cx, y] });
        cy = y;
        lastC2 = lastQ = null;
        break;
      }
      case 'c': {
        const c1: Vec2 = [readNum() + ox, readNum() + oy];
        const c2: Vec2 = [readNum() + ox, readNum() + oy];
        const p: Vec2 = [readNum() + ox, readNum() + oy];
        out.push({ c: 'C', c1, c2, p });
        lastC2 = c2;
        lastQ = null;
        [cx, cy] = p;
        break;
      }
      case 's': {
        const c1: Vec2 = lastC2 ? [2 * cx - lastC2[0], 2 * cy - lastC2[1]] : [cx, cy];
        const c2: Vec2 = [readNum() + ox, readNum() + oy];
        const p: Vec2 = [readNum() + ox, readNum() + oy];
        out.push({ c: 'C', c1, c2, p });
        lastC2 = c2;
        lastQ = null;
        [cx, cy] = p;
        break;
      }
      case 'q': {
        const c1: Vec2 = [readNum() + ox, readNum() + oy];
        const p: Vec2 = [readNum() + ox, readNum() + oy];
        out.push({ c: 'Q', c1, p });
        lastQ = c1;
        lastC2 = null;
        [cx, cy] = p;
        break;
      }
      case 't': {
        const c1: Vec2 = lastQ ? [2 * cx - lastQ[0], 2 * cy - lastQ[1]] : [cx, cy];
        const p: Vec2 = [readNum() + ox, readNum() + oy];
        out.push({ c: 'Q', c1, p });
        lastQ = c1;
        lastC2 = null;
        [cx, cy] = p;
        break;
      }
      case 'a': {
        const rx = Math.abs(readNum());
        const ry = Math.abs(readNum());
        const rot = readNum();
        const large = readFlag();
        const sweep = readFlag();
        const p: Vec2 = [readNum() + ox, readNum() + oy];
        out.push({ c: 'A', rx, ry, rot, large, sweep, p });
        lastC2 = lastQ = null;
        [cx, cy] = p;
        break;
      }
      case 'z': {
        out.push({ c: 'Z' });
        cx = sx;
        cy = sy;
        lastC2 = lastQ = null;
        // After Z, another command letter must follow (numbers would be an error), so reset cmd.
        cmd = '';
        skipWs();
        if (i < n && !/[a-zA-Z]/.test(d[i]!)) throw new PathParseError(`Unexpected data after Z at position ${i}`);
        break;
      }
    }
  }
  return out;
}

/** Convert an SVG endpoint arc to polyline points (excluding the start point). */
export function flattenArc(
  p0: Vec2,
  rx: number,
  ry: number,
  rotDeg: number,
  large: boolean,
  sweep: boolean,
  p1: Vec2,
  tolerance: number,
  out: Vec2[] = [],
): Vec2[] {
  if (rx === 0 || ry === 0 || (p0[0] === p1[0] && p0[1] === p1[1])) {
    out.push(p1);
    return out;
  }
  const phi = (rotDeg * Math.PI) / 180;
  const cos = Math.cos(phi);
  const sin = Math.sin(phi);
  const dx = (p0[0] - p1[0]) / 2;
  const dy = (p0[1] - p1[1]) / 2;
  const x1p = cos * dx + sin * dy;
  const y1p = -sin * dx + cos * dy;
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    const s = Math.sqrt(lambda);
    rx *= s;
    ry *= s;
  }
  const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  let coef = Math.sqrt(Math.max(0, num / den));
  if (large === sweep) coef = -coef;
  const cxp = (coef * rx * y1p) / ry;
  const cyp = (-coef * ry * x1p) / rx;
  const cx = cos * cxp - sin * cyp + (p0[0] + p1[0]) / 2;
  const cy = sin * cxp + cos * cyp + (p0[1] + p1[1]) / 2;
  const ang = (ux: number, uy: number, vx: number, vy: number) => {
    const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    return a;
  };
  const theta1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let dtheta = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!sweep && dtheta > 0) dtheta -= 2 * Math.PI;
  if (sweep && dtheta < 0) dtheta += 2 * Math.PI;
  const r = Math.max(rx, ry);
  const step = 2 * Math.acos(Math.max(-1, Math.min(1, 1 - tolerance / r)));
  const segs = Math.max(2, Math.min(720, Math.ceil(Math.abs(dtheta) / Math.max(step, 1e-3))));
  for (let k = 1; k <= segs; k++) {
    const t = theta1 + (dtheta * k) / segs;
    const x = rx * Math.cos(t);
    const y = ry * Math.sin(t);
    out.push(k === segs ? p1 : [cos * x - sin * y + cx, sin * x + cos * y + cy]);
  }
  return out;
}

/** Flatten parsed segments into subpaths with a maximum chord deviation of `tolerance` (mm). */
export function flattenSegments(segs: readonly PathSeg[], tolerance = 0.05): Subpath[] {
  const out: Subpath[] = [];
  let cur: Vec2[] | null = null;
  let start: Vec2 = [0, 0];
  let pos: Vec2 = [0, 0];
  const ensure = () => {
    if (!cur) {
      cur = [pos];
      out.push({ points: cur, closed: false });
    }
    return cur;
  };
  for (const s of segs) {
    switch (s.c) {
      case 'M':
        cur = [s.p];
        out.push({ points: cur, closed: false });
        start = pos = s.p;
        break;
      case 'L':
        ensure().push(s.p);
        pos = s.p;
        break;
      case 'C':
        flattenCubic(pos, s.c1, s.c2, s.p, tolerance, ensure());
        pos = s.p;
        break;
      case 'Q':
        flattenQuad(pos, s.c1, s.p, tolerance, ensure());
        pos = s.p;
        break;
      case 'A':
        flattenArc(pos, s.rx, s.ry, s.rot, s.large, s.sweep, s.p, tolerance, ensure());
        pos = s.p;
        break;
      case 'Z': {
        const c: Vec2[] = ensure();
        const last = c[c.length - 1]!;
        if (last[0] !== start[0] || last[1] !== start[1]) c.push(start);
        out[out.length - 1]!.closed = true;
        pos = start;
        cur = null;
        break;
      }
    }
  }
  return out.filter((sp) => sp.points.length > 0);
}

export function flattenPathData(d: string, tolerance = 0.05): Subpath[] {
  return flattenSegments(parsePathData(d), tolerance);
}

/** Serialise polylines as compact SVG path data (absolute coordinates, 3 decimals). */
export function polylinesToPathData(polys: readonly { points: readonly Vec2[]; closed?: boolean }[]): string {
  const f = (n: number) => {
    const r = Math.round(n * 1000) / 1000;
    return Object.is(r, -0) ? '0' : String(r);
  };
  const parts: string[] = [];
  for (const pl of polys) {
    if (pl.points.length === 0) continue;
    const [p0, ...rest] = pl.points;
    parts.push(`M${f(p0![0])} ${f(p0![1])}` + rest.map((p) => `L${f(p[0])} ${f(p[1])}`).join('') + (pl.closed ? 'Z' : ''));
  }
  return parts.join('');
}
