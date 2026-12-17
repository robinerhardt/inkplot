// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { collectPlotPaths, createDocument, identityTransform, NO_RESOURCES, type DocObject, type InkDocument, type Page } from '@inkplot/core';
import { objectBounds } from '../components/render';
import { __test } from './history';
import {
  alignObjects,
  arrangeObjects,
  decompose,
  deleteObjects,
  distributeObjects,
  groupObjects,
  moveToLayer,
  rotateObject,
  scaleObject,
  ungroupObjects,
  updatePage,
} from './model';

const rect = (id: string, x: number, y: number, w = 10, h = 10): DocObject => ({ id, type: 'rect', transform: identityTransform(x, y), width: w, height: h });

function docWith(objs: DocObject[]): InkDocument {
  const d = createDocument('t');
  d.pages[0]!.layers[0]!.objects.push(...objs);
  return d;
}
const page = (d: InkDocument): Page => d.pages[0]!;
const ids = (p: Page) => p.layers.flatMap((l) => l.objects.map((o) => o.id));

describe('editor model', () => {
  it('groups and ungroups without moving anything on paper', () => {
    const d = docWith([rect('a', 20, 30), { ...rect('b', 50, 60), transform: { x: 50, y: 60, rotation: 30, scaleX: 2, scaleY: 1 } }, rect('c', 0, 0)]);
    const before = collectPlotPaths(d, 0, NO_RESOURCES).paths.map((p) => p.points);
    const g = groupObjects(page(d), ['a', 'b'], NO_RESOURCES, 'grp1');
    expect(g.groupId).toBe('grp1');
    expect(ids(g.page)).toEqual(['grp1', 'c']);
    const grouped = { ...d, pages: [g.page] };
    const mid = collectPlotPaths(grouped, 0, NO_RESOURCES).paths;
    // Grouped objects keep their stacking position: group sits where the top-most member was.
    expect(mid.map((p) => p.points.length)).toEqual([before[0]!.length, before[1]!.length, before[2]!.length]);
    mid.forEach((p, i) => p.points.forEach((q, k) => expect(q[0]).toBeCloseTo(before[i]![k]![0], 6)));
    const u = ungroupObjects(g.page, ['grp1']);
    expect(u.ids).toEqual(['a', 'b']);
    const after = collectPlotPaths({ ...d, pages: [u.page] }, 0, NO_RESOURCES).paths.map((p) => p.points);
    after.forEach((pts, i) => pts.forEach((q, k) => {
      expect(q[0]).toBeCloseTo(before[i]![k]![0], 6);
      expect(q[1]).toBeCloseTo(before[i]![k]![1], 6);
    }));
  });

  it('decomposes translate·rotate·scale matrices', () => {
    const r = (60 * Math.PI) / 180;
    const t = decompose([Math.cos(r) * 2, Math.sin(r) * 2, -Math.sin(r) * 3, Math.cos(r) * 3, 5, 7]);
    expect(t).toMatchObject({ x: 5, y: 7, rotation: 60, scaleX: 2, scaleY: 3 });
  });

  it('rotates about a pivot and scales about an anchor', () => {
    const o = rect('a', 10, 0);
    const r = rotateObject(o, [0, 0], 90);
    expect(r.transform.x).toBeCloseTo(0, 9);
    expect(r.transform.y).toBeCloseTo(10, 9);
    expect(r.transform.rotation).toBe(90);
    const s = scaleObject(o, [0, 0], 2, 3);
    expect(objectBounds(s, NO_RESOURCES)).toEqual({ minX: 20, minY: 0, maxX: 40, maxY: 30 });
    // Rotated objects scale uniformly so no skew is introduced.
    const rs = scaleObject(r, [0, 0], 2, 3);
    expect(rs.transform.scaleX).toBe(2);
    expect(rs.transform.scaleY).toBe(2);
  });

  it('aligns to the selection and distributes with equal gaps', () => {
    const d = docWith([rect('a', 0, 0), rect('b', 40, 5, 10, 20), rect('c', 100, 50)]);
    const left = alignObjects(page(d), ['a', 'b', 'c'], 'left', NO_RESOURCES);
    expect(left.layers[0]!.objects.map((o) => o.transform.x)).toEqual([0, 0, 0]);
    const bottom = alignObjects(page(d), ['a', 'b', 'c'], 'bottom', NO_RESOURCES);
    expect(bottom.layers[0]!.objects.map((o) => objectBounds(o, NO_RESOURCES).maxY)).toEqual([60, 60, 60]);
    const dist = distributeObjects(page(d), ['a', 'b', 'c'], 'h', NO_RESOURCES);
    const xs = dist.layers[0]!.objects.map((o) => o.transform.x);
    expect(xs[1]! - (xs[0]! + 10)).toBeCloseTo(xs[2]! - (xs[1]! + 10), 9);
  });

  it('single-object align uses the page margin box', () => {
    const d = docWith([rect('a', 50, 50)]);
    const p = alignObjects(page(d), ['a'], 'right', NO_RESOURCES);
    expect(objectBounds(p.layers[0]!.objects[0]!, NO_RESOURCES).maxX).toBe(page(d).width - page(d).margins.right);
  });

  it('respects locks when deleting and arranging', () => {
    const d = docWith([rect('a', 0, 0), { ...rect('b', 0, 0), locked: true }, rect('c', 0, 0)]);
    expect(ids(deleteObjects(page(d), new Set(['a', 'b'])))).toEqual(['b', 'c']);
    expect(ids(arrangeObjects(page(d), new Set(['a']), 'front'))).toEqual(['b', 'c', 'a']);
    expect(ids(arrangeObjects(page(d), new Set(['c']), 'backward'))).toEqual(['a', 'c', 'b']);
  });

  it('moves objects between layers', () => {
    const d = docWith([rect('a', 0, 0)]);
    const p0 = page(d);
    const p = { ...p0, layers: [...p0.layers, { id: 'L2', name: 'L2', visible: true, locked: false, objects: [] }] };
    const m = moveToLayer(p, new Set(['a']), 'L2');
    expect(m.layers[0]!.objects).toHaveLength(0);
    expect(m.layers[1]!.objects.map((o) => o.id)).toEqual(['a']);
  });

  it('shares unchanged structure (cheap undo, cached geometry)', () => {
    const d = docWith([rect('a', 0, 0), rect('b', 20, 0)]);
    const n = updatePage(d, 0, (p) => alignObjects(p, ['a'], 'top', NO_RESOURCES));
    expect(n.pens).toBe(d.pens);
    expect(n.pages[0]!.layers[0]!.objects[1]).toBe(d.pages[0]!.layers[0]!.objects[1]);
  });
});

describe('editor history', () => {
  const { reducer, initState } = __test;
  const move = (dx: number) => (doc: InkDocument) =>
    updatePage(doc, 0, (p) => ({ ...p, layers: p.layers.map((l) => ({ ...l, objects: l.objects.map((o) => ({ ...o, transform: { ...o.transform, x: o.transform.x + dx } })) })) }));
  const x = (s: ReturnType<typeof initState>) => s.doc.pages[0]!.layers[0]!.objects[0]!.transform.x;

  it('undoes and redoes changes', () => {
    let s = initState(docWith([rect('a', 0, 0)]));
    s = reducer(s, { type: 'change', recipe: move(5), opts: {}, time: 0 });
    s = reducer(s, { type: 'change', recipe: move(5), opts: {}, time: 5000 });
    expect(x(s)).toBe(10);
    s = reducer(s, { type: 'undo' });
    expect(x(s)).toBe(5);
    s = reducer(s, { type: 'redo' });
    expect(x(s)).toBe(10);
  });

  it('coalesces keyed changes and gestures into one step', () => {
    let s = initState(docWith([rect('a', 0, 0)]));
    for (let i = 0; i < 5; i++) s = reducer(s, { type: 'change', recipe: move(1), opts: { key: 'nudge' }, time: i * 100 });
    expect(s.past).toHaveLength(1);
    s = reducer(s, { type: 'begin' });
    for (let i = 0; i < 10; i++) s = reducer(s, { type: 'change', recipe: move(1), opts: {}, time: 10_000 + i });
    s = reducer(s, { type: 'end' });
    expect(x(s)).toBe(15);
    expect(s.past).toHaveLength(2);
    s = reducer(s, { type: 'undo' });
    expect(x(s)).toBe(5);
  });

  it('cancels a gesture back to its start', () => {
    let s = initState(docWith([rect('a', 0, 0)]));
    s = reducer(s, { type: 'begin' });
    s = reducer(s, { type: 'change', recipe: move(7), opts: {}, time: 0 });
    s = reducer(s, { type: 'cancel' });
    expect(x(s)).toBe(0);
    expect(s.past).toHaveLength(0);
  });

  it('drops selection ids that no longer exist', () => {
    let s = initState(docWith([rect('a', 0, 0)]));
    s = reducer(s, { type: 'select', ids: ['a', 'zzz'] });
    expect(s.selection).toEqual(['a']);
    s = reducer(s, { type: 'change', recipe: (d) => updatePage(d, 0, (p) => deleteObjects(p, new Set(['a']))), opts: {}, time: 0 });
    expect(s.selection).toEqual([]);
  });
});
