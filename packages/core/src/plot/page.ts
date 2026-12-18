// SPDX-License-Identifier: AGPL-3.0-only
import { zipSync } from 'fflate';
import type { InkDocument, Pen } from '../document/types.js';
import { collectPlotPaths, type PlotPath } from './collect.js';
import type { GeometryWarning, ResourceResolver } from './geometry.js';
import { optimizePaths } from './optimize.js';

export interface PagePlot {
  index: number;
  paths: PlotPath[];
  /** The pens the paths use, or the document's pens when the page draws nothing. */
  pens: Pen[];
  warnings: GeometryWarning[];
  /** Travel the optimiser saved, mm. */
  travelSaved: number;
}

/**
 * The plot geometry of one page: `collectPlotPaths` then, unless turned off, `optimizePaths`.
 * Plot Studio, every export and every batch export use this, so they all draw the same lines.
 */
export function plotPage(doc: InkDocument, index: number, resources: ResourceResolver, opts: { optimize?: boolean; map?:ReadonlyMap<string,Pen|null>; boundary?:boolean } = {}): PagePlot {
  const collected = collectPlotPaths(doc, index, resources);
  if (opts.map) {
    const used=new Map<string,Pen>();
    collected.paths=collected.paths.flatMap(path=>{
      const pen=opts.map!.get(path.penId);
      if(pen===null)return [];
      if(!pen)throw new RangeError('missing pen mapping');
      used.set(pen.id,pen);
      return [{...path,penId:pen.id}];
    });
    collected.pens=[...used.values()];
  }
  if(opts.boundary && collected.paths.length){
    let l=Infinity,r=-Infinity,t=Infinity,b=-Infinity;
    for(const path of collected.paths)for(const [x,y] of path.points){
      l=Math.min(l,x);r=Math.max(r,x);t=Math.min(t,y);b=Math.max(b,y);
    }
    collected.paths=[{...collected.paths[0]!,preserveDirection:true,points:[[l,t],[r,t],[r,b],[l,b],[l,t]]}];
    collected.pens=collected.pens.slice(0,1);
  }
  const optimized = opts.optimize === false ? null : optimizePaths(collected.paths);
  return {
    index,
    paths: optimized ? optimized.paths : collected.paths,
    pens: opts.map || collected.pens.length ? collected.pens : doc.pens,
    warnings: collected.warnings,
    travelSaved: optimized ? optimized.travelBefore - optimized.travelAfter : 0,
  };
}

/**
 * File names for one file per page that sort in page order: `letter-01.svg` … `letter-12.svg`.
 * `base` must already be a safe file name.
 */
export function pageFileName(base: string, index: number, total: number, ext: string): string {
  const width = String(total).length;
  return `${base}-${String(index + 1).padStart(width, '0')}.${ext}`;
}

/** A ZIP archive of text or binary files (deflated, with a fixed date so the bytes are reproducible). */
export function zipFiles(files: readonly { name: string; data: string | Uint8Array }[], date = new Date(2000, 0, 1)): Uint8Array<ArrayBuffer> {
  const entries: Record<string, Uint8Array> = {};
  const encoder = new TextEncoder();
  for (const f of files) {
    // A flat archive: no folders, so no way out of the folder it is unpacked into.
    const unsafe = !f.name || f.name === '.' || f.name === '..' || /[/\\:]/.test(f.name) || [...f.name].some((c) => c.charCodeAt(0) < 0x20);
    if (unsafe) throw new RangeError(`Unsafe file name in archive: ${f.name}`);
    if (f.name in entries) throw new RangeError(`Duplicate file name in archive: ${f.name}`);
    entries[f.name] = typeof f.data === 'string' ? encoder.encode(f.data) : f.data;
  }
  return new Uint8Array(zipSync(entries, { level: 6, mtime: date }));
}
