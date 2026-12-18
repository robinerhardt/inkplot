// SPDX-License-Identifier: AGPL-3.0-only
import { expect, test } from 'vitest';
import type { TextItem } from 'pdfjs-dist/types/src/display/api';
import { MM_PER_PT } from '@inkplot/core';
import { asTextObjects, reconstruct } from './pdfText';

const viewport = [1, 0, 0, -1, 0, 600];
function run(str: string, x: number, y: number, dir = 'ltr'): TextItem {
  return { str, transform: [10, 0, 0, 10, x, y], dir, width: 20, height: 10, fontName: 'F1', hasEOL: false };
}

test('reorders fragments, keeps paragraph breaks and maps the baseline to page mm', () => {
  const page = reconstruct([run('Ende', 10, 420), run('Welt', 33, 501), run('Grüße', 10, 500)], viewport);
  expect(page.body).toBe('Grüße Welt\n\nEnde');
  expect(page.lines[0]!.x).toBeCloseTo(10 * MM_PER_PT);
  expect(page.uncertain).toBe(false);
});

test('Japanese vertical columns read from right to left, then top to bottom within a column', () => {
  const page = reconstruct([run('月', 10, 450, 'ttb'), run('本', 30, 470, 'ttb'), run('日', 30, 480, 'ttb')], viewport);
  expect(page.body).toBe('日本\n\n月');
  const font = { kind: 'handwriting', profileId: 'demo', styleId: 'style' } as const;
  expect(asTextObjects(page, font)[0]).toMatchObject({ text: '日本', writingMode: 'vertical', font });
});

test('warn about column gaps, missing glyph maps, invalid coordinates and rotated writing', () => {
  for (const items of [[run('a', 1, 1), run('b', 100, 1)], [run('�', 0, 0)], [run('a', NaN, 0)]]) {
    expect(reconstruct(items, viewport).uncertain).toBe(true);
  }
  expect(reconstruct([run('a', 0, 0)], [0, 1, 1, 0, 0, 0]).uncertain).toBe(true);
});
