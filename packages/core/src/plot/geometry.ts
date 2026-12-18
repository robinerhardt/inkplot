// SPDX-License-Identifier: AGPL-3.0-only
import { apply, ellipsePoints, multiply, type Matrix, type Vec2 } from '../geometry/index.js';
import { flattenArc, flattenPathData } from '../geometry/svgpath.js';
import { transformMatrix } from '../document/factory.js';
import type { DocObject, FillStyle, TextObject } from '../document/types.js';
import { BUILTIN_FONTS, DEFAULT_FONT_ID, FALLBACK_FONT_IDS, JAPANESE_FALLBACK_ID } from '../fonts/index.js';
import type { HandwritingStyle } from '../handwriting/types.js';
import { handwritingProvider, layoutText, singleLineProvider, type GlyphProvider, type LayoutOptions, type TextLayout } from '../text/layout.js';
import { hatchPolygons } from './hatch.js';

export interface ResourceResolver {
  /** Unsaved style comparisons must not reuse or retain committed layouts. */
  transient?: boolean;
  getStyle(profileId: string, styleId: string): HandwritingStyle | undefined;
  /**
   * More fallback glyphs, tried after the bundled Latin font and before the bundled Japanese
   * one, such as the user's KanjiVG import. Their glyphs are reported as fallback like any other.
   */
  fallbacks?: readonly GlyphProvider[];
}

export const NO_RESOURCES: ResourceResolver = { getStyle: () => undefined };

export interface GeometryPath {
  points: Vec2[];
  closed: boolean;
  /** Keep the drawn direction and relative order (handwriting, ink). */
  preserveDirection: boolean;
  /** Source object id (leaf object, also inside groups). */
  sourceId: string;
  role: 'outline' | 'fill' | 'ink' | 'text';
}

export interface GeometryWarning {
  objectId: string;
  code: 'image-not-plotted' | 'missing-glyphs' | 'missing-style' | 'text-overflow' | 'text-beyond-box' | 'fallback-font' | 'composed-glyphs' | 'invalid-path';
  /** For the glyph codes: the characters concerned, separated by spaces. */
  detail?: string;
}

export interface ObjectGeometry {
  paths: GeometryPath[];
  warnings: GeometryWarning[];
}

/** Caches text layouts by object content so the editor and plotter don't re-layout on every frame. */
const layoutCache = new Map<string, TextLayout>();
const LAYOUT_CACHE_MAX = 300;

function providerFor(obj: TextObject, resources: ResourceResolver): { provider: GlyphProvider; style?: HandwritingStyle } | null {
  if (obj.font.kind === 'single-line') {
    const font = BUILTIN_FONTS[obj.font.fontId] ?? BUILTIN_FONTS[DEFAULT_FONT_ID]!;
    return { provider: singleLineProvider(font) };
  }
  const style = resources.getStyle(obj.font.profileId, obj.font.styleId);
  if (!style) return null;
  return { provider: handwritingProvider(style), style };
}

const fallbackProviders = new Map(FALLBACK_FONT_IDS.map((id) => [id, singleLineProvider(BUILTIN_FONTS[id]!)]));
/**
 * Fallback fonts for a text: the bundled fallback fonts except the one it is set in, with
 * `extra` (e.g. KanjiVG) before the bundled Japanese font.
 */
export function fallbacksFor(fontId: string | null, extra: readonly GlyphProvider[] = []): GlyphProvider[] {
  const out: GlyphProvider[] = [];
  for (const id of FALLBACK_FONT_IDS) {
    // Imported kanji (KanjiVG) come before the bundled Japanese font, so that all kanji look alike.
    if (id === JAPANESE_FALLBACK_ID) out.push(...extra);
    if (id !== fontId) out.push(fallbackProviders.get(id)!);
  }
  return out;
}

/** Layout options of a text object: the one mapping the editor, the letter studio and plotting share. */
export function layoutOptionsFor(obj: TextObject, provider: GlyphProvider, resources: ResourceResolver = NO_RESOURCES): LayoutOptions {
  const vertical = obj.writingMode === 'vertical';
  return {
    xHeight: obj.xHeight,
    width: obj.width,
    align: obj.align,
    lineHeight: obj.lineHeight,
    paragraphSpacing: obj.paragraphSpacing ?? 0,
    indent: obj.indent ?? 0,
    continued: obj.continued ?? false,
    ruling: obj.ruling,
    preset: obj.variation.preset,
    intensity: obj.variation.intensity,
    seed: obj.variation.seed,
    fallback: fallbacksFor(provider.kind === 'handwriting' ? null : provider.id, resources.fallbacks),
    connect: obj.variation.connect ?? false,
    vertical,
    height: vertical ? (obj.height ?? 0) : 0,
    boxHeight: vertical ? 0 : (obj.height ?? 0),
    ruby: obj.ruby ?? true,
  };
}

/** The glyph provider of a text object's font, or null if the font is not available. */
export function textProviderFor(obj: TextObject, resources: ResourceResolver): GlyphProvider | null {
  return providerFor(obj, resources)?.provider ?? null;
}

export function textLayoutFor(obj: TextObject, resources: ResourceResolver): TextLayout | null {
  const p = providerFor(obj, resources);
  if (!p) return null;
  const styleKey = p.style ? `${p.style.id}:${p.style.samples.length}:${p.style.samples.at(-1)?.id ?? ''}:${JSON.stringify(p.style.metrics)}` : p.provider.id;
  const key = JSON.stringify([
    obj.text,
    styleKey,
    obj.xHeight,
    obj.width,
    obj.align,
    obj.lineHeight,
    obj.variation,
    obj.writingMode ?? 'horizontal',
    obj.height ?? 0,
    obj.ruby ?? true,
    obj.paragraphSpacing ?? 0,
    obj.indent ?? 0,
    obj.continued ?? false,
    obj.ruling ?? null,
    resources.fallbacks?.map((f) => f.id) ?? [],
  ]);
  if (resources.transient) return layoutText(obj.text, p.provider, layoutOptionsFor(obj, p.provider, resources));
  const hit = layoutCache.get(key);
  if (hit) return hit;
  const layout = layoutText(obj.text, p.provider, layoutOptionsFor(obj, p.provider, resources));
  if (layoutCache.size >= LAYOUT_CACHE_MAX) layoutCache.delete(layoutCache.keys().next().value!);
  layoutCache.set(key, layout);
  return layout;
}

function fillPaths(fill: FillStyle | undefined, polygons: Vec2[][], sourceId: string): GeometryPath[] {
  if (!fill || fill.mode !== 'hatch') return [];
  const lines = hatchPolygons(polygons, fill.spacing, fill.angle);
  if (fill.crossHatch) lines.push(...hatchPolygons(polygons, fill.spacing, fill.angle + 90));
  return lines.map((points) => ({ points, closed: false, preserveDirection: false, sourceId, role: 'fill' as const }));
}

function rectPolygon(w: number, h: number, r: number, tol: number): Vec2[] {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  if (rr <= 0) return [[0, 0], [w, 0], [w, h], [0, h], [0, 0]];
  const pts: Vec2[] = [[rr, 0], [w - rr, 0]];
  const corner = (p0: Vec2, p1: Vec2) => flattenArc(p0, rr, rr, 0, false, true, p1, tol, pts);
  corner([w - rr, 0], [w, rr]);
  pts.push([w, h - rr]);
  corner([w, h - rr], [w - rr, h]);
  pts.push([rr, h]);
  corner([rr, h], [0, h - rr]);
  pts.push([0, rr]);
  corner([0, rr], [rr, 0]);
  return pts;
}

/**
 * Geometry of an object in its *local* coordinate system (before its own transform).
 * Group children are returned with their transforms applied (i.e. in the group's local space).
 */
export function localGeometry(obj: DocObject, resources: ResourceResolver, tolerance = 0.05): ObjectGeometry {
  const warnings: GeometryWarning[] = [];
  const paths: GeometryPath[] = [];
  const id = obj.id;
  switch (obj.type) {
    case 'path': {
      try {
        const subs = flattenPathData(obj.d, tolerance);
        for (const s of subs) if (s.points.length > 0) paths.push({ points: s.points, closed: s.closed, preserveDirection: false, sourceId: id, role: 'outline' });
        paths.push(...fillPaths(obj.fill, subs.filter((s) => s.closed).map((s) => s.points), id));
      } catch (e) {
        warnings.push({ objectId: id, code: 'invalid-path', detail: (e as Error).message });
      }
      break;
    }
    case 'rect': {
      const poly = rectPolygon(obj.width, obj.height, obj.radius ?? 0, tolerance);
      paths.push({ points: poly, closed: true, preserveDirection: false, sourceId: id, role: 'outline' });
      paths.push(...fillPaths(obj.fill, [poly], id));
      break;
    }
    case 'ellipse': {
      const poly = ellipsePoints(obj.rx, obj.ry, obj.rx, obj.ry, tolerance);
      paths.push({ points: poly, closed: true, preserveDirection: false, sourceId: id, role: 'outline' });
      paths.push(...fillPaths(obj.fill, [poly], id));
      break;
    }
    case 'line':
      paths.push({ points: [[0, 0], [obj.x2, obj.y2]], closed: false, preserveDirection: false, sourceId: id, role: 'outline' });
      break;
    case 'ink':
      for (const s of obj.strokes) {
        if (s.points.length === 0) continue;
        paths.push({ points: s.points.map((p) => [p[0], p[1]] as Vec2), closed: false, preserveDirection: true, sourceId: id, role: 'ink' });
      }
      break;
    case 'text': {
      const layout = textLayoutFor(obj, resources);
      if (!layout) {
        warnings.push({ objectId: id, code: 'missing-style' });
        break;
      }
      for (const s of layout.strokes) paths.push({ points: s, closed: false, preserveDirection: true, sourceId: id, role: 'text' });
      if (layout.missing.length) warnings.push({ objectId: id, code: 'missing-glyphs', detail: layout.missing.join(' ') });
      if (layout.fallbackUsed.length) warnings.push({ objectId: id, code: 'fallback-font', detail: layout.fallbackUsed.join(' ') });
      if (layout.composed.length) warnings.push({ objectId: id, code: 'composed-glyphs', detail: layout.composed.join(' ') });
      if (layout.overflow) warnings.push({ objectId: id, code: 'text-overflow' });
      if (layout.rest !== undefined) warnings.push({ objectId: id, code: 'text-beyond-box', detail: String(layout.rest) });
      break;
    }
    case 'image':
      warnings.push({ objectId: id, code: 'image-not-plotted' });
      break;
    case 'group':
      for (const child of obj.children) {
        if (child.hidden) continue;
        const g = localGeometry(child, resources, tolerance);
        const m = transformMatrix(child.transform);
        for (const p of g.paths) paths.push({ ...p, points: p.points.map((q) => apply(m, q)) });
        warnings.push(...g.warnings);
      }
      break;
  }
  return { paths, warnings };
}

/** Geometry in page coordinates (object transform applied, optionally inside a parent matrix). */
export function pageGeometry(obj: DocObject, resources: ResourceResolver, tolerance = 0.05, parent?: Matrix): ObjectGeometry {
  const m = parent ? multiply(parent, transformMatrix(obj.transform)) : transformMatrix(obj.transform);
  const g = localGeometry(obj, resources, tolerance);
  return { warnings: g.warnings, paths: g.paths.map((p) => ({ ...p, points: p.points.map((q) => apply(m, q)) })) };
}
