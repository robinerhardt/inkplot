// SPDX-License-Identifier: AGPL-3.0-only
import { pageToMachine, placementFromProfile } from '../plot/program.js';
import type { PrinterProfile } from './types.js';
import type { Vec2 } from '../geometry/index.js';

export function corners(width: number, height: number): Vec2[] {
  return [
    [0, 0],
    [width, 0],
    [width, height],
    [0, height],
  ];
}
export interface SheetPosition {
  width: number;
  height: number;
  points: Vec2[];
}

/** Measurements are pen-tip coordinates, clockwise from the page top left.
 * Fit only a proper rotation after applying the printer's axis conventions. */
export function alignPaper(p: PrinterProfile, { width, height, points }: SheetPosition) {
  if (
    ![2, 4].includes(points.length) ||
    ![width, height].every((x) => Number.isFinite(x) && x >= 10 && x <= 5000) ||
    !points.every((q) => Array.isArray(q) && q.length === 2 && q.every(Number.isFinite))
  )
    throw new RangeError('measurements');
  const base = { originX: 0, originY: 0, xDir: p.paper.xDir, yDir: p.paper.yDir, swapAxes: p.paper.swapAxes, offsetX: 0, offsetY: 0 };
  const model = corners(width, height)
    .slice(0, points.length)
    .map((q) => pageToMachine(base, q));
  const center = (list: Vec2[]): Vec2 => list.reduce<Vec2>(([x, y], [a, b]) => [x + a / list.length, y + b / list.length], [0, 0]);
  const [u, v] = center(model),
    [x, y] = center(points);
  let dot = 0,
    cross = 0;
  model.forEach(([a, b], i) => {
    const [c, d] = points[i]!;
    dot += (a - u) * (c - x) + (b - v) * (d - y);
    cross += (a - u) * (d - y) - (b - v) * (c - x);
  });
  const rotation = Math.atan2(cross, dot),
    cos = Math.cos(rotation),
    sin = Math.sin(rotation);
  const paper = { ...p.paper, originX: x - u * cos + v * sin, originY: y - u * sin - v * cos, rotation };
  const pl = { ...base, ...paper };
  const error = Math.max(
    ...model.map((_, i) => {
      const [a, b] = pageToMachine(pl, corners(width, height)[i]!);
      return Math.hypot(a - points[i]![0], b - points[i]![1]);
    }),
  );
  const edge = (a: number, b: number) => Math.hypot(points[a]![0] - points[b]![0], points[a]![1] - points[b]![1]);
  const w = points.length === 4 ? (edge(0, 1) + edge(2, 3)) / 2 : edge(0, 1);
  const h = points.length === 4 ? (edge(1, 2) + edge(3, 0)) / 2 : null;
  const valid = error <= 0.5 && Math.abs(w - width) <= 0.75 && (h === null || Math.abs(h - height) <= 0.75);
  return { paper, error, valid, w, h };
}

export function reachable(p: PrinterProfile, points: Vec2[]) {
  const pl = placementFromProfile(p),
    l = p.limits;
  return points.every((q) => {
    const [x, y] = pageToMachine(pl, q);
    return x >= l.xMin && x <= l.xMax && y >= l.yMin && y <= l.yMax;
  });
}

export function contactHeight(p: PrinterProfile, contact: number, lift: number, spring: boolean, compensation: number) {
  if (
    ![contact, lift, compensation].every(Number.isFinite) ||
    compensation < 0 ||
    compensation > (spring ? 0.2 : 0) ||
    contact - compensation < p.limits.zMin ||
    lift > p.limits.zMax ||
    lift - contact < 0.5
  )
    throw new RangeError('clearance');
  return { ...p.pen, zDown: Number((contact - compensation).toFixed(3)), zUp: lift };
}
