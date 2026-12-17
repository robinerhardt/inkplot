// SPDX-License-Identifier: AGPL-3.0-only
import { emptyBounds, extendBounds, type Bounds } from '../geometry/index.js';
import { inspectGcode } from '../gcode/inspect.js';
import type { PlotProgram } from '../plot/program.js';
import { calibrationStatus } from './profile.js';
import type { PrinterProfile } from './types.js';

export type SafetyCode =
  | 'calibration-incomplete'
  | 'machine-bounds'
  | 'paper-bounds'
  | 'margin'
  | 'z-range'
  | 'z-order'
  | 'z-clearance'
  | 'feed-range'
  | 'pen-offset'
  | 'gcode-danger'
  | 'gcode-warning'
  | 'park-bounds'
  | 'empty';

export interface SafetyIssue {
  severity: 'error' | 'warning';
  code: SafetyCode;
  message: string;
  count?: number;
}

export interface SafetyReport {
  ok: boolean;
  issues: SafetyIssue[];
  machineBounds: Bounds;
}

export interface SafetyContext {
  page: { width: number; height: number; margins?: { top: number; right: number; bottom: number; left: number } };
}

/**
 * Validate a plot program against a printer profile before any executable output is produced.
 * Errors block export; warnings are shown to the user.
 */
export function checkProgramSafety(program: PlotProgram, profile: PrinterProfile, ctx: SafetyContext): SafetyReport {
  const issues: SafetyIssue[] = [];
  const err = (code: SafetyCode, message: string, count?: number) => issues.push({ severity: 'error', code, message, ...(count ? { count } : {}) });
  const warn = (code: SafetyCode, message: string, count?: number) => issues.push({ severity: 'warning', code, message, ...(count ? { count } : {}) });

  const cal = calibrationStatus(profile);
  if (program.dryRun ? !cal.dryRunReady : !cal.ready) {
    const missing = program.dryRun ? [...cal.missingDryRunSteps, ...cal.missingValues.filter((v) => v !== 'pen.zDown')] : [...cal.missingSteps, ...cal.missingValues];
    err('calibration-incomplete', `Calibration incomplete: ${missing.join(', ')}`);
  }
  const L = profile.limits;
  const { zUp, zDown } = program;
  if (zDown < L.zMin || zDown > L.zMax) err('z-range', `Pen-down Z ${zDown} is outside the allowed range ${L.zMin}–${L.zMax}`);
  if (zUp < L.zMin || zUp > L.zMax) err('z-range', `Pen-up Z ${zUp} is outside the allowed range ${L.zMin}–${L.zMax}`);
  if (!program.dryRun) {
    if (zUp <= zDown) err('z-order', 'Pen-up height must be above pen-down height');
    else if (zUp - zDown < 0.5) warn('z-clearance', `Only ${(zUp - zDown).toFixed(2)} mm pen lift — the pen may drag`);
    else if (zUp - zDown > 10) warn('z-clearance', `Large pen lift (${(zUp - zDown).toFixed(1)} mm) slows plotting`);
  }
  const f = program.feeds;
  if (f.draw <= 0 || f.travel <= 0 || f.z <= 0) err('feed-range', 'Feed rates must be positive');
  if (f.draw > profile.maxFeeds.xy || f.travel > profile.maxFeeds.xy) err('feed-range', `XY feed exceeds the profile maximum of ${profile.maxFeeds.xy} mm/s`);
  if (f.z > profile.maxFeeds.z) err('feed-range', `Z feed exceeds the profile maximum of ${profile.maxFeeds.z} mm/s`);
  const off = Math.hypot(profile.pen.offsetX ?? 0, profile.pen.offsetY ?? 0);
  if (off > 120) warn('pen-offset', `Unusually large pen offset (${off.toFixed(1)} mm) — check calibration`);
  if (profile.gcode.parkX < L.xMin || profile.gcode.parkX > L.xMax || profile.gcode.parkY < L.yMin || profile.gcode.parkY > L.yMax)
    err('park-bounds', 'Park position is outside the machine limits');

  const mb = emptyBounds();
  let outMachine = 0;
  let outPaper = 0;
  let outMargin = 0;
  const { width, height, margins } = ctx.page;
  const eps = 1e-6;
  for (const op of program.ops) {
    if (op.k !== 'travel' && op.k !== 'draw') continue;
    extendBounds(mb, [op.x, op.y]);
    if (op.x < L.xMin - eps || op.x > L.xMax + eps || op.y < L.yMin - eps || op.y > L.yMax + eps) outMachine++;
    if (op.k === 'draw') {
      if (op.px < -eps || op.py < -eps || op.px > width + eps || op.py > height + eps) outPaper++;
      else if (margins && (op.px < margins.left || op.py < margins.top || op.px > width - margins.right || op.py > height - margins.bottom)) outMargin++;
    }
  }
  if (!program.ops.some((o) => o.k === 'draw')) warn('empty', 'Nothing to plot on this page');
  if (outMachine) err('machine-bounds', 'Moves leave the safe machine area', outMachine);
  if (outPaper) err('paper-bounds', 'Pen-down moves fall outside the paper', outPaper);
  if (outMargin) warn('margin', 'Drawing extends into the page margins', outMargin);

  for (const [label, text] of [
    ['start', profile.gcode.start],
    ['end', profile.gcode.end],
    ['pen change', profile.gcode.penChange],
  ] as const) {
    const insp = inspectGcode(text);
    for (const finding of insp.findings) {
      if (finding.code === 'homing' && profile.allowHoming) continue;
      if (finding.severity === 'danger') err('gcode-danger', `${label} G-code line ${finding.line}: ${finding.code} (${finding.text.trim()})`);
      else if (finding.severity === 'warning' && finding.code !== 'unknown-command') warn('gcode-warning', `${label} G-code line ${finding.line}: ${finding.code}`);
    }
    if (insp.moves > 0) warn('gcode-warning', `${label} G-code contains ${insp.moves} motion command(s); they are not bounds-checked`);
  }
  return { ok: !issues.some((i) => i.severity === 'error'), issues, machineBounds: mb };
}
