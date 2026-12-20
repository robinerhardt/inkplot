// SPDX-License-Identifier: AGPL-3.0-only
import { inspectGcode, stripComments } from './inspect.js';
import { calibrationStatus } from '../printer/profile.js';
import { penTravel } from '../printer/reach.js';
import type { PrinterProfile } from '../printer/types.js';

export type GcodeCheckCode =
  /** A command the inspector calls dangerous (heating, extrusion, probing, homing unless allowed …). */
  | 'dangerous'
  /** A move outside the profile's machine limits. */
  | 'bounds'
  /** A feed rate above the profile's maximum. */
  | 'feed'
  /** A move before any feed rate was set. */
  | 'feed-unknown'
  /** A relative move along an axis whose position is not known yet. */
  | 'relative'
  /** Arcs (G2/G3): their extent is not checked. */
  | 'arc'
  /** G92 on X, Y or Z: the real position is no longer known. */
  | 'position-reset'
  /** Inches (G20). */
  | 'units'
  /** The pen goes down but the profile is not fully calibrated (or not even for a dry run). */
  | 'calibration'
  | 'empty'
  | 'too-large';

export interface GcodeCheckIssue {
  code: GcodeCheckCode;
  /** 1-based line number, where there is one. */
  line?: number;
  /** For `dangerous`: the inspector's finding; for `bounds`/`feed`: the axis and value. */
  detail?: string;
}

export interface GcodeCheck {
  ok: boolean;
  issues: GcodeCheckIssue[];
  moves: number;
  /** True if some move goes below the pen-up height: the file draws (it is not a dry run). */
  drawing: boolean;
}

/** Above this size a file is refused without parsing it. */
export const MAX_CHECKED_GCODE_BYTES = 64 * 1024 * 1024;

/** Only the absolute moves and synchronised pauses emitted by the Klipper writer.
 * Never strip parenthesised text here. Klipper and other dialects parse it differently. */
function klipperLines(text: string, p: PrinterProfile, reject: (line: number) => void) {
  const header = ['TURN_OFF_HEATERS', 'G21', 'G90'];
  let z: number | undefined;
  let positioned = false;
  let synced = false;
  const up = p.pen.zUp;
  const down = p.pen.zDown;
  for (const [i, raw] of text.split('\n').entries()) {
    if (/[\p{Cc}]/u.test(raw)) reject(i + 1);
    if (!raw || raw.startsWith(';')) continue;
    if (header.length) {
      if (raw !== header.shift()) reject(i + 1);
      continue;
    }
    const lift = /^G1 Z(-?(?:\d{1,6}|\d{1,6}\.\d{1,3})) F([1-9]\d{0,6})$/.exec(raw);
    const xy = /^G1 X-?(?:\d{1,6}|\d{1,6}\.\d{1,3}) Y-?(?:\d{1,6}|\d{1,6}\.\d{1,3}) F([1-9]\d{0,6})$/.exec(raw);
    if (lift) {
      z = Number(lift[1]);
      if (up === null || (z < up && (!positioned || down === null || z < down)) || Number(lift[2]) > Math.round(p.feeds.z * 60)) reject(i + 1);
    } else if (xy) {
      if (z === undefined || up === null || Number(xy[1]) > Math.round((z < up ? p.feeds.draw : Math.max(p.feeds.draw, p.feeds.travel)) * 60)) reject(i + 1);
      positioned = true;
    } else if (raw !== 'M400' && !(raw === 'PAUSE' && synced)) reject(i + 1);
    else if (z === undefined || up === null || z < up) reject(i + 1);
    synced = raw === 'M400';
  }
  if (!synced || !positioned || header.length) reject(1);
}

const AXES = ['X', 'Y', 'Z'] as const;
type Axis = (typeof AXES)[number];

/**
 * A strict check of a whole G-code file against a printer profile, before it is sent to that
 * printer. Positions start unknown: every move must stay inside the profile's limits, every feed
 * within its maximums, and nothing may make the position unknowable (relative moves from an
 * unknown position, arcs, G92 on X/Y/Z, inches). Commands are checked by {@link inspectGcode}.
 * InkPlot's own G-code for the same profile passes; the check exists so that a server never
 * forwards a file just because a client says it is fine.
 */
export function checkGcodeForPrinter(text: string, profile: PrinterProfile): GcodeCheck {
  const issues: GcodeCheckIssue[] = [];
  const add = (code: GcodeCheckCode, line?: number, detail?: string) => {
    if (issues.length < 50) issues.push({ code, ...(line !== undefined ? { line } : {}), ...(detail !== undefined ? { detail } : {}) });
  };
  if (text.length > MAX_CHECKED_GCODE_BYTES) {
    add('too-large');
    return { ok: false, issues, moves: 0, drawing: false };
  }
  if (profile.firmware === 'klipper') klipperLines(text, profile, (line) => add('dangerous', line, 'unknown-command'));
  let inspection;
  try {
    inspection = inspectGcode(text, { maxSegments: 0 });
  } catch {
    add('too-large');
    return { ok: false, issues, moves: 0, drawing: false };
  }
  for (const f of inspection.findings) {
    if (f.severity === 'danger' && !(f.code === 'homing' && profile.allowHoming)) add('dangerous', f.line, f.code);
  }

  const L = penTravel(profile);
  if (!L.valid) add('bounds');
  const range: Record<Axis, [number, number]> = { X: [L.xMin, L.xMax], Y: [L.yMin, L.yMax], Z: [L.zMin, L.zMax] };
  const eps = 1e-6;
  const pos: Record<Axis, number | null> = { X: null, Y: null, Z: null };
  let absolute = true;
  /** mm/s, modal like the firmware's. */
  let feed: number | null = null;
  let moves = 0;
  let lowestZ = Infinity;
  text.split(/\r?\n/).forEach((raw, idx) => {
    const lineNo = idx + 1;
    let line = stripComments(raw);
    const semi = line.indexOf(';');
    if (semi >= 0) line = line.slice(0, semi);
    line = line
      .trim()
      .toUpperCase()
      .replace(/^N\d+\s*/, '')
      .replace(/\*\d+$/, '');
    const m = /^G\s*(\d+)(?:\.\d+)?/.exec(line);
    if (!m) return;
    const g = parseInt(m[1]!, 10);
    const words = new Map<string, number>();
    for (const w of line.slice(m[0].length).matchAll(/([A-Z])\s*([+-]?\d*\.?\d+)/g)) words.set(w[1]!, parseFloat(w[2]!));
    if (g === 20) add('units', lineNo);
    else if (g === 90) absolute = true;
    else if (g === 91) absolute = false;
    else if (g === 92) {
      if (AXES.some((a) => words.has(a))) add('position-reset', lineNo);
    } else if (g === 2 || g === 3) add('arc', lineNo);
    else if (g === 0 || g === 1) {
      if (words.has('F')) feed = words.get('F')! / 60;
      if (!AXES.some((a) => words.has(a))) return;
      moves++;
      const before = { ...pos };
      for (const a of AXES) {
        if (!words.has(a)) continue;
        const v = words.get(a)!;
        if (absolute) pos[a] = v;
        else if (pos[a] === null) {
          add('relative', lineNo, a);
          continue;
        } else pos[a] = pos[a]! + v;
        const [lo, hi] = range[a];
        if (pos[a]! < lo - eps || pos[a]! > hi + eps) add('bounds', lineNo, `${a}${Math.round(pos[a]! * 1000) / 1000}`);
        if (a === 'Z') lowestZ = Math.min(lowestZ, pos[a]!);
      }
      if (feed === null) {
        add('feed-unknown', lineNo);
        return;
      }
      // How far each axis moves; null where the start is unknown.
      const d = (a: Axis) => (!words.has(a) ? 0 : before[a] !== null && pos[a] !== null ? pos[a]! - before[a]! : null);
      const [dx, dy, dz] = [d('X'), d('Y'), d('Z')];
      let xyFeed: number;
      let zFeed: number;
      if (dx === null || dy === null || dz === null) {
        // Unknown distances: assume the whole feed along every axis named.
        xyFeed = words.has('X') || words.has('Y') ? feed : 0;
        zFeed = words.has('Z') ? feed : 0;
      } else {
        const xy = Math.hypot(dx, dy);
        const len = Math.hypot(xy, dz);
        if (len === 0) return;
        xyFeed = (feed * xy) / len;
        zFeed = (feed * Math.abs(dz)) / len;
      }
      if (xyFeed > profile.maxFeeds.xy + eps) add('feed', lineNo, `XY ${Math.round(feed)}`);
      if (zFeed > profile.maxFeeds.z + eps) add('feed', lineNo, `Z ${Math.round(feed)}`);
    }
  });
  if (moves === 0) add('empty');

  // The same calibration gate as the exports: drawing needs everything, a dry run the motion data.
  const zUp = profile.pen.zUp;
  const drawing = zUp === null ? Number.isFinite(lowestZ) : lowestZ < zUp - eps;
  const cal = calibrationStatus(profile);
  if (drawing ? !cal.ready : !cal.dryRunReady) add('calibration');
  return { ok: issues.length === 0, issues, moves, drawing };
}
