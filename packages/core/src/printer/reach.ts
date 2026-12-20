// SPDX-License-Identifier: AGPL-3.0-only
import type { PrinterProfile } from './types.js';

type Travel = { min: readonly number[]; max: readonly number[] };

/** Nozzle coordinates for which the tip stays on the bed. Never enlarge holder limits. */
export function penTravel(p: PrinterProfile, live?: Travel) {
  const l = p.limits;
  const dx = p.pen.offsetX ?? 0;
  const dy = p.pen.offsetY ?? 0;
  const xMin = Math.max(l.xMin, live?.min[0] ?? -Infinity, -dx);
  const xMax = Math.min(l.xMax, live?.max[0] ?? Infinity, p.bed.width - dx);
  const yMin = Math.max(l.yMin, live?.min[1] ?? -Infinity, -dy);
  const yMax = Math.min(l.yMax, live?.max[1] ?? Infinity, p.bed.height - dy);
  const known = p.pen.offsetX !== null && p.pen.offsetY !== null;
  const valid = xMax > xMin && yMax > yMin;
  const tip = known && valid ? [xMin + dx, yMin + dy, xMax + dx, yMax + dy] as const : null;
  const contains = (x: number, y: number) => valid && x >= xMin - 1e-6 && x <= xMax + 1e-6 &&
    y >= yMin - 1e-6 && y <= yMax + 1e-6;
  return { ...l, xMin, xMax, yMin, yMax, tip, known, valid, contains };
}

/** Before offset measurement, use the machine limits. Always allow a vertical escape. */
export function withinPenTravel(p: PrinterProfile, position: readonly number[], axis: string, value: number) {
  const range = penTravel(p);
  if (!range.known || (axis === 'Z' && value >= position[2]!)) return true;
  return range.contains(axis === 'X' ? value : position[0]!, axis === 'Y' ? value : position[1]!);
}

/** Only unmeasured, full-bed template limits follow a user edit to bed size. */
export function resizeBed(p: PrinterProfile, axis: 'width' | 'height', value: number): PrinterProfile {
  if (value === p.bed[axis]) return p;
  const min = axis === 'width' ? 'xMin' : 'yMin';
  const max = axis === 'width' ? 'xMax' : 'yMax';
  const template = !p.calibration['plot-area'] && p.limits[min] === 0 && p.limits[max] === p.bed[axis];
  const calibration = { ...p.calibration };
  if (p.calibration['plot-area']) calibration['plot-area'] = { done: false };
  for (const id of ['test-lines', 'test-squares', 'test-handwriting'] as const) {
    if (calibration[id]?.done) calibration[id] = { done: false };
  }
  return { ...p, bed: { ...p.bed, [axis]: value }, limits: template ? { ...p.limits, [max]: value } : p.limits, calibration };
}
