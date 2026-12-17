// SPDX-License-Identifier: AGPL-3.0-only
import { dist, type Vec2 } from '../geometry/index.js';
import type { PlotPath } from './collect.js';

export interface OptimizeOptions {
  /** Reorder units to reduce pen-up travel (default true). */
  reorder?: boolean;
  /** Allow reversing paths that do not preserve direction (default true). */
  allowReverse?: boolean;
  /** Join consecutive non-handwriting paths whose gap is below this (mm); 0 disables. */
  mergeTolerance?: number;
  /** Remove exact duplicate paths (default true). */
  removeDuplicates?: boolean;
  /** Pen order; pens not listed keep first-appearance order. */
  penOrder?: string[];
  /** Start position for travel optimisation (page mm). */
  start?: Vec2;
}

export interface OptimizeResult {
  paths: PlotPath[];
  removedDuplicates: number;
  merged: number;
  travelBefore: number;
  travelAfter: number;
}

export function travelDistance(paths: readonly PlotPath[], start: Vec2 = [0, 0]): number {
  let pos = start;
  let total = 0;
  for (const p of paths) {
    if (!p.points.length) continue;
    total += dist(pos, p.points[0]!);
    pos = p.points[p.points.length - 1]!;
  }
  return total;
}

function pathKey(p: PlotPath): string {
  return p.penId + '|' + p.points.map((q) => `${q[0].toFixed(3)},${q[1].toFixed(3)}`).join(';');
}

/** A unit is a run of paths that must stay together in order (one handwriting/ink object) or a single free path. */
interface Unit {
  paths: PlotPath[];
  start: Vec2;
  end: Vec2;
  reversible: boolean;
}

/**
 * Optimise plot order without altering handwriting:
 * - paths with preserveDirection keep their direction and their order inside their orderGroup;
 * - whole units (objects) may be reordered relative to each other;
 * - free paths (shapes, fills) may be reordered and reversed.
 */
export function optimizePaths(input: readonly PlotPath[], opts: OptimizeOptions = {}): OptimizeResult {
  const start = opts.start ?? [0, 0];
  const travelBefore = travelDistance(input, start);
  let removedDuplicates = 0;
  let paths = input.filter((p) => p.points.length > 0);
  if (opts.removeDuplicates !== false) {
    const seen = new Set<string>();
    paths = paths.filter((p) => {
      if (p.preserveDirection) return true; // never silently drop handwriting strokes
      const k = pathKey(p);
      const kr = p.penId + '|' + [...p.points].reverse().map((q) => `${q[0].toFixed(3)},${q[1].toFixed(3)}`).join(';');
      if (seen.has(k) || seen.has(kr)) {
        removedDuplicates++;
        return false;
      }
      seen.add(k);
      return true;
    });
  }

  // Group by pen, keeping pen order.
  const penOrder: string[] = [...(opts.penOrder ?? [])];
  for (const p of paths) if (!penOrder.includes(p.penId)) penOrder.push(p.penId);
  const out: PlotPath[] = [];
  let pos: Vec2 = start;
  let merged = 0;
  for (const penId of penOrder) {
    const penPaths = paths.filter((p) => p.penId === penId);
    if (!penPaths.length) continue;
    // Build units preserving first-appearance order of groups.
    const unitsByGroup = new Map<string, Unit>();
    const units: Unit[] = [];
    for (const p of penPaths) {
      let u = unitsByGroup.get(p.orderGroup);
      if (!u) {
        u = { paths: [], start: p.points[0]!, end: p.points[p.points.length - 1]!, reversible: !p.preserveDirection };
        unitsByGroup.set(p.orderGroup, u);
        units.push(u);
      }
      u.paths.push(p);
      u.end = p.points[p.points.length - 1]!;
      if (p.preserveDirection) u.reversible = false;
    }
    for (const u of units) if (u.paths.length > 1) u.reversible = false;
    let ordered: { unit: Unit; reversed: boolean }[];
    if (opts.reorder === false) ordered = units.map((unit) => ({ unit, reversed: false }));
    else {
      ordered = [];
      const remaining = new Set(units);
      // Greedy nearest neighbour (O(n²) in units; units are whole objects, so n stays small for handwriting).
      while (remaining.size) {
        let best: Unit | null = null;
        let bestD = Infinity;
        let bestRev = false;
        for (const u of remaining) {
          const d = dist(pos, u.start);
          if (d < bestD) {
            bestD = d;
            best = u;
            bestRev = false;
          }
          if (u.reversible && opts.allowReverse !== false) {
            const dr = dist(pos, u.end);
            if (dr < bestD) {
              bestD = dr;
              best = u;
              bestRev = true;
            }
          }
          if (bestD === 0) break;
        }
        remaining.delete(best!);
        ordered.push({ unit: best!, reversed: bestRev });
        pos = bestRev ? best!.start : best!.end;
      }
    }
    for (const { unit, reversed } of ordered) {
      for (const p of unit.paths) {
        const pts = reversed ? [...p.points].reverse() : p.points;
        const prev = out[out.length - 1];
        const tol = opts.mergeTolerance ?? 0;
        if (
          tol > 0 &&
          prev &&
          prev.penId === p.penId &&
          !prev.preserveDirection &&
          !p.preserveDirection &&
          dist(prev.points[prev.points.length - 1]!, pts[0]!) <= tol
        ) {
          prev.points = [...prev.points, ...pts.slice(1)];
          merged++;
          continue;
        }
        out.push({ ...p, points: pts as Vec2[] });
      }
      pos = out[out.length - 1]!.points[out[out.length - 1]!.points.length - 1]!;
    }
  }
  return { paths: out, removedDuplicates, merged, travelBefore, travelAfter: travelDistance(out, start) };
}
