// SPDX-License-Identifier: AGPL-3.0-only
import { round3 } from '../geometry/index.js';
import type { Pen } from '../document/types.js';
import type { PlotPath } from './collect.js';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/**
 * Export plot paths as a plotter-friendly SVG: one Inkscape layer per pen, single-line paths
 * (fill="none"), true millimetre size. Stroke order inside each layer is preserved.
 */
export function exportPlotSvg(paths: readonly PlotPath[], pens: readonly Pen[], page: { width: number; height: number }, title = 'InkPlot'): string {
  const f = (n: number) => String(round3(n));
  const byPen = new Map<string, PlotPath[]>();
  for (const p of paths) {
    const list = byPen.get(p.penId) ?? [];
    list.push(p);
    byPen.set(p.penId, list);
  }
  const layers: string[] = [];
  let li = 0;
  for (const [penId, list] of byPen) {
    const pen = pens.find((p) => p.id === penId) ?? { id: penId, name: penId, color: '#000000', width: 0.4 };
    li++;
    const d = list
      .map((p) => {
        if (p.points.length === 1) return `M${f(p.points[0]![0])} ${f(p.points[0]![1])}h0`;
        return 'M' + p.points.map((q) => `${f(q[0])} ${f(q[1])}`).join('L');
      })
      .join('');
    layers.push(
      `<g inkscape:groupmode="layer" inkscape:label="${li} ${esc(pen.name)}" id="layer${li}">` +
        `<path d="${d}" fill="none" stroke="${esc(pen.color)}" stroke-width="${f(pen.width)}" stroke-linecap="round" stroke-linejoin="round"/></g>`,
    );
  }
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" ` +
    `width="${f(page.width)}mm" height="${f(page.height)}mm" viewBox="0 0 ${f(page.width)} ${f(page.height)}">\n` +
    `<title>${esc(title)}</title>\n${layers.join('\n')}\n</svg>\n`
  );
}
