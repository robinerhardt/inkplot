// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import {
  buildProgram,
  DEFAULT_MOTION,
  junctionSpeed,
  moveTime,
  planRun,
  sidewinderX1Template,
  simulate,
  validatePrinterProfile,
  ValidationError,
  type PlotPath,
  type XYMove,
} from '../src/index.js';

const pen = { id: 'p', name: 'Black', color: '#000000', width: 0.4 };

describe('motion planning', () => {
  it('times a long move as a trapezoid and a short one as a triangle', () => {
    // 50 mm/s at 500 mm/s²: 0.1 s and 2.5 mm to speed up, the same to stop, 95 mm cruising.
    expect(moveTime(100, 0, 0, 50, 500)).toBeCloseTo(0.1 + 0.1 + 95 / 50, 9);
    // 1 mm never reaches 50 mm/s: the peak is √(500 · 1) mm/s.
    expect(moveTime(1, 0, 0, 50, 500)).toBeCloseTo((2 * Math.sqrt(500)) / 500, 9);
    // Entering and leaving at full speed is plain cruising.
    expect(moveTime(10, 50, 50, 50, 500)).toBeCloseTo(10 / 50, 9);
    expect(moveTime(0, 0, 0, 50, 500)).toBe(0);
    expect(moveTime(10, 0, 0, 50, Infinity)).toBeCloseTo(10 / 50, 9);
  });

  it('slows down for corners the way junction deviation describes', () => {
    expect(junctionSpeed([1, 0], [1, 0], 500, 0.013)).toBe(Infinity);
    expect(junctionSpeed([1, 0], [-1, 0], 500, 0.013)).toBe(0);
    const s = Math.SQRT1_2; // sin(45°): half of a right angle
    expect(junctionSpeed([1, 0], [0, 1], 500, 0.013)).toBeCloseTo(Math.sqrt((500 * 0.013 * s) / (1 - s)), 9);
    // Sharper corners are slower.
    expect(junctionSpeed([1, 0], [Math.cos(2), Math.sin(2)], 500, 0.013)).toBeLessThan(junctionSpeed([1, 0], [Math.cos(0.3), Math.sin(0.3)], 500, 0.013));
  });

  it('carries speed through a straight line cut into pieces', () => {
    const whole = planRun([{ dx: 100, dy: 0, feed: 50 }], DEFAULT_MOTION);
    const pieces = planRun(Array.from({ length: 50 }, () => ({ dx: 2, dy: 0, feed: 50 })), DEFAULT_MOTION);
    expect(pieces.reduce((a, b) => a + b, 0)).toBeCloseTo(whole[0]!, 9);
  });

  it('takes longer around corners and ignores zero-length moves', () => {
    const line = planRun([{ dx: 40, dy: 0, feed: 50 }], DEFAULT_MOTION)[0]!;
    const square: XYMove[] = [
      { dx: 10, dy: 0, feed: 50 },
      { dx: 0, dy: 10, feed: 50 },
      { dx: 0, dy: 0, feed: 50 },
      { dx: -10, dy: 0, feed: 50 },
      { dx: 0, dy: -10, feed: 50 },
    ];
    const times = planRun(square, DEFAULT_MOTION);
    expect(times[2]).toBe(0);
    expect(times.reduce((a, b) => a + b, 0)).toBeGreaterThan(line);
    // Never faster than cruising the whole way.
    expect(times.reduce((a, b) => a + b, 0)).toBeGreaterThan(40 / 50);
  });

  it('never needs more speed change than the acceleration allows', () => {
    // Long, short, long: the short middle move limits how fast the corners can be taken.
    const moves: XYMove[] = [
      { dx: 50, dy: 0, feed: 100 },
      { dx: 0.05, dy: 0.05, feed: 100 },
      { dx: 50, dy: 0, feed: 100 },
    ];
    const times = planRun(moves, DEFAULT_MOTION);
    for (const t of times) expect(Number.isFinite(t) && t > 0).toBe(true);
    // Each move takes at least its length at full speed.
    moves.forEach((m, i) => expect(times[i]!).toBeGreaterThanOrEqual(Math.hypot(m.dx, m.dy) / m.feed - 1e-12));
  });
});

describe('time estimates', () => {
  // A zigzag "handwriting" stroke: many short segments with sharp turns.
  const zigzag: PlotPath = {
    penId: 'p',
    sourceId: 'zigzag',
    preserveDirection: true,
    orderGroup: 'zigzag',
    role: 'ink',
    points: Array.from({ length: 200 }, (_, i) => [10 + i * 0.5, 20 + (i % 2) * 0.8] as [number, number]),
  };

  it('counts acceleration and corners; without them it is the plain feed estimate', () => {
    const fast = { ...sidewinderX1Template(), motion: { accel: 1e9, zAccel: 1e9, junctionDeviation: 1 } };
    const prog = buildProgram([zigzag], [pen], fast, { preview: true });
    const ideal = simulate(prog).stats;
    const constant = ideal.drawDistance / prog.feeds.draw + (2 * Math.abs(prog.zUp - prog.zDown)) / prog.feeds.z;
    expect(ideal.estimatedSeconds).toBeCloseTo(constant, 2);
    const real = simulate(buildProgram([zigzag], [pen], sidewinderX1Template(), { preview: true })).stats;
    expect(real.drawDistance).toBeCloseTo(ideal.drawDistance, 9);
    expect(real.estimatedSeconds).toBeGreaterThan(ideal.estimatedSeconds * 1.5);
  });

  it('keeps the timeline continuous', () => {
    const { timeline, stats } = simulate(buildProgram([zigzag, { ...zigzag, points: zigzag.points.map(([x, y]) => [x, y + 10] as [number, number]) }], [pen], null, { preview: true }));
    for (let i = 1; i < timeline.length; i++) expect(timeline[i]!.t0).toBeCloseTo(timeline[i - 1]!.t1, 9);
    expect(timeline.at(-1)!.t1).toBeCloseTo(stats.estimatedSeconds, 9);
  });

  it('accepts profiles with and without motion values and checks their range', () => {
    const p = sidewinderX1Template();
    expect(validatePrinterProfile(p).motion).toEqual(DEFAULT_MOTION);
    const { motion: _, ...older } = p;
    expect(() => validatePrinterProfile(older)).not.toThrow();
    expect(() => validatePrinterProfile({ ...p, motion: { ...DEFAULT_MOTION, accel: 0 } })).toThrow(ValidationError);
    expect(() => validatePrinterProfile({ ...p, motion: { ...DEFAULT_MOTION, junctionDeviation: 5 } })).toThrow(ValidationError);
  });
});
