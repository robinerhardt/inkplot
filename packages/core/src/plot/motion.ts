// SPDX-License-Identifier: AGPL-3.0-only
import type { Vec2 } from '../geometry/index.js';

/**
 * Motion timing modelled on a printer's planner (Marlin, GRBL): trapezoidal speed profiles with
 * a fixed acceleration, cornering speed from junction deviation, and look-ahead over each run of
 * XY moves. Z moves, pen changes and pauses are full stops. Not modelled: serial transfer limits
 * (many tiny segments over USB), the firmware's finite planner buffer, and input shaping. These
 * make real plots somewhat slower again.
 */
export interface MotionLimits {
  /** XY acceleration, mm/s² (Marlin `M204 P`/`T`, Klipper `max_accel`, GRBL `$120`/`$121`). */
  accel: number;
  /** Z acceleration, mm/s² (Marlin `M201 Z`, GRBL `$122`). */
  zAccel: number;
  /**
   * Junction deviation, mm (Marlin `M205 J`, GRBL `$11`). Klipper describes cornering as
   * `square_corner_velocity` instead: junction deviation = scv² × (√2 − 1) / max_accel.
   */
  junctionDeviation: number;
}

/** Cautious values for a stock printer; the planner's real values come from `M503` and similar. */
export const DEFAULT_MOTION: MotionLimits = { accel: 500, zAccel: 100, junctionDeviation: 0.013 };

/** Speeds (mm/s) for previews and estimates without a printer profile. */
export const PREVIEW_FEEDS: Readonly<{ draw: number; travel: number; z: number }> = { draw: 30, travel: 60, z: 5 };

/** Seconds for a straight move of length `l` entered at `v0`, left at `v1`, cruising at `vn`. */
export function moveTime(l: number, v0: number, v1: number, vn: number, a: number): number {
  if (!(l > 0)) return 0;
  if (!(a > 0) || !Number.isFinite(a)) return l / vn;
  const peak2 = (2 * a * l + v0 * v0 + v1 * v1) / 2;
  if (peak2 >= vn * vn) {
    const accelerating = (vn * vn - v0 * v0) / (2 * a);
    const braking = (vn * vn - v1 * v1) / (2 * a);
    return (vn - v0) / a + (vn - v1) / a + (l - accelerating - braking) / vn;
  }
  const peak = Math.sqrt(peak2);
  return (peak - v0) / a + (peak - v1) / a;
}

/** Highest speed through a corner from direction `u` into direction `w` (unit vectors). */
export function junctionSpeed(u: Vec2, w: Vec2, accel: number, deviation: number): number {
  const cosTheta = -(u[0] * w[0] + u[1] * w[1]);
  if (cosTheta > 0.999999) return 0; // turning back on itself
  if (cosTheta < -0.999999) return Infinity; // straight on
  const sinHalf = Math.sqrt(0.5 * (1 - cosTheta));
  return Math.sqrt((accel * deviation * sinHalf) / (1 - sinHalf));
}

export interface XYMove {
  dx: number;
  dy: number;
  /** Cruise speed, mm/s. */
  feed: number;
}

/** Seconds for each move of a run that starts and ends at rest. */
export function planRun(moves: readonly XYMove[], limits: MotionLimits): number[] {
  const a = limits.accel;
  const len = moves.map((m) => Math.hypot(m.dx, m.dy));
  const idx = moves.map((_, i) => i).filter((i) => len[i]! > 0);
  const n = idx.length;
  const entry = new Array<number>(n).fill(0);
  const exit = new Array<number>(n).fill(0);
  // Corner limits; the first move starts from rest.
  for (let k = 1; k < n; k++) {
    const p = moves[idx[k - 1]!]!;
    const q = moves[idx[k]!]!;
    const lp = len[idx[k - 1]!]!;
    const lq = len[idx[k]!]!;
    entry[k] = Math.min(junctionSpeed([p.dx / lp, p.dy / lp], [q.dx / lq, q.dy / lq], a, limits.junctionDeviation), p.feed, q.feed);
  }
  // Backward: every move must be able to brake to the next one's entry (the last stops).
  let next = 0;
  for (let k = n - 1; k >= 0; k--) {
    exit[k] = next;
    entry[k] = Math.min(entry[k]!, Math.sqrt(next * next + 2 * a * len[idx[k]!]!));
    next = entry[k]!;
  }
  // Forward: and reach its exit speed from its entry.
  let v = 0;
  for (let k = 0; k < n; k++) {
    entry[k] = Math.min(entry[k]!, v);
    exit[k] = Math.min(exit[k]!, Math.sqrt(entry[k]! * entry[k]! + 2 * a * len[idx[k]!]!));
    v = exit[k]!;
  }
  const times = new Array<number>(moves.length).fill(0);
  idx.forEach((i, k) => {
    times[i] = moveTime(len[i]!, entry[k]!, exit[k]!, moves[i]!.feed, a);
  });
  return times;
}
