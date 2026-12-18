// SPDX-License-Identifier: AGPL-3.0-only
import type { Vec2 } from '../geometry/index.js';
import type { Pen } from '../document/types.js';
import type { PrinterProfile } from '../printer/types.js';
import type { PlotPath } from './collect.js';
import { DEFAULT_MOTION, PREVIEW_FEEDS, type MotionLimits } from './motion.js';
import { paperAdjustment, type PaperType } from './paper.js';

/** Device-independent plot program in machine (nozzle) coordinates. Page coordinates are kept for display. */
export type PlotOp =
  | { k: 'travel'; x: number; y: number; px: number; py: number }
  | { k: 'draw'; x: number; y: number; px: number; py: number; path: number }
  | { k: 'down'; path: number }
  | { k: 'up' }
  | { k: 'tool'; penId: string; name: string; color: string }
  | { k: 'pause'; message: string }
  | { k: 'page'; index: number };

export interface PlotProgram {
  ops: PlotOp[];
  /** Pen-up and pen-down heights actually used (dry runs keep the pen up). */
  zUp: number;
  zDown: number;
  /** mm/s */
  feeds: { draw: number; travel: number; z: number };
  /** Acceleration and cornering for time estimates; the defaults when absent. */
  motion?: MotionLimits;
  pens: Pen[];
  dryRun: boolean;
  /** The source paths (page mm) in the order they are plotted; `down` and `draw` ops refer to them by index. */
  paths: PlotPath[];
  /** Index of the first path that is plotted; the ones before it were left out (continuing an interrupted plot). */
  startAt: number;
  /** The pen in the holder once the program has run (null: unknown). */
  penAtEnd: string | null;
  /** The paper type it was built for, and how much higher than calibrated the pen goes for it (absent: the calibration paper). */
  paper?: { name: string; thickness: number; lift: number; thinner: boolean };
  start: Vec2;
}

export interface MachinePlacement {
  originX: number;
  originY: number;
  xDir: 1 | -1;
  yDir: 1 | -1;
  swapAxes: boolean;
  rotation?:number;
  offsetX: number;
  offsetY: number;
}

export class CalibrationRequiredError extends Error {
  constructor(public readonly missing: string[]) {
    super(`Printer calibration is incomplete: ${missing.join(', ')}`);
    this.name = 'CalibrationRequiredError';
  }
}

export function placementFromProfile(p: PrinterProfile): MachinePlacement {
  const missing: string[] = [];
  if (p.paper.originX === null || p.paper.originY === null) missing.push('paper.origin');
  if (p.pen.offsetX === null || p.pen.offsetY === null) missing.push('pen.offset');
  if (missing.length) throw new CalibrationRequiredError(missing);
  return {
    originX: p.paper.originX!,
    originY: p.paper.originY!,
    xDir: p.paper.xDir,
    yDir: p.paper.yDir,
    swapAxes: p.paper.swapAxes,
    rotation:p.paper.rotation,
    offsetX: p.pen.offsetX!,
    offsetY: p.pen.offsetY!,
  };
}

/** Page mm → nozzle machine coordinates. */
export function pageToMachine(pl: MachinePlacement, p: Vec2): Vec2 {
  const [u, v] = pl.swapAxes ? [p[1], p[0]] : [p[0], p[1]];
  const cos=Math.cos(pl.rotation??0),sin=Math.sin(pl.rotation??0);
  const penX = pl.originX + pl.xDir*u*cos - pl.yDir*v*sin;
  const penY = pl.originY + pl.xDir*u*sin + pl.yDir*v*cos;
  return [penX - pl.offsetX, penY - pl.offsetY];
}

export function machineToPage(pl: MachinePlacement, m: Vec2): Vec2 {
  const x=m[0]+pl.offsetX-pl.originX,y=m[1]+pl.offsetY-pl.originY;
  const cos=Math.cos(pl.rotation??0),sin=Math.sin(pl.rotation??0);
  const u=(x*cos+y*sin)*pl.xDir,v=(y*cos-x*sin)*pl.yDir;
  return pl.swapAxes ? [v, u] : [u, v];
}

export const PREVIEW_PLACEMENT: MachinePlacement = { originX: 0, originY: 0, xDir: 1, yDir: 1, swapAxes: false, offsetX: 0, offsetY: 0 };

export interface BuildOptions {
  dryRun?: boolean;
  /** Ignore printer calibration and use page coordinates (for preview/simulation only — never export). */
  preview?: boolean;
  /** Emit a page marker (multi-page jobs). */
  pageIndex?: number;
  /**
   * Leave out the paths before this index, to continue an interrupted plot. Ops keep the original
   * path numbers, so a second interruption can be continued the same way.
   */
  startAt?: number;
  /**
   * The pen already in the holder (multi-sheet jobs; null: unknown). A pen change is emitted before
   * the first path that needs another pen. Left out, the first path's pen is assumed to be in the
   * holder unless the program uses several pens.
   */
  holder?: string | null;
  /** The paper to plot on: thicker paper raises the pen, and its highest drawing speed applies. Absent: the calibration paper. */
  paper?: PaperType | null;
}

/**
 * Build the plot program. `paths` should already be optimised; order is preserved exactly.
 * A pen change (tool op) is emitted whenever the pen differs from the previous path's pen,
 * including before the first path when more than one pen is used.
 */
export function buildProgram(paths: readonly PlotPath[], pens: readonly Pen[], profile: PrinterProfile | null, opts: BuildOptions = {}): PlotProgram {
  const preview = opts.preview || !profile;
  const placement = preview ? PREVIEW_PLACEMENT : placementFromProfile(profile!);
  const zUpRaw = preview ? (profile?.pen.zUp ?? 2) : profile!.pen.zUp;
  const zDownRaw = preview ? (profile?.pen.zDown ?? 0) : profile!.pen.zDown;
  if (zUpRaw === null || zUpRaw === undefined) throw new CalibrationRequiredError(['pen.zUp']);
  if (!opts.dryRun && (zDownRaw === null || zDownRaw === undefined)) throw new CalibrationRequiredError(['pen.zDown']);
  const paper = paperAdjustment(opts.paper, profile);
  const raise = (z: number) => Math.round((z + paper.lift) * 1000) / 1000;
  const zUp = raise(zUpRaw);
  const zDown = opts.dryRun ? zUp : raise(zDownRaw!);
  const feeds = { ...(profile ? profile.feeds : PREVIEW_FEEDS), draw: paper.draw };
  const penById = new Map(pens.map((p) => [p.id, p]));
  const ops: PlotOp[] = [];
  if (opts.pageIndex !== undefined) ops.push({ k: 'page', index: opts.pageIndex });
  const startAt = Math.max(0, Math.min(Math.floor(opts.startAt ?? 0), paths.length));
  const plotted = paths.slice(startAt).filter((p) => p.points.length > 0);
  const distinctPens = new Set(plotted.map((p) => p.penId));
  let currentPen: string | null = opts.holder !== undefined ? opts.holder : distinctPens.size > 1 ? null : (plotted[0]?.penId ?? null);
  let down = false;
  paths.forEach((path, i) => {
    if (i < startAt || path.points.length === 0) return;
    if (path.penId !== currentPen) {
      if (down) {
        ops.push({ k: 'up' });
        down = false;
      }
      const pen = penById.get(path.penId);
      ops.push({ k: 'tool', penId: path.penId, name: pen?.name ?? path.penId, color: pen?.color ?? '#000000' });
      currentPen = path.penId;
    }
    const first = path.points[0]!;
    const m0 = pageToMachine(placement, first);
    // Every path ends with the pen up, so each one starts with a travel move to its first point.
    ops.push({ k: 'travel', x: m0[0], y: m0[1], px: first[0], py: first[1] });
    ops.push({ k: 'down', path: i });
    down = true;
    if (path.points.length === 1) {
      // A dot: pen down and up in place.
      ops.push({ k: 'draw', x: m0[0], y: m0[1], px: first[0], py: first[1], path: i });
    }
    for (let j = 1; j < path.points.length; j++) {
      const p = path.points[j]!;
      const m = pageToMachine(placement, p);
      ops.push({ k: 'draw', x: m[0], y: m[1], px: p[0], py: p[1], path: i });
    }
    ops.push({ k: 'up' });
    down = false;
  });
  return {
    ops,
    zUp,
    zDown,
    feeds,
    motion: profile?.motion ?? DEFAULT_MOTION,
    pens: [...distinctPens].map((id) => penById.get(id) ?? { id, name: id, color: '#000000', width: 0.4 }),
    dryRun: !!opts.dryRun,
    paths: [...paths],
    startAt,
    penAtEnd: currentPen,
    ...(opts.paper ? { paper: { name: opts.paper.name, thickness: opts.paper.thickness, lift: paper.lift, thinner: paper.thinner } } : {}),
    start: [0, 0],
  };
}

/** The paths of one sheet in a multi-sheet job. */
export interface SheetPaths {
  paths: readonly PlotPath[];
  pens: readonly Pen[];
  pageIndex: number;
  /** Continue an interrupted plot at this path. */
  startAt?: number;
}

/**
 * One program per sheet of a job. The pen in the holder carries over from sheet to sheet, so a pen
 * change is asked for only where the next stroke needs another pen. `holder` is the pen in the holder
 * before the first sheet; left out, the first pen is asked for at the start if the job uses several.
 */
export function buildJob(sheets: readonly SheetPaths[], profile: PrinterProfile | null, opts: Pick<BuildOptions, 'dryRun' | 'preview' | 'holder' | 'paper'> = {}): PlotProgram[] {
  const used = new Set<string>();
  for (const s of sheets) for (const p of s.paths.slice(Math.max(0, s.startAt ?? 0))) if (p.points.length) used.add(p.penId);
  let holder: string | null | undefined = opts.holder !== undefined ? opts.holder : used.size > 1 ? null : undefined;
  return sheets.map((s) => {
    const program = buildProgram(s.paths, s.pens, profile, { ...opts, pageIndex: s.pageIndex, startAt: s.startAt, holder });
    if (program.ops.some((o) => o.k === 'down')) holder = program.penAtEnd;
    return program;
  });
}
