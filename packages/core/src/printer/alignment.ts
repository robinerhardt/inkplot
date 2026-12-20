// SPDX-License-Identifier: AGPL-3.0-only
import { pageToMachine, placementFromProfile } from '../plot/program.js';
import { penTravel } from '../printer/reach.js';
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
    l = penTravel(p);
  return points.every((q) => {
    const [x, y] = pageToMachine(pl, q);
    return l.contains(x, y);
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

/** Machine coordinates for a supervised setup move. A null target means the bare head at bed centre. */
export function setupDestination(
  p: PrinterProfile,
  live: { position: readonly number[]; min: readonly number[]; max: readonly number[] },
  tip: Vec2 | null,
  clearance = 0,
) {
  const { position, min, max } = live;
  const { width, height } = p.bed;
  const { offsetX, offsetY, zUp, zDown } = p.pen;
  const l = p.limits;
  const low = [l.xMin, l.yMin, l.zMin].map((v, i) => Math.max(v, min[i]!));
  const high = [l.xMax, l.yMax, l.zMax].map((v, i) => Math.min(v, max[i]!));
  if (position.length !== 3 || !position.every((v,i) => v >= low[i]! - 0.05 && v <= high[i]! + 0.05)) return null;
  const z = position[2]!;
  let x = width / 2, y = height / 2;
  let raiseTo: number | null = null;
  if (tip) {
    if (!p.calibration['pen-clearance']?.done || !p.calibration['xy-offset']?.done ||
        offsetX === null || offsetY === null || zUp === null || (zDown !== null && zDown >= zUp) ||
        z < Math.max(zUp, clearance) || tip[0] < 0 || tip[0] > width || tip[1] < 0 || tip[1] > height) return null;
    x = tip[0] - offsetX;
    y = tip[1] - offsetY;
  } else {
    if (!p.calibration['home-without-pen']?.done || !p.calibration['install-holder']?.done) return null;
    if (z < 5) raiseTo = 5;
    if ((raiseTo ?? z) < (zUp ?? 0)) return null;
  }
  x = Number(x.toFixed(3));
  y = Number(y.toFixed(3));
  if (tip && !penTravel(p, live).contains(x, y)) return null;
  if (![x, y, raiseTo ?? z].every((v,i) => v >= low[i]! && v <= high[i]!)) return null;
  const distance = Math.hypot(x - position[0]!, y - position[1]!);
  const xyFeed = Math.floor(60 * Math.min(20, p.feeds.travel, p.maxFeeds.xy));
  const zFeed = Math.floor(60 * Math.min(1, p.feeds.z, p.maxFeeds.z));
  // Leave time for acceleration and acknowledgement inside the motion request timeout.
  if (distance < 0.001 || xyFeed < 1 || zFeed < 1 || 60 * (distance / xyFeed + ((raiseTo ?? z) - z) / zFeed) > 75) return null;
  return { x, y, raiseTo, xyFeed, zFeed };
}

/** One vertical stroke only. The visual check stays above first pen contact. */
export function setupDip(p: PrinterProfile, position: readonly number[], inspect: boolean) {
  const { zDown, zUp, compression = 0 } = p.pen;
  const z = position[2];
  if (!p.calibration['pen-contact']?.done || !p.calibration['pen-clearance']?.done ||
      zDown === null || zUp === null || z === undefined || z < zUp || z - zDown > 10 ||
      zUp - zDown - compression < 0.5 || zDown < p.limits.zMin || z > p.limits.zMax) return null;
  const range = penTravel(p);
  if (range.known && !range.contains(position[0]!, position[1]!)) return null;
  const contact = zDown + compression;
  const bottom = Math.ceil((contact + (inspect ? 0.4 : 0)) * 1000) / 1000;
  const top = Math.ceil(z * 1000) / 1000;
  const feed = Math.floor(60 * Math.min(1, p.feeds.z, p.maxFeeds.z));
  if (bottom >= top || top > p.limits.zMax || feed < 1 || (top - bottom) * 120 / feed > 60) return null;
  return { bottom, top, feed };
}
