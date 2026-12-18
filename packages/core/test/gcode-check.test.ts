// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { buildJob, buildProgram, checkGcodeForPrinter, exportGcode, exportGcodeJob, sheetAhead, sidewinderX1Template, strokeAt, strokeMarks, utf8Length, type PlotPath, type PrinterProfile } from '../src/index.js';

function calibrated(): PrinterProfile {
  const p = sidewinderX1Template();
  p.pen = { offsetX: 30, offsetY: 5, zDown: 1.2, zUp: 3 };
  p.paper = { originX: 40, originY: 280, xDir: 1, yDir: -1, swapAxes: false };
  p.limits = { xMin: 0, xMax: 300, yMin: 0, yMax: 300, zMin: 0.5, zMax: 50 };
  for (const s of ['home-without-pen', 'pen-contact', 'pen-clearance', 'xy-offset', 'paper-origin', 'plot-area'] as const) p.calibration[s] = { done: true };
  return p;
}

const path: PlotPath = { points: [[20, 20], [60, 30], [40, 70]], penId: 'p', sourceId: 's', preserveDirection: true, orderGroup: 's', role: 'ink' };
const pen = { id: 'p', name: 'Black', color: '#000000', width: 0.4 };
const page = { width: 148, height: 105 };
const codes = (text: string, p = calibrated()) => checkGcodeForPrinter(text, p).issues.map((i) => i.code);

describe('checking a G-code file against a printer profile', () => {
  it("passes InkPlot's own plots and dry runs", () => {
    const p = calibrated();
    const plot = checkGcodeForPrinter(exportGcode(buildProgram([path], [pen], p), p, { page }), p);
    expect(plot).toMatchObject({ ok: true, issues: [], drawing: true });
    expect(plot.moves).toBeGreaterThan(3);
    const dry = checkGcodeForPrinter(exportGcode(buildProgram([path], [pen], p, { dryRun: true }), p, { page }), p);
    expect(dry).toMatchObject({ ok: true, drawing: false });
  });

  it('gates on calibration like the exports do', () => {
    const p = calibrated();
    const plot = exportGcode(buildProgram([path], [pen], p), p, { page });
    const dry = exportGcode(buildProgram([path], [pen], p, { dryRun: true }), p, { page });
    const noContact = { ...p, calibration: { ...p.calibration, 'pen-contact': undefined } };
    expect(codes(plot, noContact)).toContain('calibration');
    expect(codes(dry, noContact)).not.toContain('calibration');
    expect(codes(dry, { ...p, calibration: {} })).toContain('calibration');
  });

  it('finds moves outside the limits and feeds above the maximum', () => {
    expect(codes('G90\nG1 Z5 F300\nG1 X10 Y10 F3000\nG1 X301 Y10 F3000')).toEqual(['bounds']);
    expect(codes('G90\nG1 Z0.2 F300')).toEqual(expect.arrayContaining(['bounds']));
    expect(checkGcodeForPrinter('G90\nG1 X10 Y10 F3000\nG1 X20 Y10 F12000', calibrated()).issues).toEqual([{ code: 'feed', line: 3, detail: 'XY 200' }]);
    expect(codes('G90\nG1 Z5 F3000\nG1 X10 Y10 F3000')).toEqual(['feed']);
    expect(codes('G90\nG1 X10 Y10')).toEqual(['feed-unknown']);
  });

  it('refuses what would make the position unknowable', () => {
    expect(codes('G91\nG1 Z5 F300')).toEqual(['relative']);
    // Relative moves from a known position can be followed.
    expect(codes('G90\nG1 Z5 F300\nG91\nG1 Z2\nG90\nG1 X10 Y10 F3000')).toEqual([]);
    expect(codes('G90\nG92 X0 Y0\nG1 X10 Y10 F3000')).toEqual(['position-reset']);
    expect(codes('G90\nG92 E0\nG1 X10 Y10 F3000')).toEqual([]);
    expect(codes('G90\nG1 X10 Y10 F3000\nG2 X20 Y10 I5 J0')).toEqual(['arc']);
    expect(codes('G20\nG90\nG1 X1 Y1 F100')).toEqual(['units']);
  });

  it('refuses dangerous commands, except homing where the profile allows it', () => {
    expect(checkGcodeForPrinter('M104 S200\nG90\nG1 X10 Y10 F3000', calibrated()).issues).toEqual([{ code: 'dangerous', line: 1, detail: 'heating' }]);
    expect(codes('G1 X10 Y10 E2 F3000')).toEqual(['dangerous']);
    expect(codes('G28\nG90\nG1 X10 Y10 F3000')).toEqual(['dangerous']);
    expect(codes('G28\nG90\nG1 X10 Y10 F3000', { ...calibrated(), allowHoming: true })).toEqual([]);
    expect(codes('; nothing but a comment')).toEqual(['empty']);
  });
});

describe('finding the stroke at a file position', () => {
  it('counts UTF-8 bytes like the printer does', () => {
    for (const s of ['abc', 'Größe', 'はがき', 'a😀b', '\ud800x']) expect(utf8Length(s)).toBe(new TextEncoder().encode(s).length);
  });

  it('maps byte positions to sheets and strokes of a job', () => {
    const p = calibrated();
    const second: PlotPath = { ...path, points: [[30, 40], [50, 40]] };
    const sheets = buildJob(
      [
        { paths: [path, second], pens: [pen], pageIndex: 0, startAt: 1 },
        { paths: [path], pens: [pen], pageIndex: 1 },
      ],
      p,
      {},
    ).map((program, i) => ({ program, ctx: { page }, label: `Seite ${i + 1} – Größe` }));
    const text = exportGcodeJob(sheets, p, { documentName: 'Brief – はがき' });
    const marks = strokeMarks(text);
    expect(marks.map((m) => [m.sheet, m.stroke, m.total])).toEqual([
      [1, 2, 2],
      [2, 1, 1],
    ]);
    const bytes = new TextEncoder().encode(text);
    for (const m of marks) expect(new TextDecoder().decode(bytes.slice(m.offset, m.offset + 9))).toBe('; stroke ');
    expect(strokeAt(marks, 0)).toBeNull();
    expect(strokeAt(marks, marks[0]!.offset)).toBe(marks[0]);
    expect(strokeAt(marks, marks[1]!.offset - 1)).toBe(marks[0]);
    expect(strokeAt(marks, bytes.length)).toBe(marks[1]);
    expect(strokeAt([], 100)).toBeNull();
    // Between the sheets, where the file waits for sheet 2 (after its pause command).
    const pause = new TextDecoder().decode(bytes).indexOf('M0 Insert sheet 2');
    expect(pause).toBeGreaterThan(marks[0]!.offset);
    expect(sheetAhead(marks, new TextEncoder().encode(text.slice(0, pause)).length)).toBe(2);
    expect(sheetAhead(marks, marks[0]!.offset)).toBe(2);
    expect(sheetAhead(marks, marks[1]!.offset)).toBeNull();
    expect(sheetAhead(marks, 0)).toBeNull();
  });
});
