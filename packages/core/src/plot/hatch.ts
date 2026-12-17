// SPDX-License-Identifier: AGPL-3.0-only
import { apply, invert, rotateDeg, type Vec2 } from '../geometry/index.js';

/**
 * Generate hatch lines filling closed polygons (even-odd rule).
 * Lines alternate direction (boustrophedon) to reduce travel.
 */
export function hatchPolygons(polygons: readonly (readonly Vec2[])[], spacing: number, angleDeg: number): Vec2[][] {
  if (spacing <= 0) return [];
  const rot = rotateDeg(-angleDeg);
  const back = invert(rot);
  const polys = polygons.filter((p) => p.length >= 3).map((p) => p.map((q) => apply(rot, q)));
  if (!polys.length) return [];
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of polys)
    for (const q of p) {
      minY = Math.min(minY, q[1]);
      maxY = Math.max(maxY, q[1]);
    }
  const lines: Vec2[][] = [];
  const count = Math.floor((maxY - minY) / spacing);
  if (count > 100_000) throw new Error('Hatch spacing too small for this shape');
  let flip = false;
  for (let i = 0; i <= count; i++) {
    const y = minY + spacing * (i + 0.5);
    if (y >= maxY) break;
    const xs: number[] = [];
    for (const p of polys) {
      for (let j = 0; j < p.length; j++) {
        const a = p[j]!;
        const b = p[(j + 1) % p.length]!;
        if (a[1] === b[1]) continue;
        const lo = Math.min(a[1], b[1]);
        const hi = Math.max(a[1], b[1]);
        if (y < lo || y >= hi) continue;
        xs.push(a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
      }
    }
    xs.sort((m, n) => m - n);
    const row: Vec2[][] = [];
    for (let k = 0; k + 1 < xs.length; k += 2) {
      if (xs[k + 1]! - xs[k]! < 1e-6) continue;
      row.push([apply(back, [xs[k]!, y]), apply(back, [xs[k + 1]!, y])]);
    }
    if (flip) row.reverse().forEach((seg) => seg.reverse());
    lines.push(...row);
    flip = !flip;
  }
  return lines;
}
