// SPDX-License-Identifier: AGPL-3.0-only
import {
  apply,
  boundsOf,
  compose,
  IDENTITY,
  isEmptyBounds,
  MM_PER_INCH,
  multiply,
  rotateDeg,
  round3,
  scale,
  skewXDeg,
  skewYDeg,
  translate,
  type Matrix,
  type Vec2,
} from '../geometry/index.js';
import { flattenArc, parsePathData, type PathSeg } from '../geometry/svgpath.js';
import { defaultNames, identityTransform, type DefaultNames } from '../document/factory.js';
import type { DocObject, GroupObject, PathObject, Pen } from '../document/types.js';
import { newId } from '../random.js';
import { parseXml, type XmlElement } from './xml.js';

export type FillStrategy = 'outline' | 'hatch' | 'ignore';

export interface SvgImportOptions {
  /** How to plot shapes that are filled but not stroked. */
  fillStrategy?: FillStrategy;
  hatchSpacing?: number;
  hatchAngle?: number;
  /** Existing pens; colours are matched or new pens are created. */
  pens?: Pen[];
  /** Names for new pens (default "Pen #rrggbb"). */
  names?: Partial<DefaultNames>;
  /** Assumed DPI for unitless/px values without a viewBox-derived size (CSS: 96). */
  pxPerInch?: number;
  name?: string;
}

export interface SvgImportReport {
  elements: number;
  imported: number;
  skipped: Record<string, number>;
  removedUnsafe: string[];
  widthMm: number;
  heightMm: number;
}

export interface SvgImportResult {
  group: GroupObject;
  pens: Pen[];
  report: SvgImportReport;
}

const UNIT_MM: Record<string, number> = { mm: 1, cm: 10, in: MM_PER_INCH, pt: MM_PER_INCH / 72, pc: MM_PER_INCH / 6, q: 0.25 };

function lengthMm(v: string | undefined, pxPerInch: number): number | null {
  if (!v) return null;
  const m = /^([+-]?(?:\d+|\d*\.\d+)(?:e[+-]?\d+)?)\s*([a-z%]*)$/i.exec(v.trim());
  if (!m) return null;
  const num = parseFloat(m[1]!);
  const unit = m[2]!.toLowerCase();
  if (unit === '%') return null;
  if (unit === '' || unit === 'px') return (num * MM_PER_INCH) / pxPerInch;
  const k = UNIT_MM[unit];
  return k === undefined ? null : num * k;
}

function parseTransform(s: string | undefined): Matrix {
  if (!s) return IDENTITY;
  let m: Matrix = IDENTITY;
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g;
  for (const t of s.matchAll(re)) {
    const a = t[2]!.split(/[\s,]+/).filter(Boolean).map(Number);
    if (a.some((x) => !Number.isFinite(x))) continue;
    let tm: Matrix = IDENTITY;
    switch (t[1]) {
      case 'matrix':
        if (a.length === 6) tm = a as unknown as Matrix;
        break;
      case 'translate':
        tm = translate(a[0] ?? 0, a[1] ?? 0);
        break;
      case 'scale':
        tm = scale(a[0] ?? 1, a[1] ?? a[0] ?? 1);
        break;
      case 'rotate':
        tm = rotateDeg(a[0] ?? 0, a[1] ?? 0, a[2] ?? 0);
        break;
      case 'skewX':
        tm = skewXDeg(a[0] ?? 0);
        break;
      case 'skewY':
        tm = skewYDeg(a[0] ?? 0);
        break;
    }
    m = multiply(m, tm);
  }
  return m;
}

interface Style {
  stroke: string | null;
  fill: string | null;
  display: boolean;
}

const NAMED: Record<string, string> = {
  black: '#000000', white: '#ffffff', red: '#ff0000', green: '#008000', blue: '#0000ff', yellow: '#ffff00',
  gray: '#808080', grey: '#808080', orange: '#ffa500', purple: '#800080', navy: '#000080', brown: '#a52a2a',
};

function normColor(v: string | undefined): string | null | undefined {
  if (v === undefined) return undefined;
  const s = v.trim().toLowerCase();
  if (s === 'none' || s === 'transparent') return null;
  if (s === 'currentcolor' || s === 'inherit') return undefined;
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  if (/^#[0-9a-f]{3}$/.test(s)) return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  const rgb = /^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/.exec(s);
  if (rgb) return '#' + rgb.slice(1, 4).map((x) => Math.min(255, parseInt(x, 10)).toString(16).padStart(2, '0')).join('');
  if (s.startsWith('url(')) return '#000000'; // gradients/patterns → treat as solid
  return NAMED[s] ?? '#000000';
}

function styleOf(el: XmlElement, parent: Style): Style {
  const decl: Record<string, string> = {};
  for (const k of ['stroke', 'fill', 'display', 'visibility']) if (el.attrs[k] !== undefined) decl[k] = el.attrs[k]!;
  if (el.attrs.style) {
    for (const part of el.attrs.style.split(';')) {
      const [k, ...rest] = part.split(':');
      if (k && rest.length) decl[k.trim().toLowerCase()] = rest.join(':').trim();
    }
  }
  const stroke = normColor(decl.stroke);
  const fill = normColor(decl.fill);
  return {
    stroke: stroke === undefined ? parent.stroke : stroke,
    fill: fill === undefined ? parent.fill : fill,
    display: parent.display && decl.display !== 'none' && decl.visibility !== 'hidden',
  };
}

const num = (v: string | undefined, d = 0) => {
  const x = v === undefined ? d : parseFloat(v);
  return Number.isFinite(x) ? x : d;
};

function shapeToPathData(el: XmlElement): string | null {
  const a = el.attrs;
  switch (el.name) {
    case 'path':
      return a.d ?? null;
    case 'rect': {
      const x = num(a.x), y = num(a.y), w = num(a.width), h = num(a.height);
      if (w <= 0 || h <= 0) return null;
      let rx = a.rx !== undefined ? num(a.rx) : a.ry !== undefined ? num(a.ry) : 0;
      let ry = a.ry !== undefined ? num(a.ry) : rx;
      rx = Math.min(rx, w / 2);
      ry = Math.min(ry, h / 2);
      if (rx <= 0 || ry <= 0) return `M${x} ${y}H${x + w}V${y + h}H${x}Z`;
      return `M${x + rx} ${y}H${x + w - rx}A${rx} ${ry} 0 0 1 ${x + w} ${y + ry}V${y + h - ry}A${rx} ${ry} 0 0 1 ${x + w - rx} ${y + h}H${x + rx}A${rx} ${ry} 0 0 1 ${x} ${y + h - ry}V${y + ry}A${rx} ${ry} 0 0 1 ${x + rx} ${y}Z`;
    }
    case 'circle':
    case 'ellipse': {
      const cx = num(a.cx), cy = num(a.cy);
      const rx = el.name === 'circle' ? num(a.r) : num(a.rx);
      const ry = el.name === 'circle' ? num(a.r) : num(a.ry);
      if (rx <= 0 || ry <= 0) return null;
      return `M${cx + rx} ${cy}A${rx} ${ry} 0 1 1 ${cx - rx} ${cy}A${rx} ${ry} 0 1 1 ${cx + rx} ${cy}Z`;
    }
    case 'line':
      return `M${num(a.x1)} ${num(a.y1)}L${num(a.x2)} ${num(a.y2)}`;
    case 'polyline':
    case 'polygon': {
      const nums = (a.points ?? '').split(/[\s,]+/).filter(Boolean).map(Number);
      if (nums.length < 4 || nums.some((x) => !Number.isFinite(x))) return null;
      let d = `M${nums[0]} ${nums[1]}`;
      for (let k = 2; k + 1 < nums.length; k += 2) d += `L${nums[k]} ${nums[k + 1]}`;
      return el.name === 'polygon' ? d + 'Z' : d;
    }
  }
  return null;
}

/** Transform path segments by a matrix, flattening arcs (arcs do not survive non-uniform transforms). */
function transformSegments(segs: PathSeg[], m: Matrix, tol: number): PathSeg[] {
  const out: PathSeg[] = [];
  let pos: Vec2 = [0, 0];
  let start: Vec2 = [0, 0];
  for (const s of segs) {
    switch (s.c) {
      case 'M':
        out.push({ c: 'M', p: apply(m, s.p) });
        pos = start = s.p;
        break;
      case 'L':
        out.push({ c: 'L', p: apply(m, s.p) });
        pos = s.p;
        break;
      case 'C':
        out.push({ c: 'C', c1: apply(m, s.c1), c2: apply(m, s.c2), p: apply(m, s.p) });
        pos = s.p;
        break;
      case 'Q':
        out.push({ c: 'Q', c1: apply(m, s.c1), p: apply(m, s.p) });
        pos = s.p;
        break;
      case 'A': {
        for (const p of flattenArc(pos, s.rx, s.ry, s.rot, s.large, s.sweep, s.p, tol)) out.push({ c: 'L', p: apply(m, p) });
        pos = s.p;
        break;
      }
      case 'Z':
        out.push({ c: 'Z' });
        pos = start;
        break;
    }
  }
  return out;
}

const f = (n: number) => {
  const r = round3(n);
  return Object.is(r, -0) ? '0' : String(r);
};

function segmentsToD(segs: PathSeg[], ox: number, oy: number): string {
  return segs
    .map((s) => {
      const P = (p: Vec2) => `${f(p[0] - ox)} ${f(p[1] - oy)}`;
      switch (s.c) {
        case 'M': return `M${P(s.p)}`;
        case 'L': return `L${P(s.p)}`;
        case 'C': return `C${P(s.c1)} ${P(s.c2)} ${P(s.p)}`;
        case 'Q': return `Q${P(s.c1)} ${P(s.p)}`;
        case 'Z': return 'Z';
        default: return '';
      }
    })
    .join('');
}

function segPoints(segs: PathSeg[]): Vec2[] {
  const pts: Vec2[] = [];
  for (const s of segs) {
    if (s.c === 'Z') continue;
    pts.push(s.p);
    if (s.c === 'C') pts.push(s.c1, s.c2);
    if (s.c === 'Q') pts.push(s.c1);
  }
  return pts;
}

const UNSAFE = new Set(['script', 'foreignObject', 'iframe', 'object', 'embed', 'audio', 'video', 'animate', 'animateTransform', 'animateMotion', 'set']);
const SKIP = new Set(['defs', 'symbol', 'clipPath', 'mask', 'pattern', 'linearGradient', 'radialGradient', 'filter', 'marker', 'metadata', 'title', 'desc', 'style', 'sodipodi:namedview']);

/**
 * Import an SVG file as editable path objects in millimetres.
 * Scripts, event handlers, external references and embedded HTML are dropped and reported.
 */
export function importSvg(source: string, opts: SvgImportOptions = {}): SvgImportResult {
  const ppi = opts.pxPerInch ?? 96;
  const root = parseXml(source);
  if (root.name !== 'svg' && !root.name.endsWith(':svg')) throw new Error('Not an SVG document (root element is not <svg>)');
  const report: SvgImportReport = { elements: 0, imported: 0, skipped: {}, removedUnsafe: [], widthMm: 0, heightMm: 0 };
  const skip = (k: string) => (report.skipped[k] = (report.skipped[k] ?? 0) + 1);

  // Root scale: viewBox user units → mm.
  const vb = (root.attrs.viewBox ?? '').split(/[\s,]+/).filter(Boolean).map(Number);
  const hasVb = vb.length === 4 && vb.every(Number.isFinite) && vb[2]! > 0 && vb[3]! > 0;
  let wMm = lengthMm(root.attrs.width, ppi);
  let hMm = lengthMm(root.attrs.height, ppi);
  let rootM: Matrix;
  if (hasVb) {
    const [vx, vy, vw, vh] = vb as [number, number, number, number];
    if (wMm === null && hMm === null) {
      wMm = (vw * MM_PER_INCH) / ppi;
      hMm = (vh * MM_PER_INCH) / ppi;
    } else if (wMm === null) wMm = (hMm! * vw) / vh;
    else if (hMm === null) hMm = (wMm * vh) / vw;
    // preserveAspectRatio default xMidYMid meet
    const s = Math.min(wMm! / vw, hMm! / vh);
    const tx = (wMm! - vw * s) / 2;
    const ty = (hMm! - vh * s) / 2;
    rootM = compose(translate(tx, ty), scale(s), translate(-vx, -vy));
  } else {
    const k = MM_PER_INCH / ppi;
    rootM = scale(k);
    wMm ??= 0;
    hMm ??= 0;
  }
  report.widthMm = wMm ?? 0;
  report.heightMm = hMm ?? 0;

  const pens = [...(opts.pens ?? [])];
  const penFor = (color: string): Pen => {
    const hit = pens.find((p) => p.color.toLowerCase() === color);
    if (hit) return hit;
    const pen: Pen = { id: newId('pen'), name: defaultNames(opts.names).colourPen(color), color, width: 0.4 };
    pens.push(pen);
    return pen;
  };
  const byId = new Map<string, XmlElement>();
  const indexIds = (el: XmlElement) => {
    if (el.attrs.id) byId.set(el.attrs.id, el);
    el.children.forEach(indexIds);
  };
  indexIds(root);

  const objects: DocObject[] = [];
  const fillStrategy = opts.fillStrategy ?? 'outline';
  const visit = (el: XmlElement, m: Matrix, parentStyle: Style, depth: number) => {
    if (depth > 64) return;
    const local = el.name.replace(/^svg:/, '');
    // Budget guards against exponential <use> expansion.
    if (++report.elements > 200_000) throw new Error('SVG expands to too many elements');
    for (const k of Object.keys(el.attrs)) if (/^on/i.test(k)) report.removedUnsafe.push(`${local}@${k}`);
    if (UNSAFE.has(local)) {
      report.removedUnsafe.push(local);
      return;
    }
    if (SKIP.has(local) || local.includes(':')) return;
    const style = styleOf(el, parentStyle);
    if (!style.display) return skip('hidden');
    const em = multiply(m, parseTransform(el.attrs.transform));
    if (local === 'g' || local === 'svg' || local === 'a') {
      const inner = local === 'svg' && depth > 0 ? multiply(em, translate(num(el.attrs.x), num(el.attrs.y))) : em;
      for (const c of el.children) visit(c, inner, style, depth + 1);
      return;
    }
    if (local === 'use') {
      const href = el.attrs.href ?? el.attrs['xlink:href'] ?? '';
      if (!href.startsWith('#')) {
        report.removedUnsafe.push('use(external)');
        return;
      }
      const target = byId.get(href.slice(1));
      if (!target || target === el) return skip('use');
      visit(target, multiply(em, translate(num(el.attrs.x), num(el.attrs.y))), style, depth + 1);
      return;
    }
    if (local === 'text' || local === 'tspan') return skip('text');
    if (local === 'image') return skip('image');
    const d = shapeToPathData(el);
    if (d === null) return skip(local);
    let segs: PathSeg[];
    try {
      segs = transformSegments(parsePathData(d), em, 0.02);
    } catch {
      return skip('invalid-path');
    }
    const stroked = style.stroke !== null;
    const filled = style.fill !== null && /^(path|rect|circle|ellipse|polygon)$/.test(local);
    if (!stroked && !filled) return skip('invisible');
    if (!stroked && filled && fillStrategy === 'ignore') return skip('fill-only');
    const pts = segPoints(segs);
    const bb = boundsOf([pts]);
    if (isEmptyBounds(bb)) return skip('empty');
    const ox = round3(bb.minX);
    const oy = round3(bb.minY);
    const color = (stroked ? style.stroke : style.fill) ?? '#000000';
    const obj: PathObject = {
      id: newId('obj'),
      type: 'path',
      transform: identityTransform(ox, oy),
      penId: penFor(color).id,
      d: segmentsToD(segs, ox, oy),
    };
    if (el.attrs.id) obj.name = el.attrs.id.slice(0, 100);
    if (filled && fillStrategy === 'hatch') obj.fill = { mode: 'hatch', spacing: opts.hatchSpacing ?? 0.8, angle: opts.hatchAngle ?? 45 };
    objects.push(obj);
    report.imported++;
  };
  const baseStyle: Style = { stroke: null, fill: '#000000', display: true };
  for (const k of Object.keys(root.attrs)) if (/^on/i.test(k)) report.removedUnsafe.push(`svg@${k}`);
  for (const c of root.children) visit(c, rootM, styleOf(root, baseStyle), 1);

  // Normalise: place the group at its bounding box origin.
  const group: GroupObject = { id: newId('obj'), type: 'group', name: opts.name ?? 'Imported SVG', transform: identityTransform(), children: objects };
  return { group, pens, report };
}
