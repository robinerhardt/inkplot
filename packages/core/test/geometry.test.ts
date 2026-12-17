// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import {
  apply,
  clipPolylineToRect,
  compose,
  createRng,
  ellipsePoints,
  flattenCubic,
  flattenPathData,
  invert,
  parsePathData,
  PathParseError,
  polylineLength,
  polylinesToPathData,
  rotateDeg,
  scale,
  simplify,
  transformMatrix,
  translate,
  type Vec2,
} from '../src/index.js';

const close = (a: Vec2, b: Vec2, eps = 1e-9) => {
  expect(a[0]).toBeCloseTo(b[0], 6);
  expect(a[1]).toBeCloseTo(b[1], 6);
  void eps;
};

describe('matrices and coordinate transforms', () => {
  it('composes right-to-left (last applied first)', () => {
    const m = compose(translate(10, 0), scale(2));
    close(apply(m, [1, 1]), [12, 2]);
  });

  it('rotates clockwise on screen for positive degrees (y down)', () => {
    close(apply(rotateDeg(90), [1, 0]), [0, 1]);
  });

  it('inverts', () => {
    const m = compose(translate(3, 4), rotateDeg(33), scale(2, 0.5));
    const p: Vec2 = [5, -7];
    close(apply(invert(m), apply(m, p)), p);
  });

  it('object transform = translate · rotate · scale', () => {
    const m = transformMatrix({ x: 100, y: 50, rotation: 90, scaleX: 2, scaleY: 1 });
    close(apply(m, [1, 0]), [100, 52]);
  });
});

describe('curves and polylines', () => {
  it('flattens cubic within tolerance', () => {
    const pts = flattenCubic([0, 0], [0, 10], [10, 10], [10, 0], 0.01);
    expect(pts.at(-1)).toEqual([10, 0]);
    // Midpoint of this symmetric cubic is (5, 7.5)
    const mid = pts.reduce((best, p) => (Math.abs(p[0] - 5) < Math.abs(best[0] - 5) ? p : best));
    expect(mid[1]).toBeGreaterThan(7.4);
  });

  it('ellipse sagitta respects tolerance', () => {
    const pts = ellipsePoints(0, 0, 50, 50, 0.01);
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1]!;
      const b = pts[i]!;
      const mid: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      expect(50 - Math.hypot(...mid)).toBeLessThanOrEqual(0.0101);
    }
  });

  it('simplify keeps endpoints and removes collinear points', () => {
    const line: Vec2[] = Array.from({ length: 100 }, (_, i) => [i, 0]);
    expect(simplify(line, 0.01)).toEqual([[0, 0], [99, 0]]);
  });

  it('clips polylines to a rectangle', () => {
    const parts = clipPolylineToRect([[-5, 5], [5, 5], [15, 5]], { minX: 0, minY: 0, maxX: 10, maxY: 10 });
    expect(parts).toHaveLength(1);
    expect(parts[0]![0]).toEqual([0, 5]);
    expect(parts[0]!.at(-1)).toEqual([10, 5]);
  });
});

describe('SVG path data', () => {
  it('parses absolute and relative commands with implicit lineto', () => {
    const subs = flattenPathData('m10 10 5 0 0 5 h-5 z M 0 0 L 1 1');
    expect(subs).toHaveLength(2);
    expect(subs[0]!.closed).toBe(true);
    expect(subs[0]!.points).toEqual([[10, 10], [15, 10], [15, 15], [10, 15], [10, 10]]);
  });

  it('handles compact numbers like 1.5.5 and exponents', () => {
    const segs = parsePathData('M1.5.5L1e1-2');
    expect(segs[0]).toEqual({ c: 'M', p: [1.5, 0.5] });
    expect(segs[1]).toEqual({ c: 'L', p: [10, -2] });
  });

  it('flattens arcs onto the circle', () => {
    const [sp] = flattenPathData('M10 0 A10 10 0 0 1 -10 0', 0.01);
    for (const p of sp!.points) expect(Math.hypot(p[0], p[1])).toBeCloseTo(10, 3);
    expect(sp!.points.some((p) => p[1] > 9.9)).toBe(true); // sweep=1 goes through +y
  });

  it('smooth curves reflect control points', () => {
    const segs = parsePathData('M0 0 C0 10 10 10 10 0 S20 -10 20 0');
    expect(segs[2]).toMatchObject({ c: 'C', c1: [10, -10] });
  });

  it('rejects malformed data', () => {
    expect(() => parsePathData('L 1 2')).toThrow(PathParseError);
    expect(() => parsePathData('M 1')).toThrow(PathParseError);
    expect(() => parsePathData('M 1 2 X 3')).toThrow(PathParseError);
    expect(() => parsePathData('M0 0 A1 1 0 2 0 3 3')).toThrow(PathParseError);
  });

  it('round-trips polylines', () => {
    const d = polylinesToPathData([{ points: [[0, 0], [1.23456, -2]], closed: true }]);
    expect(d).toBe('M0 0L1.235 -2Z');
    expect(polylineLength(flattenPathData(d)[0]!.points)).toBeGreaterThan(0);
  });
});

describe('seeded random', () => {
  it('is deterministic and seed-sensitive', () => {
    const a = createRng(42);
    const b = createRng(42);
    const c = createRng(43);
    const sa = Array.from({ length: 5 }, () => a.next());
    expect(Array.from({ length: 5 }, () => b.next())).toEqual(sa);
    expect(Array.from({ length: 5 }, () => c.next())).not.toEqual(sa);
  });

  it('forks are stable and independent', () => {
    const x = createRng('seed').fork('drift').next();
    expect(createRng('seed').fork('drift').next()).toBe(x);
    expect(createRng('seed').fork('choice').next()).not.toBe(x);
  });

  it('normal() has roughly zero mean and unit sd', () => {
    const r = createRng(7);
    const xs = Array.from({ length: 20000 }, () => r.normal());
    const mean = xs.reduce((s, v) => s + v, 0) / xs.length;
    const sd = Math.sqrt(xs.reduce((s, v) => s + (v - mean) ** 2, 0) / xs.length);
    expect(Math.abs(mean)).toBeLessThan(0.03);
    expect(Math.abs(sd - 1)).toBeLessThan(0.03);
  });
});
