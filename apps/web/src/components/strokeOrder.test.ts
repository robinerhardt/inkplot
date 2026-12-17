// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import type { Vec2 } from '@inkplot/core';
import { strokeLabelPositions } from './StrokeOrder';

describe('stroke-order labels', () => {
  it('keeps the numbers of strokes that start at one point apart and inside the box', () => {
    // Like 口: the first two strokes start at the top-left corner, one downwards, one to the right.
    const strokes: Vec2[][] = [
      [[22, 28], [22, 50], [23, 84]],
      [[24, 30], [60, 28], [86, 26]],
      [[27, 82], [55, 81], [82, 80]],
    ];
    const p = strokeLabelPositions(strokes);
    expect(p).toHaveLength(3);
    for (let i = 0; i < p.length; i++) {
      expect(p[i]![0]).toBeGreaterThan(5);
      expect(p[i]![1]).toBeGreaterThan(6);
      for (let j = 0; j < i; j++) expect(Math.hypot(p[i]![0] - p[j]![0], p[i]![1] - p[j]![1])).toBeGreaterThanOrEqual(13);
    }
    // The downward stroke gets its number above its start, the rightward one to the left of it.
    expect(p[0]![1]).toBeLessThan(28);
    expect(p[1]![0]).toBeLessThan(24);
  });
});
