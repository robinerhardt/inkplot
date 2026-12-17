// SPDX-License-Identifier: AGPL-3.0-only
/** Geometry primitives. All coordinates are millimetres unless stated otherwise. */

export type Vec2 = readonly [number, number];
export type Polyline = Vec2[];

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Affine matrix [a, b, c, d, e, f] mapping (x, y) → (a·x + c·y + e, b·x + d·y + f), SVG convention. */
export type Matrix = readonly [number, number, number, number, number, number];

export const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

export const MM_PER_INCH = 25.4;
export const MM_PER_PT = MM_PER_INCH / 72;

export function multiply(m: Matrix, n: Matrix): Matrix {
  // Returns m · n (apply n first, then m).
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

export function compose(...ms: Matrix[]): Matrix {
  // compose(A, B, C) = A · B · C → C is applied first.
  return ms.reduce<Matrix>((acc, m) => multiply(acc, m), IDENTITY);
}

export function translate(x: number, y: number): Matrix {
  return [1, 0, 0, 1, x, y];
}

export function scale(sx: number, sy: number = sx): Matrix {
  return [sx, 0, 0, sy, 0, 0];
}

export function rotateDeg(deg: number, cx = 0, cy = 0): Matrix {
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  const rot: Matrix = [c, s, -s, c, 0, 0];
  if (cx === 0 && cy === 0) return rot;
  return compose(translate(cx, cy), rot, translate(-cx, -cy));
}

/** Horizontal shear: x' = x + tan(angle)·y. Positive angles slant tops to the right when y points down and is negative above the baseline. */
export function skewXDeg(deg: number): Matrix {
  return [1, 0, Math.tan((deg * Math.PI) / 180), 1, 0, 0];
}

export function skewYDeg(deg: number): Matrix {
  return [1, Math.tan((deg * Math.PI) / 180), 0, 1, 0, 0];
}

export function invert(m: Matrix): Matrix {
  const det = m[0] * m[3] - m[1] * m[2];
  if (Math.abs(det) < 1e-12) throw new Error('Matrix is not invertible');
  const a = m[3] / det;
  const b = -m[1] / det;
  const c = -m[2] / det;
  const d = m[0] / det;
  return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])];
}

export function apply(m: Matrix, p: Vec2): Vec2 {
  return [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];
}

export function applyAll(m: Matrix, pts: readonly Vec2[]): Vec2[] {
  return pts.map((p) => apply(m, p));
}

export function isIdentity(m: Matrix): boolean {
  return m[0] === 1 && m[1] === 0 && m[2] === 0 && m[3] === 1 && m[4] === 0 && m[5] === 0;
}

/** Approximate uniform scale factor of a matrix (geometric mean of axis scales). */
export function matrixScale(m: Matrix): number {
  return Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
}

export function dist(a: Vec2, b: Vec2): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

export function lerp(a: Vec2, b: Vec2, t: number): Vec2 {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

export function polylineLength(pts: readonly Vec2[]): number {
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += dist(pts[i - 1]!, pts[i]!);
  return len;
}

export function emptyBounds(): Bounds {
  return { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
}

export function isEmptyBounds(b: Bounds): boolean {
  return !(b.minX <= b.maxX && b.minY <= b.maxY);
}

export function extendBounds(b: Bounds, p: Vec2): Bounds {
  if (p[0] < b.minX) b.minX = p[0];
  if (p[1] < b.minY) b.minY = p[1];
  if (p[0] > b.maxX) b.maxX = p[0];
  if (p[1] > b.maxY) b.maxY = p[1];
  return b;
}

export function boundsOf(polylines: readonly (readonly Vec2[])[]): Bounds {
  const b = emptyBounds();
  for (const pl of polylines) for (const p of pl) extendBounds(b, p);
  return b;
}

export function unionBounds(a: Bounds, b: Bounds): Bounds {
  return {
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
  };
}

export function boundsContains(outer: Bounds, inner: Bounds, eps = 1e-9): boolean {
  return (
    inner.minX >= outer.minX - eps &&
    inner.minY >= outer.minY - eps &&
    inner.maxX <= outer.maxX + eps &&
    inner.maxY <= outer.maxY + eps
  );
}

function pointSegDist(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  if (l2 === 0) return dist(p, a);
  let t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/** Iterative Ramer–Douglas–Peucker simplification. Keeps first and last point. */
export function simplify(pts: readonly Vec2[], tolerance: number): Vec2[] {
  if (pts.length <= 2 || tolerance <= 0) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [s, e] = stack.pop()!;
    let maxD = 0;
    let idx = -1;
    for (let i = s + 1; i < e; i++) {
      const d = pointSegDist(pts[i]!, pts[s]!, pts[e]!);
      if (d > maxD) {
        maxD = d;
        idx = i;
      }
    }
    if (idx >= 0 && maxD > tolerance) {
      keep[idx] = 1;
      stack.push([s, idx], [idx, e]);
    }
  }
  return pts.filter((_, i) => keep[i] === 1);
}

/** Flatten a quadratic Bézier into points (excluding p0), with max chord error ≤ tolerance. */
export function flattenQuad(p0: Vec2, c: Vec2, p1: Vec2, tolerance: number, out: Vec2[] = []): Vec2[] {
  // Deviation of quad from chord ≤ |p0 - 2c + p1| / 4
  const dd = Math.hypot(p0[0] - 2 * c[0] + p1[0], p0[1] - 2 * c[1] + p1[1]) / 4;
  const n = Math.max(1, Math.min(256, Math.ceil(Math.sqrt(dd / Math.max(tolerance, 1e-6)))));
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    const mt = 1 - t;
    out.push([mt * mt * p0[0] + 2 * mt * t * c[0] + t * t * p1[0], mt * mt * p0[1] + 2 * mt * t * c[1] + t * t * p1[1]]);
  }
  return out;
}

/** Flatten a cubic Bézier into points (excluding p0), with max error ≤ tolerance. */
export function flattenCubic(p0: Vec2, c1: Vec2, c2: Vec2, p1: Vec2, tolerance: number, out: Vec2[] = []): Vec2[] {
  const ddx = Math.max(Math.abs(p0[0] - 2 * c1[0] + c2[0]), Math.abs(c1[0] - 2 * c2[0] + p1[0]));
  const ddy = Math.max(Math.abs(p0[1] - 2 * c1[1] + c2[1]), Math.abs(c1[1] - 2 * c2[1] + p1[1]));
  const dd = Math.hypot(ddx, ddy);
  // Wang's formula: n = sqrt(3/4 · dd / tol)
  const n = Math.max(1, Math.min(512, Math.ceil(Math.sqrt((0.75 * dd) / Math.max(tolerance, 1e-6)))));
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    const mt = 1 - t;
    const a = mt * mt * mt;
    const b = 3 * mt * mt * t;
    const cc = 3 * mt * t * t;
    const d = t * t * t;
    out.push([a * p0[0] + b * c1[0] + cc * c2[0] + d * p1[0], a * p0[1] + b * c1[1] + cc * c2[1] + d * p1[1]]);
  }
  return out;
}

/** Points on an ellipse (closed: first point repeated at the end). */
export function ellipsePoints(cx: number, cy: number, rx: number, ry: number, tolerance: number): Vec2[] {
  const r = Math.max(Math.abs(rx), Math.abs(ry));
  if (r === 0) return [[cx, cy]];
  // Segment count so that sagitta ≤ tolerance: s = r(1 - cos(θ/2))
  const theta = 2 * Math.acos(Math.max(-1, Math.min(1, 1 - tolerance / r)));
  const n = Math.max(12, Math.min(720, Math.ceil((2 * Math.PI) / Math.max(theta, 1e-3))));
  const pts: Vec2[] = [];
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * 2 * Math.PI;
    pts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  return pts;
}

/** Split a polyline into consecutive point runs where both endpoints satisfy `inside`, clipping segments at the boundary of an axis-aligned rectangle. */
export function clipPolylineToRect(pts: readonly Vec2[], r: Bounds): Vec2[][] {
  const out: Vec2[][] = [];
  let cur: Vec2[] = [];
  const inside = (p: Vec2) => p[0] >= r.minX && p[0] <= r.maxX && p[1] >= r.minY && p[1] <= r.maxY;
  if (pts.length === 1) return inside(pts[0]!) ? [[pts[0]!]] : [];
  for (let i = 1; i < pts.length; i++) {
    const seg = clipSegment(pts[i - 1]!, pts[i]!, r);
    if (!seg) {
      if (cur.length > 1) out.push(cur);
      cur = [];
      continue;
    }
    const [a, b] = seg;
    if (cur.length === 0 || dist(cur[cur.length - 1]!, a) > 1e-9) {
      if (cur.length > 1) out.push(cur);
      cur = [a];
    }
    cur.push(b);
    if (b !== pts[i]) {
      out.push(cur);
      cur = [];
    }
  }
  if (cur.length > 1) out.push(cur);
  return out;
}

/** Liang–Barsky segment clipping. Returns the clipped segment, reusing input points where unchanged. */
export function clipSegment(a: Vec2, b: Vec2, r: Bounds): [Vec2, Vec2] | null {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  let t0 = 0;
  let t1 = 1;
  const p = [-dx, dx, -dy, dy];
  const q = [a[0] - r.minX, r.maxX - a[0], a[1] - r.minY, r.maxY - a[1]];
  for (let i = 0; i < 4; i++) {
    const pi = p[i]!;
    const qi = q[i]!;
    if (pi === 0) {
      if (qi < 0) return null;
    } else {
      const t = qi / pi;
      if (pi < 0) {
        if (t > t1) return null;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return null;
        if (t < t1) t1 = t;
      }
    }
  }
  const na: Vec2 = t0 === 0 ? a : [a[0] + t0 * dx, a[1] + t0 * dy];
  const nb: Vec2 = t1 === 1 ? b : [a[0] + t1 * dx, a[1] + t1 * dy];
  return [na, nb];
}

export function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}
