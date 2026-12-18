// SPDX-License-Identifier: AGPL-3.0-only
import { emptyBounds, extendBounds, type Bounds } from '../geometry/index.js';
import { inspectGcode } from '../gcode/inspect.js';
import type { PlotProgram } from '../plot/program.js';
import { calibrationStatus, sheetChangeGcode } from './profile.js';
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

/** English text of every safety message; `{name}` marks a value from `SafetyIssue.params`. */
export const SAFETY_MESSAGES = {
  'calibration-incomplete': 'Calibration incomplete: {missing}',
  'z-range.down': 'Pen-down Z {z} is outside the allowed range {min}–{max}',
  'z-range.up': 'Pen-up Z {z} is outside the allowed range {min}–{max}',
  'z-order': 'Pen-up height must be above pen-down height',
  'z-clearance.small': 'Only {mm} mm pen lift — the pen may drag',
  'z-clearance.large': 'Large pen lift ({mm} mm) slows plotting',
  'feed-range.positive': 'Feed rates must be positive',
  'feed-range.xy': 'XY feed exceeds the profile maximum of {max} mm/s',
  'feed-range.z': 'Z feed exceeds the profile maximum of {max} mm/s',
  'pen-offset': 'Unusually large pen offset ({mm} mm) — check calibration',
  'park-bounds': 'Park position is outside the machine limits',
  empty: 'Nothing to plot on this page',
  'machine-bounds': 'Moves leave the safe machine area',
  'paper-bounds': 'Pen-down moves fall outside the paper',
  margin: 'Drawing extends into the page margins',
  'gcode-danger': '{block} G-code line {line}: {finding} ({text})',
  'gcode-warning': '{block} G-code line {line}: {finding}',
  'gcode-motion': '{block} G-code contains {n} motion command(s); they are not bounds-checked',
  'gcode-output': 'Generated G-code line {line}: {finding}',
} as const;

/** Identifies one safety message, so that user interfaces can show it in their own language. */
export type SafetyMessageKey = keyof typeof SAFETY_MESSAGES;

/** The custom G-code blocks of a printer profile that are checked. */
export type GcodeBlock = 'start' | 'end' | 'penChange' | 'sheetChange';
const BLOCK_NAMES: Record<GcodeBlock, string> = { start: 'start', end: 'end', penChange: 'pen change', sheetChange: 'new sheet' };

export interface SafetyIssue {
  severity: 'error' | 'warning';
  code: SafetyCode;
  /** Which message this is; `message` holds its English text. */
  key: SafetyMessageKey;
  /** The values in the message, unformatted: numbers stay numbers, `block` is a {@link GcodeBlock}, `finding` a G-code finding code. */
  params?: Record<string, string | number>;
  message: string;
  count?: number;
  /** For 'calibration-incomplete': the calibration steps and values still missing. */
  missing?: { steps: string[]; values: string[] };
}

/** A safety issue with its English message filled in. */
export function safetyIssue(
  severity: SafetyIssue['severity'],
  code: SafetyCode,
  key: SafetyMessageKey,
  params?: Record<string, string | number>,
  extra?: Pick<SafetyIssue, 'count' | 'missing'>,
): SafetyIssue {
  const shown = params && 'block' in params ? { ...params, block: BLOCK_NAMES[params.block as GcodeBlock] ?? params.block } : params;
  const message = SAFETY_MESSAGES[key].replace(/\{(\w+)\}/g, (m, name: string) => (shown && name in shown ? String(shown[name]) : m));
  return { severity, code, key, ...(params ? { params } : {}), message, ...(extra?.count ? { count: extra.count } : {}), ...(extra?.missing ? { missing: extra.missing } : {}) };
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
  type Extra = Pick<SafetyIssue, 'count' | 'missing'>;
  const err = (code: SafetyCode, key: SafetyMessageKey, params?: Record<string, string | number>, extra?: Extra) => issues.push(safetyIssue('error', code, key, params, extra));
  const warn = (code: SafetyCode, key: SafetyMessageKey, params?: Record<string, string | number>, extra?: Extra) => issues.push(safetyIssue('warning', code, key, params, extra));

  const cal = calibrationStatus(profile);
  if (program.dryRun ? !cal.dryRunReady : !cal.ready) {
    const steps = program.dryRun ? cal.missingDryRunSteps : cal.missingSteps;
    const values = program.dryRun ? cal.missingValues.filter((v) => v !== 'pen.zDown') : cal.missingValues;
    err('calibration-incomplete', 'calibration-incomplete', { missing: [...steps, ...values].join(', ') }, { missing: { steps: [...steps], values: [...values] } });
  }
  const L = profile.limits;
  const { zUp, zDown } = program;
  if (zDown < L.zMin || zDown > L.zMax) err('z-range', 'z-range.down', { z: zDown, min: L.zMin, max: L.zMax });
  if (zUp < L.zMin || zUp > L.zMax) err('z-range', 'z-range.up', { z: zUp, min: L.zMin, max: L.zMax });
  if (!program.dryRun) {
    if (zUp <= zDown) err('z-order', 'z-order');
    else if (zUp - zDown < 0.5) warn('z-clearance', 'z-clearance.small', { mm: Number((zUp - zDown).toFixed(2)) });
    else if (zUp - zDown > 10) warn('z-clearance', 'z-clearance.large', { mm: Number((zUp - zDown).toFixed(1)) });
  }
  const f = program.feeds;
  if (f.draw <= 0 || f.travel <= 0 || f.z <= 0) err('feed-range', 'feed-range.positive');
  if (f.draw > profile.maxFeeds.xy || f.travel > profile.maxFeeds.xy) err('feed-range', 'feed-range.xy', { max: profile.maxFeeds.xy });
  if (f.z > profile.maxFeeds.z) err('feed-range', 'feed-range.z', { max: profile.maxFeeds.z });
  const off = Math.hypot(profile.pen.offsetX ?? 0, profile.pen.offsetY ?? 0);
  if (off > 120) warn('pen-offset', 'pen-offset', { mm: Number(off.toFixed(1)) });
  if (profile.gcode.parkX < L.xMin || profile.gcode.parkX > L.xMax || profile.gcode.parkY < L.yMin || profile.gcode.parkY > L.yMax) err('park-bounds', 'park-bounds');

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
  if (!program.ops.some((o) => o.k === 'draw')) warn('empty', 'empty');
  if (outMachine) err('machine-bounds', 'machine-bounds', undefined, { count: outMachine });
  if (outPaper) err('paper-bounds', 'paper-bounds', undefined, { count: outPaper });
  if (outMargin) warn('margin', 'margin', undefined, { count: outMargin });

  for (const [block, text] of [
    ['start', profile.gcode.start],
    ['end', profile.gcode.end],
    ['penChange', profile.gcode.penChange],
    ['sheetChange', sheetChangeGcode(profile)],
  ] as const) {
    const insp = inspectGcode(text);
    for (const finding of insp.findings) {
      if (finding.code === 'homing' && profile.allowHoming) continue;
      if (finding.severity === 'danger') err('gcode-danger', 'gcode-danger', { block, line: finding.line, finding: finding.code, text: finding.text.trim() });
      else if (finding.severity === 'warning' && finding.code !== 'unknown-command') warn('gcode-warning', 'gcode-warning', { block, line: finding.line, finding: finding.code });
    }
    if (insp.moves > 0) warn('gcode-warning', 'gcode-motion', { block, n: insp.moves });
  }
  return { ok: !issues.some((i) => i.severity === 'error'), issues, machineBounds: mb };
}
