// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import {
  buildJob,
  buildProgram,
  checkProgramSafety,
  exportGcode,
  exportGcodeJob,
  inspectGcode,
  SafetyError,
  sheetChangeGcode,
  sidewinderX1Template,
  validatePrinterProfile,
  ValidationError,
  type Pen,
  type PlotPath,
  type PrinterProfile,
} from '../src/index.js';

function calibrated(): PrinterProfile {
  const p = sidewinderX1Template();
  p.pen = { offsetX: 30, offsetY: 5, zDown: 1.2, zUp: 3 };
  p.paper = { originX: 40, originY: 280, xDir: 1, yDir: -1, swapAxes: false };
  p.limits = { xMin: 0, xMax: 300, yMin: 0, yMax: 300, zMin: 0.5, zMax: 50 };
  for (const s of ['home-without-pen', 'pen-contact', 'pen-clearance', 'xy-offset', 'paper-origin', 'plot-area'] as const) p.calibration[s] = { done: true };
  return p;
}

const black: Pen = { id: 'black', name: 'Black', color: '#000000', width: 0.4 };
const red: Pen = { id: 'red', name: 'Red', color: '#cc0000', width: 0.4 };
const page = { width: 148, height: 105 };

/** `n` short horizontal strokes, one below the other. */
function strokes(n: number, penId = 'black', x = 20): PlotPath[] {
  return Array.from({ length: n }, (_, i) => ({
    points: [
      [x, 10 + i * 5],
      [x + 20, 10 + i * 5],
    ],
    penId,
    sourceId: `s${i}`,
    preserveDirection: true,
    orderGroup: `s${i}`,
    role: 'ink' as const,
  }));
}

const lines = (gcode: string) => gcode.split('\n');

describe('continuing an interrupted plot', () => {
  it('leaves out the strokes before the chosen one and keeps their numbers', () => {
    const paths = strokes(5);
    const program = buildProgram(paths, [black], calibrated(), { startAt: 2 });
    expect(program.startAt).toBe(2);
    expect(program.ops.filter((o) => o.k === 'down').map((o) => (o.k === 'down' ? o.path : -1))).toEqual([2, 3, 4]);
    expect(program.ops.filter((o) => o.k === 'draw').every((o) => o.k === 'draw' && o.path >= 2)).toBe(true);
    const gcode = exportGcode(program, calibrated(), { page });
    expect(gcode).toContain('; Continues an interrupted plot');
    const numbers = lines(gcode).filter((l) => l.startsWith('; stroke '));
    expect(numbers).toEqual(['; stroke 3/5', '; stroke 4/5', '; stroke 5/5']);
    // Pen up before the first move, never homing.
    const firstMove = lines(gcode).findIndex((l) => /^G1 X/.test(l));
    expect(lines(gcode).slice(0, firstMove).some((l) => l.startsWith('G1 Z3 '))).toBe(true);
    expect(inspectGcode(gcode).findings.filter((f) => f.severity === 'danger')).toEqual([]);
  });

  it('numbers every stroke of a full plot', () => {
    const gcode = exportGcode(buildProgram(strokes(3), [black], calibrated()), calibrated(), { page });
    expect(lines(gcode).filter((l) => l.startsWith('; stroke '))).toEqual(['; stroke 1/3', '; stroke 2/3', '; stroke 3/3']);
    expect(gcode).not.toContain('interrupted');
  });

  it('asks for the first pen again when the rest still needs several pens', () => {
    const paths = [...strokes(2, 'black'), ...strokes(2, 'red', 60)];
    expect(buildProgram(paths, [black, red], calibrated(), { startAt: 1 }).ops.find((o) => o.k === 'tool')).toMatchObject({ penId: 'black' });
    // Only red is left: no change is asked for, the red pen is in the holder.
    expect(buildProgram(paths, [black, red], calibrated(), { startAt: 3 }).ops.some((o) => o.k === 'tool')).toBe(false);
    // Past the end: nothing to plot, and the checks say so.
    const empty = buildProgram(paths, [black, red], calibrated(), { startAt: 99 });
    expect(empty.ops.some((o) => o.k === 'down')).toBe(false);
    expect(checkProgramSafety(empty, calibrated(), { page }).issues.some((i) => i.code === 'empty')).toBe(true);
  });
});

describe('multi-sheet jobs', () => {
  it('carries the pen in the holder from sheet to sheet', () => {
    const one = buildJob(
      [
        { paths: strokes(2), pens: [black], pageIndex: 0 },
        { paths: strokes(2), pens: [black], pageIndex: 1 },
      ],
      calibrated(),
    );
    expect(one.flatMap((p) => p.ops).some((o) => o.k === 'tool')).toBe(false);

    const two = buildJob(
      [
        { paths: strokes(2, 'black'), pens: [black], pageIndex: 0 },
        { paths: strokes(2, 'red'), pens: [red], pageIndex: 1 },
        { paths: strokes(1, 'red'), pens: [red], pageIndex: 2 },
      ],
      calibrated(),
    );
    const tools = two.map((p) => p.ops.filter((o) => o.k === 'tool').map((o) => (o.k === 'tool' ? o.penId : '')));
    expect(tools).toEqual([['black'], ['red'], []]);
  });

  it('parks and waits for a new sheet between sheets, in one file', () => {
    const profile = calibrated();
    const programs = buildJob(
      [
        { paths: strokes(2), pens: [black], pageIndex: 0 },
        { paths: strokes(3), pens: [black], pageIndex: 1 },
      ],
      profile,
    );
    const gcode = exportGcodeJob(
      programs.map((program, i) => ({ program, ctx: { page }, label: `Page ${i + 1}` })),
      profile,
      { documentName: 'Cards' },
    );
    const l = lines(gcode);
    expect(l.filter((x) => x === 'G21')).toHaveLength(1);
    expect(l.filter((x) => x.startsWith('M84'))).toHaveLength(1);
    const wait = l.indexOf('M0 Insert sheet 2 and press the knob');
    expect(wait).toBeGreaterThan(0);
    // Pen lifted clear and the head parked before the wait; back at pen-up height after it.
    expect(l.slice(wait - 6, wait)).toEqual(expect.arrayContaining(['G1 Z8 F300', 'G1 X10 Y290 F3600', 'M400', 'M117 Insert sheet 2']));
    expect(l[wait + 1]).toBe('G1 Z3 F300');
    // The second sheet's strokes come after the wait and are numbered from 1 again.
    expect(l.slice(wait).filter((x) => x.startsWith('; stroke '))).toEqual(['; stroke 1/3', '; stroke 2/3', '; stroke 3/3']);
    expect(gcode).toContain('; Sheets: 2.');
    expect(inspectGcode(gcode).findings.filter((f) => f.severity === 'danger')).toEqual([]);
  });

  it('blocks the whole file when one sheet fails, and says which', () => {
    const profile = calibrated();
    const programs = buildJob(
      [
        { paths: strokes(1), pens: [black], pageIndex: 0 },
        { paths: strokes(1, 'black', 400), pens: [black], pageIndex: 1 },
      ],
      profile,
    );
    try {
      exportGcodeJob(programs.map((program) => ({ program, ctx: { page } })), profile);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(SafetyError);
      expect((e as SafetyError).sheet).toBe(1);
    }
  });

  it('refuses sheets built with different settings', () => {
    const profile = calibrated();
    const a = buildProgram(strokes(1), [black], profile);
    const b = buildProgram(strokes(1), [black], profile, { dryRun: true });
    expect(() => exportGcodeJob([{ program: a, ctx: { page } }, { program: b, ctx: { page } }], profile)).toThrow(/same printer settings/);
  });

  it('checks the sheet-change G-code like the other blocks', () => {
    const profile = calibrated();
    expect(sheetChangeGcode(profile)).toContain('M0');
    profile.gcode.sheetChange = 'M104 S200\nM0 next sheet';
    const report = checkProgramSafety(buildProgram(strokes(1), [black], profile), profile, { page });
    expect(report.ok).toBe(false);
    expect(report.issues.find((i) => i.code === 'gcode-danger')?.params?.block).toBe('sheetChange');
  });

  it('validates the sheet-change block and accepts profiles without one', () => {
    const p = calibrated();
    const { sheetChange: _, ...gcode } = p.gcode;
    expect(() => validatePrinterProfile({ ...p, gcode })).not.toThrow();
    expect(sheetChangeGcode({ ...p, gcode })).toContain('Insert sheet {sheet}');
    expect(() => validatePrinterProfile({ ...p, gcode: { ...p.gcode, sheetChange: 'x'.repeat(6000) } })).toThrow(ValidationError);
  });
});

describe('text from documents in G-code', () => {
  it('never lets a name start a new line', () => {
    const profile = calibrated();
    const program = buildProgram([...strokes(1, 'black'), ...strokes(1, 'red', 60)], [{ ...black, name: 'Fine\nG1 X999 Y999' }, red], profile);
    const gcode = exportGcode(program, profile, { page }, { documentName: 'Letter\nG1 X999 Y999', pageLabel: 'One\rG28' });
    expect(gcode).toContain('M117 Insert pen: Fine G1 X999 Y999');
    expect(lines(gcode).some((l) => /^G1 X999|^G28/.test(l))).toBe(false);
    expect(gcode).toContain('; Document: Letter G1 X999 Y999 — One G28');
  });
});
