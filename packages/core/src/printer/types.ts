// SPDX-License-Identifier: AGPL-3.0-only
import type { MotionLimits } from '../plot/motion.js';

export const PRINTER_FORMAT = 'inkplot-printer';
export const PRINTER_VERSION = 1;

export type Firmware = 'marlin' | 'klipper' | 'grbl';

export type CalibrationStepId =
  | 'home-without-pen'
  | 'install-holder'
  | 'insert-pen'
  | 'pen-contact'
  | 'pen-clearance'
  | 'xy-offset'
  | 'paper-origin'
  | 'plot-area'
  | 'test-lines'
  | 'test-squares'
  | 'test-handwriting';

export interface CalibrationRecord {
  done: boolean;
  at?: string;
  note?: string;
}

/** What printer lists show. */
export interface PrinterSummary {
  id: string;
  name: string;
  firmware: Firmware;
  updatedAt: string;
}

export function summarizePrinter(p: PrinterProfile): PrinterSummary {
  return { id: p.id, name: p.name, firmware: p.firmware, updatedAt: p.updatedAt };
}

export interface PrinterProfile {
  format: typeof PRINTER_FORMAT;
  version: typeof PRINTER_VERSION;
  id: string;
  name: string;
  firmware: Firmware;
  /** Nominal travel of the nozzle in machine coordinates (mm). */
  bed: { width: number; height: number };
  /** Safe nozzle envelope in machine coordinates; established during calibration. */
  limits: { xMin: number; xMax: number; yMin: number; yMax: number; zMin: number; zMax: number };
  pen: {
    /** Pen tip position minus nozzle position (mm). Null until calibrated. */
    offsetX: number | null;
    offsetY: number | null;
    /** Z (machine) where the pen touches the paper with light pressure. Null until calibrated. */
    zDown: number | null;
    /** Z for pen-up moves. Null until calibrated. */
    zUp: number | null;
    /** Thickness of the paper the contact height was found on (mm); 0.1 if absent. Paper types are measured against it. */
    paperThickness?: number;
    holder?: 'rigid'|'spring';
    compression?: number;
  };
  /** Feed rates in mm/s. */
  feeds: { draw: number; travel: number; z: number };
  /** Upper bounds the UI/validator enforce, mm/s. */
  maxFeeds: { xy: number; z: number };
  /** The firmware's acceleration and cornering, for time estimates only (never sent). Defaults if absent. */
  motion?: MotionLimits;
  /**
   * Paper placement: pen position (machine) of the page origin (top-left corner of the page)
   * and how page axes map to machine axes.
   */
  paper: {
    originX: number | null;
    originY: number | null;
    /** +1: page x grows with machine X. */
    xDir: 1 | -1;
    /** -1: page y (down the page) goes towards machine Y− (paper top edge at the back). */
    yDir: 1 | -1;
    /** Rotate page 90° on the bed (page x along machine Y). */
    swapAxes: boolean;
    rotation?: number; // radians after axis mapping
  };
  gcode: {
    start: string;
    end: string;
    /** Inserted before a manual pen change; {pen} and {color} are substituted. */
    penChange: string;
    /**
     * Inserted in multi-sheet jobs, with the pen lifted and the head parked, before each new sheet;
     * {sheet} (its number in the job) and {page} (its name) are substituted. Firmware default if absent.
     */
    sheetChange?: string;
    /** Machine XY where the head parks for pen changes and at the end (nozzle coordinates). */
    parkX: number;
    parkY: number;
  };
  /** Allow G28 in start G-code. Off by default: homing with a pen installed can crash it into the bed. */
  allowHoming: boolean;
  calibration: Partial<Record<CalibrationStepId, CalibrationRecord>>;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}
