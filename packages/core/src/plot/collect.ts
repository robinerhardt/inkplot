import { simplify, type Vec2 } from '../geometry/index.js';
import { resolvePen } from '../document/factory.js';
import type { InkDocument, Pen } from '../document/types.js';
import { pageGeometry, type GeometryWarning, type ResourceResolver } from './geometry.js';

/** A plottable polyline in page millimetres. The single source of truth for preview, SVG export and G-code. */
export interface PlotPath {
  points: Vec2[];
  penId: string;
  sourceId: string;
  /** Never reverse; keep order relative to other paths of the same orderGroup. */
  preserveDirection: boolean;
  /** Paths sharing a group are kept together and in their original order by the optimiser. */
  orderGroup: string;
  role: 'outline' | 'fill' | 'ink' | 'text';
}

export interface CollectOptions {
  /** Curve flattening tolerance in mm. */
  tolerance?: number;
  /** Simplification tolerance (mm) applied after flattening; 0 disables. */
  simplifyTolerance?: number;
  /** Include objects on hidden layers (default false). */
  includeHidden?: boolean;
}

export interface CollectResult {
  paths: PlotPath[];
  pens: Pen[];
  warnings: GeometryWarning[];
}

/** Collect plot geometry for one page in z-order (bottom layer first, objects in stacking order). */
export function collectPlotPaths(doc: InkDocument, pageIndex: number, resources: ResourceResolver, opts: CollectOptions = {}): CollectResult {
  const page = doc.pages[pageIndex];
  if (!page) throw new RangeError(`Page ${pageIndex} does not exist`);
  const tol = opts.tolerance ?? 0.05;
  const simp = opts.simplifyTolerance ?? 0.02;
  const paths: PlotPath[] = [];
  const warnings: GeometryWarning[] = [];
  const usedPens = new Map<string, Pen>();
  for (const layer of page.layers) {
    if (!layer.visible && !opts.includeHidden) continue;
    for (const obj of layer.objects) {
      if (obj.hidden && !opts.includeHidden) continue;
      if (obj.plot === false) continue;
      const pen = resolvePen(doc, layer, obj);
      const g = pageGeometry(obj, resources, tol);
      warnings.push(...g.warnings);
      for (const gp of g.paths) {
        const pts = simp > 0 && gp.points.length > 2 ? simplify(gp.points, simp) : gp.points;
        if (pts.length === 0) continue;
        usedPens.set(pen.id, pen);
        paths.push({
          points: pts,
          penId: pen.id,
          sourceId: gp.sourceId,
          preserveDirection: gp.preserveDirection,
          orderGroup: gp.preserveDirection ? obj.id : `${obj.id}:${paths.length}`,
          role: gp.role,
        });
      }
    }
  }
  return { paths, pens: [...usedPens.values()], warnings };
}
