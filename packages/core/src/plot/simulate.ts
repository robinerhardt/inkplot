// SPDX-License-Identifier: AGPL-3.0-only
import { emptyBounds, extendBounds, type Bounds, type Vec2 } from '../geometry/index.js';
import type { PlotProgram } from './program.js';

export interface TimelineSegment {
  kind: 'draw' | 'travel' | 'z' | 'tool';
  /** Page mm. For z/tool segments from === to. */
  from: Vec2;
  to: Vec2;
  t0: number;
  t1: number;
  path: number;
  penId: string;
}

export interface PlotStats {
  drawDistance: number;
  travelDistance: number;
  penLifts: number;
  penChanges: number;
  /** Seconds, excluding the time the user needs for manual pen changes. */
  estimatedSeconds: number;
  machineBounds: Bounds;
  pageBounds: Bounds;
  strokes: number;
}

export interface Simulation {
  stats: PlotStats;
  timeline: TimelineSegment[];
}

/** Constant-feed time estimate (no acceleration modelling — real plots run somewhat slower). */
export function simulate(program: PlotProgram): Simulation {
  const { feeds, zUp, zDown } = program;
  const zTime = Math.abs(zUp - zDown) / Math.max(feeds.z, 1e-6);
  let t = 0;
  let mpos: Vec2 | null = null;
  let ppos: Vec2 = [0, 0];
  let penId = program.pens[0]?.id ?? '';
  let drawDistance = 0;
  let travelDistance = 0;
  let penLifts = 0;
  let penChanges = 0;
  let strokes = 0;
  const machineBounds = emptyBounds();
  const pageBounds = emptyBounds();
  const timeline: TimelineSegment[] = [];
  let pathIdx = -1;
  for (const op of program.ops) {
    switch (op.k) {
      case 'travel': {
        const m: Vec2 = [op.x, op.y];
        const p: Vec2 = [op.px, op.py];
        if (mpos) {
          const d = Math.hypot(m[0] - mpos[0], m[1] - mpos[1]);
          travelDistance += d;
          const dt = d / feeds.travel;
          timeline.push({ kind: 'travel', from: ppos, to: p, t0: t, t1: t + dt, path: pathIdx, penId });
          t += dt;
        }
        extendBounds(machineBounds, m);
        mpos = m;
        ppos = p;
        break;
      }
      case 'draw': {
        const m: Vec2 = [op.x, op.y];
        const p: Vec2 = [op.px, op.py];
        const d = mpos ? Math.hypot(m[0] - mpos[0], m[1] - mpos[1]) : 0;
        drawDistance += d;
        const dt = d / feeds.draw;
        timeline.push({ kind: 'draw', from: ppos, to: p, t0: t, t1: t + dt, path: op.path, penId });
        t += dt;
        extendBounds(machineBounds, m);
        extendBounds(pageBounds, p);
        extendBounds(pageBounds, ppos);
        mpos = m;
        ppos = p;
        break;
      }
      case 'down':
        pathIdx = op.path;
        strokes++;
        timeline.push({ kind: 'z', from: ppos, to: ppos, t0: t, t1: t + zTime, path: op.path, penId });
        t += zTime;
        break;
      case 'up':
        penLifts++;
        timeline.push({ kind: 'z', from: ppos, to: ppos, t0: t, t1: t + zTime, path: pathIdx, penId });
        t += zTime;
        break;
      case 'tool':
        penChanges++;
        penId = op.penId;
        timeline.push({ kind: 'tool', from: ppos, to: ppos, t0: t, t1: t, path: pathIdx, penId });
        break;
      default:
        break;
    }
  }
  return {
    stats: { drawDistance, travelDistance, penLifts, penChanges, estimatedSeconds: t, machineBounds, pageBounds, strokes },
    timeline,
  };
}

/** Binary search: index of the last timeline segment starting at or before time t. */
export function segmentAt(timeline: readonly TimelineSegment[], t: number): number {
  let lo = 0;
  let hi = timeline.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (timeline[mid]!.t0 <= t) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}
