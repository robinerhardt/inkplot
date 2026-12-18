// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from 'vitest';
import { traceInk } from './traceInk';

function trace(rows: string[], threshold = 160) {
  return traceInk(Uint8Array.from([...rows.join('')], x => x === '#' ? 0 : x === '+' ? 120 : 255), rows[0]!.length, rows.length, threshold, 0.6);
}

test('retains a closed loop, an isolated dot and a line touching the border', () => {
  const paths = trace(['#####..#', '#...#..#', '#...#..#', '#...#...', '#####..#'])!;
  expect(paths).toHaveLength(3);
  const loop = paths.find(p => p.length > 3)!;
  expect(loop[0]).toEqual(loop.at(-1));
  expect(paths.some(p => p.length === 1)).toBe(true);
});

test('splits crossings at junctions and respects the threshold', () => {
  expect(trace(['..#..', '..#..', '#####', '..#..', '..#..'])).toHaveLength(4);
  expect(trace(['+++++'], 100)).toEqual([]);
  expect(trace(['+++++'])).toHaveLength(1);
});

test('reduces thick lines and refuses excessive density and noise', () => {
  expect(trace(['##########', '##########', '##########'])).toHaveLength(1);
  expect(traceInk(new Uint8Array(1024 * 1024), 1024, 1024, 128, 1)).toBeNull();
  expect(trace(Array.from({ length: 200 }, (_, i) => (i % 2 ? '..' : '.#').repeat(100)))).toBeNull();
});
