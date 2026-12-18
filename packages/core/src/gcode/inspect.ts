// SPDX-License-Identifier: AGPL-3.0-only
import { emptyBounds, extendBounds, isEmptyBounds, type Bounds } from '../geometry/index.js';

// Strip non-nested parenthesis comments in a single pass. Preserve unmatched text
// and line boundaries exactly as the previous lazy dot expression did.
export function stripComments(line: string): string {
  if (!line.includes('(')) return line;
  let start = 0;
  let open = -1;
  const kept: string[] = [];
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '(' && open < 0) open = i;
    else if (ch === ')' && open >= 0) {
      kept.push(line.slice(start, open));
      start = i + 1;
      open = -1;
    } else if (ch === '\r' || ch === '\n' || ch === '\u2028' || ch === '\u2029') open = -1;
  }
  return kept.join('') + line.slice(start);
}

export type GcodeFindingCode =
  | 'heating'
  | 'extrusion'
  | 'homing'
  | 'probing'
  | 'filament-change'
  | 'tool-select'
  | 'spindle-laser'
  | 'unknown-command'
  | 'relative-mode'
  | 'parse-error'
  | 'firmware-settings';

export interface GcodeFinding {
  line: number;
  code: GcodeFindingCode;
  severity: 'danger' | 'warning' | 'info';
  text: string;
}

export interface GcodeInspection {
  lines: number;
  moves: number;
  /** XY bounds of all positions reached (absolute, assumes start at 0,0,0 if relative moves precede any absolute move). */
  xyBounds: Bounds | null;
  zRange: [number, number] | null;
  maxFeed: number | null;
  findings: GcodeFinding[];
  /** Toolpath for visualisation: polylines of moves with Z at/below the lowest Z seen ("draw") vs others. */
  segments: { x0: number; y0: number; z0: number; x1: number; y1: number; z1: number }[];
}

const HEATING = new Set(['M104', 'M109', 'M140', 'M190', 'M141', 'M191', 'M303', 'M306']);
const SAFE_KNOWN = new Set([
  'G0', 'G1', 'G4', 'G20', 'G21', 'G90', 'G91', 'G92', 'G17', 'G94', 'M0', 'M1', 'M2', 'M30', 'M17', 'M18', 'M84',
  'M82', 'M83', 'M105', 'M106', 'M107', 'M114', 'M117', 'M118', 'M400', 'M73', 'M201', 'M203', 'M204', 'M205',
  'M220', 'M221', 'M300', 'M75', 'M76', 'M77', 'G28', 'G29', 'M600', 'M3', 'M4', 'M5', 'M500', 'M501', 'M502', 'M503',
  'M120', 'M121', 'M211', 'G2', 'G3', 'M8', 'M9',
]);
const KLIPPER_MACRO = /^[A-Z_][A-Z0-9_]*(\s|$)/;

export interface InspectOptions {
  maxLines?: number;
  /** Keep at most this many segments for visualisation. */
  maxSegments?: number;
}

/**
 * Statically inspect G-code without executing anything. Used for generated start/end blocks and for
 * user-imported G-code files. Flags heating, extrusion, homing, probing and other risky commands.
 */
export function inspectGcode(text: string, opts: InspectOptions = {}): GcodeInspection {
  const maxLines = opts.maxLines ?? 2_000_000;
  const maxSegments = opts.maxSegments ?? 500_000;
  const raw = text.split(/\r?\n/);
  if (raw.length > maxLines) throw new Error(`G-code too large (${raw.length} lines)`);
  const findings: GcodeFinding[] = [];
  const add = (line: number, code: GcodeFindingCode, severity: GcodeFinding['severity'], t: string) => {
    if (findings.length < 5000) findings.push({ line, code, severity, text: t.slice(0, 200) });
  };
  let abs = true;
  let x = 0;
  let y = 0;
  let z = 0;
  const xy = emptyBounds();
  let zMin = Infinity;
  let zMax = -Infinity;
  let maxFeed: number | null = null;
  let moves = 0;
  const segments: GcodeInspection['segments'] = [];
  raw.forEach((rawLine, idx) => {
    const lineNo = idx + 1;
    let line = stripComments(rawLine);
    const semi = line.indexOf(';');
    if (semi >= 0) line = line.slice(0, semi);
    line = line.trim().toUpperCase();
    if (!line) return;
    line = line.replace(/^N\d+\s*/, '').replace(/\*\d+$/, '');
    const m = /^([GMT])\s*(\d+(?:\.\d+)?)/.exec(line);
    if (!m) {
      if (KLIPPER_MACRO.test(line)) {
        const name = line.split(/\s/)[0]!;
        if (line === 'TURN_OFF_HEATERS') return;
        if (/HEAT|TEMP|EXTRUD|PRINT_START|START_PRINT/.test(name)) add(lineNo, 'heating', 'danger', rawLine);
        else if (/HOME|G28/.test(name)) add(lineNo, 'homing', 'danger', rawLine);
        else if (!['PAUSE', 'RESUME', 'CANCEL_PRINT'].includes(name)) add(lineNo, 'unknown-command', 'warning', rawLine);
      } else add(lineNo, 'parse-error', 'warning', rawLine);
      return;
    }
    const cmd = `${m[1]}${parseInt(m[2]!, 10)}`;
    const words = new Map<string, number>();
    for (const w of line.slice(m[0].length).matchAll(/([A-Z])\s*([+-]?\d*\.?\d+)/g)) words.set(w[1]!, parseFloat(w[2]!));
    if (m[1] === 'T') {
      add(lineNo, 'tool-select', 'warning', rawLine);
      return;
    }
    if (HEATING.has(cmd)) add(lineNo, 'heating', 'danger', rawLine);
    else if (cmd === 'G28') add(lineNo, 'homing', 'danger', rawLine);
    else if (cmd === 'G29' || cmd === 'G30' || cmd === 'G38') add(lineNo, 'probing', 'danger', rawLine);
    else if (cmd === 'M600' || cmd === 'M701' || cmd === 'M702') add(lineNo, 'filament-change', 'danger', rawLine);
    else if (cmd === 'M3' || cmd === 'M4') add(lineNo, 'spindle-laser', 'warning', rawLine);
    else if (cmd === 'M500' || cmd === 'M502' || cmd === 'M211') add(lineNo, 'firmware-settings', 'warning', rawLine);
    else if (!SAFE_KNOWN.has(cmd)) add(lineNo, 'unknown-command', 'warning', rawLine);
    if (cmd === 'G90') abs = true;
    if (cmd === 'G91') {
      abs = false;
      add(lineNo, 'relative-mode', 'info', rawLine);
    }
    if (cmd === 'G92') {
      if (words.has('X')) x = words.get('X')!;
      if (words.has('Y')) y = words.get('Y')!;
      if (words.has('Z')) z = words.get('Z')!;
    }
    if (cmd === 'G0' || cmd === 'G1' || cmd === 'G2' || cmd === 'G3') {
      if (words.has('E')) add(lineNo, 'extrusion', 'danger', rawLine);
      if (words.has('F')) maxFeed = Math.max(maxFeed ?? 0, words.get('F')!);
      const nx = words.has('X') ? (abs ? words.get('X')! : x + words.get('X')!) : x;
      const ny = words.has('Y') ? (abs ? words.get('Y')! : y + words.get('Y')!) : y;
      const nz = words.has('Z') ? (abs ? words.get('Z')! : z + words.get('Z')!) : z;
      if (words.has('X') || words.has('Y') || words.has('Z')) {
        moves++;
        if (segments.length < maxSegments) segments.push({ x0: x, y0: y, z0: z, x1: nx, y1: ny, z1: nz });
        extendBounds(xy, [nx, ny]);
        zMin = Math.min(zMin, nz);
        zMax = Math.max(zMax, nz);
      }
      x = nx;
      y = ny;
      z = nz;
    }
  });
  return {
    lines: raw.length,
    moves,
    xyBounds: isEmptyBounds(xy) ? null : xy,
    zRange: Number.isFinite(zMin) ? [zMin, zMax] : null,
    maxFeed,
    findings,
    segments,
  };
}
