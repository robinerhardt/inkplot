// SPDX-License-Identifier: AGPL-3.0-only
import { newId } from '../random.js';
import { Checker } from '../validate.js';
import { DEFAULT_MOTION } from '../plot/motion.js';
import { PAPER_THICKNESS } from '../plot/paper.js';
import { PRINTER_FORMAT, PRINTER_VERSION, type CalibrationStepId, type PrinterProfile } from './types.js';

export const CALIBRATION_STEPS: readonly CalibrationStepId[] = [
  'home-without-pen',
  'install-holder',
  'insert-pen',
  'pen-contact',
  'pen-clearance',
  'xy-offset',
  'paper-origin',
  'plot-area',
  'test-lines',
  'test-squares',
  'test-handwriting',
];

/** Steps whose data must exist before executable G-code can be exported. */
export const REQUIRED_FOR_PLOT: readonly CalibrationStepId[] = ['home-without-pen', 'pen-contact', 'pen-clearance', 'xy-offset', 'paper-origin', 'plot-area'];
/** A dry run keeps the pen up the whole time: needs safe motion data but not the contact height. */
export const REQUIRED_FOR_DRY_RUN: readonly CalibrationStepId[] = ['home-without-pen', 'pen-clearance', 'xy-offset', 'paper-origin', 'plot-area'];

const DEFAULT_START_MARLIN = `; InkPlot start — assumes the printer was homed BEFORE the pen was inserted
G21 ; millimetres
G90 ; absolute positioning
M107 ; fan off`;

const DEFAULT_END_MARLIN = `; InkPlot end
M84 X Y ; release X/Y motors (Z stays powered so the pen does not drop)`;

/** Waits for a new sheet of paper; see {@link sheetChangeGcode}. */
const DEFAULT_SHEET_CHANGE: Record<PrinterProfile['firmware'], string> = {
  marlin: 'M117 Insert sheet {sheet}\nM0 Insert sheet {sheet} and press the knob',
  klipper: 'PAUSE',
  grbl: 'M0 (Insert sheet {sheet})',
};

/** The G-code that waits for a new sheet: the profile's own, or the default for its firmware. */
export function sheetChangeGcode(p: Pick<PrinterProfile, 'firmware' | 'gcode'>): string {
  return p.gcode.sheetChange ?? DEFAULT_SHEET_CHANGE[p.firmware];
}

const DEFAULT_START_GRBL = `G21 ; millimetres
G90 ; absolute positioning`;

const DEFAULT_END_GRBL = `M2 ; program end`;

/**
 * Template for an Artillery Sidewinder X1 with a passive pen holder using the Z axis.
 * Nominal values only — offsets, heights, paper origin and limits must be calibrated.
 */
export function sidewinderX1Template(): PrinterProfile {
  const now = new Date().toISOString();
  return {
    format: PRINTER_FORMAT,
    version: PRINTER_VERSION,
    id: newId('printer'),
    name: 'Artillery Sidewinder X1 (pen holder)',
    firmware: 'marlin',
    bed: { width: 300, height: 300 },
    // Conservative until calibrated: the usable envelope with the holder mounted is unknown.
    limits: { xMin: 0, xMax: 300, yMin: 0, yMax: 300, zMin: 0, zMax: 50 },
    pen: { offsetX: null, offsetY: null, zDown: null, zUp: null },
    feeds: { draw: 30, travel: 60, z: 5 },
    maxFeeds: { xy: 150, z: 10 },
    motion: { ...DEFAULT_MOTION },
    paper: { originX: null, originY: null, xDir: 1, yDir: -1, swapAxes: false },
    gcode: {
      start: DEFAULT_START_MARLIN,
      end: DEFAULT_END_MARLIN,
      penChange: 'M117 Insert pen: {pen}\nM0 Insert pen {pen} ({color}) and press the knob',
      sheetChange: DEFAULT_SHEET_CHANGE.marlin,
      parkX: 10,
      parkY: 290,
    },
    allowHoming: false,
    calibration: {},
    notes: 'Stock Marlin assumed. Pen holder mounted next to the hotend; no heating, no extrusion, no servo.',
    createdAt: now,
    updatedAt: now,
  };
}

export function genericProfile(firmware: PrinterProfile['firmware'] = 'marlin'): PrinterProfile {
  const p = sidewinderX1Template();
  p.name = firmware === 'grbl' ? 'Generic GRBL plotter' : firmware === 'klipper' ? 'Generic Klipper printer' : 'Generic Marlin printer';
  p.firmware = firmware;
  p.bed = { width: 220, height: 220 };
  p.limits = { xMin: 0, xMax: 220, yMin: 0, yMax: 220, zMin: 0, zMax: 40 };
  p.gcode.parkY = p.bed.height - 10;
  p.notes = '';
  if (firmware === 'grbl') {
    p.gcode.start = DEFAULT_START_GRBL;
    p.gcode.end = DEFAULT_END_GRBL;
    p.gcode.penChange = 'M0 (Insert pen {pen})';
    p.paper.yDir = 1;
  }
  if (firmware === 'klipper') p.gcode = { ...p.gcode, start: 'TURN_OFF_HEATERS', end: 'M400', penChange: 'PAUSE' };
  p.gcode.sheetChange = DEFAULT_SHEET_CHANGE[firmware];
  return p;
}

export interface CalibrationStatus {
  ready: boolean;
  dryRunReady: boolean;
  missingSteps: CalibrationStepId[];
  missingDryRunSteps: CalibrationStepId[];
  missingValues: string[];
}

export function calibrationStatus(p: PrinterProfile): CalibrationStatus {
  const missingSteps = REQUIRED_FOR_PLOT.filter((s) => !p.calibration[s]?.done);
  const missingDryRunSteps = REQUIRED_FOR_DRY_RUN.filter((s) => !p.calibration[s]?.done);
  const missingValues: string[] = [];
  if (p.pen.offsetX === null || p.pen.offsetY === null) missingValues.push('pen.offset');
  if (p.pen.zDown === null) missingValues.push('pen.zDown');
  if (p.pen.zUp === null) missingValues.push('pen.zUp');
  if (p.paper.originX === null || p.paper.originY === null) missingValues.push('paper.origin');
  const dryValuesOk = !missingValues.some((v) => v !== 'pen.zDown');
  return {
    ready: missingSteps.length === 0 && missingValues.length === 0,
    dryRunReady: missingDryRunSteps.length === 0 && dryValuesOk,
    missingSteps,
    missingDryRunSteps,
    missingValues,
  };
}

const FIRMWARES = ['marlin', 'klipper', 'grbl'] as const;

export function validatePrinterProfile(data: unknown): PrinterProfile {
  const c = new Checker();
  if (!c.obj('$', data)) c.throwIfAny();
  const d = data as Record<string, unknown>;
  if (d.format !== PRINTER_FORMAT) c.fail('$.format', `expected "${PRINTER_FORMAT}"`);
  if (d.version !== PRINTER_VERSION) c.fail('$.version', `unsupported version ${String(d.version)}`);
  c.id('$.id', d.id);
  c.str('$.name', d.name, 200);
  c.oneOf('$.firmware', d.firmware, FIRMWARES);
  if (c.obj('$.bed', d.bed)) {
    c.num('$.bed.width', d.bed.width, 10, 5000);
    c.num('$.bed.height', d.bed.height, 10, 5000);
  }
  if (c.obj('$.limits', d.limits)) {
    const l = d.limits;
    for (const k of ['xMin', 'xMax', 'yMin', 'yMax', 'zMin', 'zMax'] as const) c.num(`$.limits.${k}`, l[k], -5000, 5000);
    if (typeof l.xMin === 'number' && typeof l.xMax === 'number' && l.xMin >= l.xMax) c.fail('$.limits', 'xMin must be < xMax');
    if (typeof l.yMin === 'number' && typeof l.yMax === 'number' && l.yMin >= l.yMax) c.fail('$.limits', 'yMin must be < yMax');
    if (typeof l.zMin === 'number' && typeof l.zMax === 'number' && l.zMin >= l.zMax) c.fail('$.limits', 'zMin must be < zMax');
  }
  if (c.obj('$.pen', d.pen)) {
    for (const k of ['offsetX', 'offsetY', 'zDown', 'zUp'] as const) {
      const v = d.pen[k];
      if (v !== null) c.num(`$.pen.${k}`, v, -500, 500);
    }
    if(d.pen.holder!==undefined)c.oneOf('$.pen.holder',d.pen.holder,['rigid','spring'] as const);
    if(d.pen.compression!==undefined)c.num('$.pen.compression',d.pen.compression,0,d.pen.holder==='spring'?.2:0);
    if (d.pen.paperThickness !== undefined) c.num('$.pen.paperThickness', d.pen.paperThickness, PAPER_THICKNESS.min, PAPER_THICKNESS.max);
  }
  if (c.obj('$.feeds', d.feeds)) for (const k of ['draw', 'travel', 'z'] as const) c.num(`$.feeds.${k}`, d.feeds[k], 0.1, 1000);
  if (c.obj('$.maxFeeds', d.maxFeeds)) {
    c.num('$.maxFeeds.xy', d.maxFeeds.xy, 1, 2000);
    c.num('$.maxFeeds.z', d.maxFeeds.z, 0.1, 200);
  }
  if (d.motion !== undefined && c.obj('$.motion', d.motion)) {
    c.num('$.motion.accel', d.motion.accel, 1, 100_000);
    c.num('$.motion.zAccel', d.motion.zAccel, 1, 100_000);
    c.num('$.motion.junctionDeviation', d.motion.junctionDeviation, 0.001, 1);
  }
  if (c.obj('$.paper', d.paper)) {
    for (const k of ['originX', 'originY'] as const) if (d.paper[k] !== null) c.num(`$.paper.${k}`, d.paper[k], -5000, 5000);
    if (d.paper.xDir !== 1 && d.paper.xDir !== -1) c.fail('$.paper.xDir', 'expected 1 or -1');
    if (d.paper.yDir !== 1 && d.paper.yDir !== -1) c.fail('$.paper.yDir', 'expected 1 or -1');
    if (d.paper.rotation !== undefined) c.num('$.paper.rotation',d.paper.rotation,-Math.PI,Math.PI);
    c.bool('$.paper.swapAxes', d.paper.swapAxes);
  }
  if (c.obj('$.gcode', d.gcode)) {
    c.str('$.gcode.start', d.gcode.start, 20_000);
    c.str('$.gcode.end', d.gcode.end, 20_000);
    c.str('$.gcode.penChange', d.gcode.penChange, 5_000);
    c.optStr('$.gcode.sheetChange', d.gcode.sheetChange, 5_000);
    c.num('$.gcode.parkX', d.gcode.parkX, -5000, 5000);
    c.num('$.gcode.parkY', d.gcode.parkY, -5000, 5000);
  }
  c.bool('$.allowHoming', d.allowHoming);
  if (c.obj('$.calibration', d.calibration)) {
    for (const [k, v] of Object.entries(d.calibration)) {
      if (!CALIBRATION_STEPS.includes(k as CalibrationStepId)) c.fail(`$.calibration.${k}`, 'unknown step');
      else if (c.obj(`$.calibration.${k}`, v)) c.bool(`$.calibration.${k}.done`, v.done);
    }
  }
  c.optStr('$.notes', d.notes, 5000);
  c.str('$.createdAt', d.createdAt, 40);
  c.str('$.updatedAt', d.updatedAt, 40);
  c.throwIfAny();
  return data as PrinterProfile;
}
