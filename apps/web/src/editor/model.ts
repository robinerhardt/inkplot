// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Pure, immutable editing operations on InkDocument. Every function returns new objects for whatever it changes
 * and shares everything else (cheap undo history and cached geometry by identity).
 */
import {
  apply,
  boundsOf,
  clonePage,
  cloneWithNewIds,
  createLayer,
  createPage,
  invert,
  isEmptyBounds,
  multiply,
  newId,
  transformMatrix,
  type Bounds,
  type DocObject,
  type GroupObject,
  type InkDocument,
  type Layer,
  type Matrix,
  type Page,
  type ResourceResolver,
  type Transform,
  type Vec2,
} from '@inkplot/core';
import { objectBounds, selectionBounds } from '../components/render';

export const now = () => new Date().toISOString();

export function updatePage(doc: InkDocument, pageIndex: number, fn: (p: Page) => Page): InkDocument {
  const page = doc.pages[pageIndex];
  if (!page) return doc;
  const next = fn(page);
  if (next === page) return doc;
  const pages = doc.pages.slice();
  pages[pageIndex] = next;
  return { ...doc, pages };
}

export function updateLayer(page: Page, layerId: string, fn: (l: Layer) => Layer): Page {
  const i = page.layers.findIndex((l) => l.id === layerId);
  if (i < 0) return page;
  const next = fn(page.layers[i]!);
  if (next === page.layers[i]) return page;
  const layers = page.layers.slice();
  layers[i] = next;
  return { ...page, layers };
}

/** Map top-level objects whose id is in `ids` (on any layer). */
export function mapObjects(page: Page, ids: ReadonlySet<string>, fn: (o: DocObject, layer: Layer) => DocObject): Page {
  let changed = false;
  const layers = page.layers.map((l) => {
    let lc = false;
    const objects = l.objects.map((o) => {
      if (!ids.has(o.id)) return o;
      const n = fn(o, l);
      if (n !== o) lc = true;
      return n;
    });
    if (!lc) return l;
    changed = true;
    return { ...l, objects };
  });
  return changed ? { ...page, layers } : page;
}

export function findTop(page: Page, id: string): { layer: Layer; obj: DocObject; index: number } | null {
  for (const layer of page.layers) {
    const index = layer.objects.findIndex((o) => o.id === id);
    if (index >= 0) return { layer, obj: layer.objects[index]!, index };
  }
  return null;
}

export function selectedObjects(page: Page, ids: readonly string[]): DocObject[] {
  const set = new Set(ids);
  const out: DocObject[] = [];
  for (const l of page.layers) for (const o of l.objects) if (set.has(o.id)) out.push(o);
  return out;
}

/** Selected objects that may be edited (not locked, layer not locked). */
export function editableIds(page: Page, ids: readonly string[]): Set<string> {
  const set = new Set(ids);
  const out = new Set<string>();
  for (const l of page.layers) {
    if (l.locked) continue;
    for (const o of l.objects) if (set.has(o.id) && !o.locked) out.add(o.id);
  }
  return out;
}

export function addObjects(page: Page, layerId: string, objs: DocObject[]): Page {
  return updateLayer(page, layerId, (l) => ({ ...l, objects: [...l.objects, ...objs] }));
}

export function deleteObjects(page: Page, ids: ReadonlySet<string>): Page {
  let changed = false;
  const layers = page.layers.map((l) => {
    if (l.locked) return l;
    const objects = l.objects.filter((o) => !(ids.has(o.id) && !o.locked));
    if (objects.length === l.objects.length) return l;
    changed = true;
    return { ...l, objects };
  });
  return changed ? { ...page, layers } : page;
}

/* ---------------- Transforms ---------------- */

const r6 = (n: number) => Math.round(n * 1e6) / 1e6;

/** Decompose an affine matrix into translate · rotate · scale (skew, if any, is dropped). */
export function decompose(m: Matrix): Transform {
  const [a, b, c, d, e, f] = m;
  const sx = Math.hypot(a, b);
  const rotation = (Math.atan2(b, a) * 180) / Math.PI;
  const det = a * d - b * c;
  const sy = sx === 0 ? 0 : det / sx;
  return { x: r6(e), y: r6(f), rotation: r6(normDeg(rotation)), scaleX: r6(sx), scaleY: r6(sy) };
}

export function normDeg(deg: number): number {
  let r = deg % 360;
  if (r > 180) r -= 360;
  if (r <= -180) r += 360;
  return r;
}

export function moveObject(o: DocObject, dx: number, dy: number): DocObject {
  return { ...o, transform: { ...o.transform, x: r6(o.transform.x + dx), y: r6(o.transform.y + dy) } };
}

/** Rotate about a page-space pivot. */
export function rotateObject(o: DocObject, pivot: Vec2, deltaDeg: number): DocObject {
  const rad = (deltaDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = o.transform.x - pivot[0];
  const dy = o.transform.y - pivot[1];
  return {
    ...o,
    transform: {
      ...o.transform,
      x: r6(pivot[0] + dx * cos - dy * sin),
      y: r6(pivot[1] + dx * sin + dy * cos),
      rotation: r6(normDeg(o.transform.rotation + deltaDeg)),
    },
  };
}

/**
 * Scale about a page-space anchor. Non-uniform scaling is applied in page axes; for rotated objects this would
 * introduce skew, so callers should pass sx === sy in that case (see `needsUniformScale`).
 */
export function scaleObject(o: DocObject, anchor: Vec2, sx: number, sy: number): DocObject {
  const t = o.transform;
  const rotated = Math.abs(normDeg(t.rotation)) > 1e-6;
  const ux = sx;
  const uy = rotated ? sx : sy;
  return {
    ...o,
    transform: {
      ...t,
      x: r6(anchor[0] + (t.x - anchor[0]) * ux),
      y: r6(anchor[1] + (t.y - anchor[1]) * uy),
      scaleX: r6(t.scaleX * ux),
      scaleY: r6(t.scaleY * uy),
    },
  };
}

export function needsUniformScale(objs: readonly DocObject[]): boolean {
  return objs.some((o) => Math.abs(normDeg(o.transform.rotation)) > 1e-6);
}

/* ---------------- Grouping ---------------- */

export function groupObjects(page: Page, ids: readonly string[], resolver: ResourceResolver, groupId: string = newId('grp')): { page: Page; groupId: string | null } {
  const editable = editableIds(page, ids);
  if (editable.size < 2) return { page, groupId: null };
  // All grouped objects move to the layer of the top-most selected object, keeping stacking order.
  const members: { obj: DocObject; layerIdx: number; index: number }[] = [];
  page.layers.forEach((l, li) => l.objects.forEach((o, oi) => editable.has(o.id) && members.push({ obj: o, layerIdx: li, index: oi })));
  const target = members[members.length - 1]!;
  const b = selectionBounds(
    members.map((m) => m.obj),
    resolver,
  );
  const ox = isEmptyBounds(b) ? 0 : r6(b.minX);
  const oy = isEmptyBounds(b) ? 0 : r6(b.minY);
  const group: GroupObject = {
    id: groupId,
    type: 'group',
    transform: { x: ox, y: oy, rotation: 0, scaleX: 1, scaleY: 1 },
    children: members.map((m) => moveObject(m.obj, -ox, -oy)),
  };
  const layers = page.layers.map((l, li) => {
    const objects: DocObject[] = [];
    for (const o of l.objects) {
      if (o.id === target.obj.id) objects.push(group);
      else if (!editable.has(o.id)) objects.push(o);
    }
    return objects.length === l.objects.length && li !== target.layerIdx ? l : { ...l, objects };
  });
  return { page: { ...page, layers }, groupId: group.id };
}

export function ungroupObjects(page: Page, ids: readonly string[]): { page: Page; ids: string[] } {
  const editable = editableIds(page, ids);
  const released: string[] = [];
  const layers = page.layers.map((l) => {
    if (!l.objects.some((o) => editable.has(o.id) && o.type === 'group')) return l;
    const objects: DocObject[] = [];
    for (const o of l.objects) {
      if (o.type === 'group' && editable.has(o.id)) {
        const gm = transformMatrix(o.transform);
        for (const c of o.children) {
          const m = multiply(gm, transformMatrix(c.transform));
          const child = { ...c, transform: decompose(m), penId: c.penId ?? o.penId } as DocObject;
          if (child.penId === undefined) delete child.penId;
          objects.push(child);
          released.push(c.id);
        }
      } else objects.push(o);
    }
    return { ...l, objects };
  });
  return { page: { ...page, layers }, ids: released };
}

/* ---------------- Stacking ---------------- */

export type Arrange = 'forward' | 'backward' | 'front' | 'back';

export function arrangeObjects(page: Page, ids: ReadonlySet<string>, how: Arrange): Page {
  const layers = page.layers.map((l) => {
    if (!l.objects.some((o) => ids.has(o.id))) return l;
    const objs = l.objects.slice();
    const sel = objs.filter((o) => ids.has(o.id));
    const rest = objs.filter((o) => !ids.has(o.id));
    if (how === 'front') return { ...l, objects: [...rest, ...sel] };
    if (how === 'back') return { ...l, objects: [...sel, ...rest] };
    if (how === 'forward') {
      for (let i = objs.length - 2; i >= 0; i--)
        if (ids.has(objs[i]!.id) && !ids.has(objs[i + 1]!.id)) [objs[i], objs[i + 1]] = [objs[i + 1]!, objs[i]!];
    } else {
      for (let i = 1; i < objs.length; i++) if (ids.has(objs[i]!.id) && !ids.has(objs[i - 1]!.id)) [objs[i], objs[i - 1]] = [objs[i - 1]!, objs[i]!];
    }
    return { ...l, objects: objs };
  });
  return { ...page, layers };
}

/* ---------------- Align & distribute ---------------- */

export type AlignMode = 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom';

/** Align to the selection bounds (2+ objects) or to the page margin box (1 object). */
export function alignObjects(page: Page, ids: readonly string[], mode: AlignMode, resolver: ResourceResolver): Page {
  const editable = editableIds(page, ids);
  const objs = selectedObjects(page, ids).filter((o) => editable.has(o.id));
  if (!objs.length) return page;
  const ref: Bounds =
    objs.length === 1
      ? { minX: page.margins.left, minY: page.margins.top, maxX: page.width - page.margins.right, maxY: page.height - page.margins.bottom }
      : selectionBounds(objs, resolver);
  return mapObjects(page, editable, (o) => {
    const b = objectBounds(o, resolver);
    if (isEmptyBounds(b)) return o;
    let dx = 0;
    let dy = 0;
    if (mode === 'left') dx = ref.minX - b.minX;
    if (mode === 'right') dx = ref.maxX - b.maxX;
    if (mode === 'hcenter') dx = (ref.minX + ref.maxX) / 2 - (b.minX + b.maxX) / 2;
    if (mode === 'top') dy = ref.minY - b.minY;
    if (mode === 'bottom') dy = ref.maxY - b.maxY;
    if (mode === 'vcenter') dy = (ref.minY + ref.maxY) / 2 - (b.minY + b.maxY) / 2;
    return dx || dy ? moveObject(o, dx, dy) : o;
  });
}

/** Equal gaps between objects along an axis (needs 3+). */
export function distributeObjects(page: Page, ids: readonly string[], axis: 'h' | 'v', resolver: ResourceResolver): Page {
  const editable = editableIds(page, ids);
  const items = selectedObjects(page, ids)
    .filter((o) => editable.has(o.id))
    .map((o) => ({ o, b: objectBounds(o, resolver) }))
    .filter((x) => !isEmptyBounds(x.b));
  if (items.length < 3) return page;
  const lo = (b: Bounds) => (axis === 'h' ? b.minX : b.minY);
  const hi = (b: Bounds) => (axis === 'h' ? b.maxX : b.maxY);
  items.sort((a, b) => lo(a.b) - lo(b.b));
  const total = hi(items[items.length - 1]!.b) - lo(items[0]!.b);
  const sizes = items.reduce((s, x) => s + hi(x.b) - lo(x.b), 0);
  const gap = (total - sizes) / (items.length - 1);
  const delta = new Map<string, number>();
  let cursor = lo(items[0]!.b);
  for (const it of items) {
    delta.set(it.o.id, cursor - lo(it.b));
    cursor += hi(it.b) - lo(it.b) + gap;
  }
  return mapObjects(page, new Set(delta.keys()), (o) => {
    const d = delta.get(o.id) ?? 0;
    return Math.abs(d) < 1e-9 ? o : axis === 'h' ? moveObject(o, d, 0) : moveObject(o, 0, d);
  });
}

/* ---------------- Pages & layers ---------------- */

export function addPage(doc: InkDocument, after: number, layerName?: string): InkDocument {
  const ref = doc.pages[after] ?? doc.pages[doc.pages.length - 1];
  const page = ref ? { ...createPage(ref.width, ref.height, ref.margins, layerName), background: ref.background } : createPage(undefined, undefined, undefined, layerName);
  const pages = doc.pages.slice();
  pages.splice(after + 1, 0, page);
  return { ...doc, pages };
}

export function duplicatePage(doc: InkDocument, index: number): InkDocument {
  const p = doc.pages[index];
  if (!p) return doc;
  const pages = doc.pages.slice();
  pages.splice(index + 1, 0, clonePage(p));
  return { ...doc, pages };
}

export function deletePage(doc: InkDocument, index: number): InkDocument {
  if (doc.pages.length <= 1) return doc;
  return { ...doc, pages: doc.pages.filter((_, i) => i !== index) };
}

export function movePage(doc: InkDocument, index: number, to: number): InkDocument {
  if (to < 0 || to >= doc.pages.length || to === index) return doc;
  const pages = doc.pages.slice();
  const [p] = pages.splice(index, 1);
  pages.splice(to, 0, p!);
  return { ...doc, pages };
}

export function addLayer(page: Page, name: string): { page: Page; layerId: string } {
  const l = createLayer(name);
  return { page: { ...page, layers: [...page.layers, l] }, layerId: l.id };
}

export function deleteLayer(page: Page, layerId: string): Page {
  if (page.layers.length <= 1) return page;
  return { ...page, layers: page.layers.filter((l) => l.id !== layerId) };
}

export function moveLayer(page: Page, layerId: string, dir: 1 | -1): Page {
  const i = page.layers.findIndex((l) => l.id === layerId);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= page.layers.length) return page;
  const layers = page.layers.slice();
  [layers[i], layers[j]] = [layers[j]!, layers[i]!];
  return { ...page, layers };
}

/** Move objects to another layer (appended on top). */
export function moveToLayer(page: Page, ids: ReadonlySet<string>, layerId: string): Page {
  const moving: DocObject[] = [];
  const stripped = page.layers.map((l) => {
    if (l.id === layerId || l.locked) return l;
    const keep = l.objects.filter((o) => {
      if (ids.has(o.id) && !o.locked) {
        moving.push(o);
        return false;
      }
      return true;
    });
    return keep.length === l.objects.length ? l : { ...l, objects: keep };
  });
  if (!moving.length) return page;
  return addObjects({ ...page, layers: stripped }, layerId, moving);
}

/* ---------------- Clipboard ---------------- */

export function duplicateObjects(objs: readonly DocObject[], offset: number): DocObject[] {
  return objs.map((o) => moveObject(cloneWithNewIds(o), offset, offset));
}

/* ---------------- Hit testing ---------------- */

/** Squared distance from p to segment ab. */
function segDist2(p: Vec2, a: Vec2, b: Vec2): number {
  const vx = b[0] - a[0];
  const vy = b[1] - a[1];
  const wx = p[0] - a[0];
  const wy = p[1] - a[1];
  const l2 = vx * vx + vy * vy;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, (wx * vx + wy * vy) / l2));
  const dx = wx - t * vx;
  const dy = wy - t * vy;
  return dx * dx + dy * dy;
}

export function polylineHit(polys: readonly (readonly Vec2[])[], p: Vec2, tol: number): boolean {
  const t2 = tol * tol;
  for (const pts of polys) {
    if (pts.length === 1 && segDist2(p, pts[0]!, pts[0]!) <= t2) return true;
    for (let i = 1; i < pts.length; i++) if (segDist2(p, pts[i - 1]!, pts[i]!) <= t2) return true;
  }
  return false;
}

/** Point in page coordinates → object-local coordinates. */
export function toLocal(o: DocObject, p: Vec2): Vec2 {
  return apply(invert(transformMatrix(o.transform)), p);
}

export function boundsFromPoints(a: Vec2, b: Vec2): Bounds {
  return boundsOf([[a, b]]);
}

export function boundsIntersect(a: Bounds, b: Bounds): boolean {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
}

export function touch(doc: InkDocument): InkDocument {
  return { ...doc, updatedAt: now() };
}
