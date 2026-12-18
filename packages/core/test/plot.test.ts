// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import {
  buildProgram,
  calibrationStatus,
  CalibrationRequiredError,
  checkProgramSafety,
  checkGcodeForPrinter,
  penStops,
  collectPlotPaths,
  createDocument,
  exportGcode,
  exportPlotSvg,
  hatchPolygons,
  identityTransform,
  inspectGcode,
  machineToPage,
  NO_RESOURCES,
  optimizePaths,
  pageToMachine,
  placementFromProfile,
  SAFETY_MESSAGES,
  SafetyError,
  sidewinderX1Template,
  simulate,
  validateDocument,
  validatePrinterProfile,
  ValidationError,
  paperAdjustment,
  validatePaperTypes,
  type InkDocument,
  type PaperType,
  type PlotPath,
  type PrinterProfile,
} from '../src/index.js';

function calibrated(): PrinterProfile {
  const p = sidewinderX1Template();
  p.id = 'printer_test';
  p.pen = { offsetX: 30, offsetY: 5, zDown: 1.2, zUp: 3 };
  p.paper = { originX: 40, originY: 280, xDir: 1, yDir: -1, swapAxes: false };
  p.limits = { xMin: 0, xMax: 300, yMin: 0, yMax: 300, zMin: 0.5, zMax: 50 };
  for (const s of ['home-without-pen', 'pen-contact', 'pen-clearance', 'xy-offset', 'paper-origin', 'plot-area'] as const) p.calibration[s] = { done: true };
  return p;
}

function docWithShapes(): InkDocument {
  const doc = createDocument('Test');
  const layer = doc.pages[0]!.layers[0]!;
  layer.objects.push(
    { id: 'rect1', type: 'rect', transform: identityTransform(20, 20), width: 30, height: 20 },
    { id: 'line1', type: 'line', transform: identityTransform(100, 100), x2: 50, y2: 0 },
    {
      id: 'ink1',
      type: 'ink',
      transform: identityTransform(60, 60),
      strokes: [{ points: [[0, 0], [5, 5]] }, { points: [[10, 0], [2, 8]] }, { points: [[1, 1], [0, 0]] }],
    },
  );
  return doc;
}

describe('document validation', () => {
  it('accepts a valid document', () => {
    expect(validateDocument(JSON.parse(JSON.stringify(docWithShapes())))).toBeTruthy();
  });
  it('rejects bad ids, unknown pens, bad paths and data URLs', () => {
    const d = JSON.parse(JSON.stringify(docWithShapes()));
    d.pages[0].layers[0].objects.push({ id: '../x', type: 'path', transform: identityTransform(), d: 'L1 2' });
    d.pages[0].layers[0].objects.push({ id: 'img', type: 'image', transform: identityTransform(), href: 'javascript:alert(1)', width: 1, height: 1 });
    d.pages[0].layers[0].objects.push({ id: 'p2', type: 'line', transform: identityTransform(), x2: 1, y2: 1, penId: 'nope' });
    try {
      validateDocument(d);
      expect.unreachable();
    } catch (e) {
      const msg = (e as ValidationError).issues.join('\n');
      expect(msg).toMatch(/invalid id/);
      expect(msg).toMatch(/Path data must start with M/);
      expect(msg).toMatch(/PNG\/JPEG data URLs/);
      expect(msg).toMatch(/unknown pen/);
    }
  });
});

describe('plot path collection', () => {
  it('collects visible objects in page mm and skips hidden layers/objects', () => {
    const doc = docWithShapes();
    const r = collectPlotPaths(doc, 0, NO_RESOURCES);
    const rect = r.paths.find((p) => p.sourceId === 'rect1')!;
    expect(rect.points[0]).toEqual([20, 20]);
    expect(r.paths.filter((p) => p.sourceId === 'ink1')).toHaveLength(3);
    doc.pages[0]!.layers[0]!.objects[0]!.hidden = true;
    expect(collectPlotPaths(doc, 0, NO_RESOURCES).paths.some((p) => p.sourceId === 'rect1')).toBe(false);
    doc.pages[0]!.layers[0]!.visible = false;
    expect(collectPlotPaths(doc, 0, NO_RESOURCES).paths).toHaveLength(0);
  });

  it('hatches filled shapes inside the outline', () => {
    const lines = hatchPolygons([[[0, 0], [10, 0], [10, 10], [0, 10]]], 1, 0);
    expect(lines).toHaveLength(10);
    for (const l of lines) for (const p of l) expect(p[0]).toBeGreaterThanOrEqual(-1e-9);
    // even-odd: a hole is not hatched
    const holed = hatchPolygons([[[0, 0], [10, 0], [10, 10], [0, 10]], [[3, 3], [7, 3], [7, 7], [3, 7]]], 1, 0);
    expect(holed.length).toBeGreaterThan(10);
  });
});

describe('path optimisation', () => {
  const mk = (id: string, pts: [number, number][], hw = false, group = id): PlotPath => ({
    points: pts,
    penId: 'pen',
    sourceId: id,
    preserveDirection: hw,
    orderGroup: group,
    role: hw ? 'ink' : 'outline',
  });

  it('never reverses or reorders handwriting strokes within an object', () => {
    const strokes = [mk('w', [[50, 0], [51, 1]], true, 'w'), mk('w', [[0, 0], [1, 1]], true, 'w'), mk('w', [[100, 0], [99, 1]], true, 'w')];
    const r = optimizePaths([mk('far', [[200, 200], [201, 201]]), ...strokes], { start: [0, 0] });
    const hw = r.paths.filter((p) => p.sourceId === 'w');
    expect(hw.map((p) => p.points)).toEqual(strokes.map((p) => p.points));
  });

  it('reorders and reverses free paths to reduce travel', () => {
    const input = [mk('a', [[100, 0], [110, 0]]), mk('b', [[0, 0], [10, 0]]), mk('c', [[60, 0], [20, 0]])];
    const r = optimizePaths(input, { start: [0, 0] });
    expect(r.paths.map((p) => p.sourceId)).toEqual(['b', 'c', 'a']);
    expect(r.paths[1]!.points[0]).toEqual([20, 0]); // c reversed
    expect(r.travelAfter).toBeLessThan(r.travelBefore);
  });

  it('removes duplicate free paths (also reversed duplicates) but keeps handwriting', () => {
    const r = optimizePaths([mk('a', [[0, 0], [1, 1]]), mk('b', [[1, 1], [0, 0]]), mk('h', [[0, 0], [1, 1]], true), mk('h2', [[0, 0], [1, 1]], true)]);
    expect(r.removedDuplicates).toBe(1);
    expect(r.paths).toHaveLength(3);
  });

  it('groups by pen in the given order', () => {
    const a = { ...mk('a', [[0, 0], [1, 0]]), penId: 'red' };
    const b = { ...mk('b', [[2, 0], [3, 0]]), penId: 'black' };
    const r = optimizePaths([a, b], { penOrder: ['black'] });
    expect(r.paths.map((p) => p.penId)).toEqual(['black', 'red']);
  });
});

describe('machine placement', () => {
  it('maps page mm to nozzle coordinates and back', () => {
    const pl = placementFromProfile(calibrated());
    const m = pageToMachine(pl, [10, 20]);
    expect(m).toEqual([40 + 10 - 30, 280 - 20 - 5]);
    expect(machineToPage(pl, m)).toEqual([10, 20]);
    const swapped = { ...pl, swapAxes: true };
    expect(machineToPage(swapped, pageToMachine(swapped, [10, 20]))).toEqual([10, 20]);
  });

  it('refuses to place without calibration data', () => {
    expect(() => placementFromProfile(sidewinderX1Template())).toThrow(CalibrationRequiredError);
  });
});

describe('program, simulation and G-code', () => {
  const doc = docWithShapes();
  const { paths, pens } = collectPlotPaths(doc, 0, NO_RESOURCES);
  const page = doc.pages[0]!;

  it('simulation uses the same geometry as the program', () => {
    const prog = buildProgram(paths, pens, null, { preview: true });
    const sim = simulate(prog);
    const drawn = paths.reduce((s, p) => s + p.points.slice(1).reduce((t, q, i) => t + Math.hypot(q[0] - p.points[i]![0], q[1] - p.points[i]![1]), 0), 0);
    expect(sim.stats.drawDistance).toBeCloseTo(drawn, 6);
    expect(sim.stats.strokes).toBe(paths.length);
    expect(sim.stats.penLifts).toBe(paths.length);
    expect(sim.stats.estimatedSeconds).toBeGreaterThan(drawn / 30);
  });

  it('blocks export when calibration is missing', () => {
    const p = sidewinderX1Template();
    expect(calibrationStatus(p).ready).toBe(false);
    expect(() => buildProgram(paths, pens, p)).toThrow(CalibrationRequiredError);
  });

  it('exports G-code without heating, extrusion or homing', () => {
    const p = calibrated();
    const prog = buildProgram(paths, pens, p);
    const g = exportGcode(prog, p, { page }, { date: new Date(0) });
    expect(g).not.toMatch(/^\s*(M104|M109|M140|M190|G28|G29)/m);
    expect(g).not.toMatch(/\bE[-\d.]/);
    const insp = inspectGcode(g);
    expect(insp.findings.filter((f) => f.severity === 'danger')).toEqual([]);
    expect(insp.zRange![0]).toBeCloseTo(1.2);
    // First motion after the header raises the pen.
    const firstMove = g.split('\n').find((l) => /^G1 /.test(l));
    expect(firstMove).toMatch(/^G1 Z3 /);
  });

  it('dry run never lowers the pen', () => {
    const p = calibrated();
    const prog = buildProgram(paths, pens, p, { dryRun: true });
    const g = exportGcode(prog, p, { page });
    const zs = inspectGcode(g).zRange!;
    expect(zs[0]).toBeGreaterThanOrEqual(3);
  });

  it('rejects out-of-bounds moves, unsafe Z and dangerous start G-code', () => {
    const p = calibrated();
    p.limits.xMax = 50;
    const prog = buildProgram(paths, pens, p);
    const r = checkProgramSafety(prog, p, { page });
    expect(r.ok).toBe(false);
    expect(r.issues.map((i) => i.code)).toContain('machine-bounds');
    expect(() => exportGcode(prog, p, { page })).toThrow(SafetyError);

    const q = calibrated();
    q.gcode.start = 'M104 S200\nG28';
    q.pen.zDown = 0.1; // below zMin
    const r2 = checkProgramSafety(buildProgram(paths, pens, q), q, { page });
    const codes = r2.issues.map((i) => i.code);
    expect(codes).toContain('gcode-danger');
    expect(codes).toContain('z-range');
  });

  it('keys every safety message so that interfaces can translate it', () => {
    const q = calibrated();
    q.gcode.start = 'M104 S200';
    q.pen.zDown = 0.1;
    const r = checkProgramSafety(buildProgram(paths, pens, q), q, { page });
    const heating = r.issues.find((i) => i.key === 'gcode-danger')!;
    expect(heating).toMatchObject({ code: 'gcode-danger', params: { block: 'start', line: 1, finding: 'heating', text: 'M104 S200' }, message: 'start G-code line 1: heating (M104 S200)' });
    const z = r.issues.find((i) => i.key === 'z-range.down')!;
    expect(z.params).toEqual({ z: 0.1, min: q.limits.zMin, max: q.limits.zMax });
    expect(z.message).toBe(`Pen-down Z 0.1 is outside the allowed range ${q.limits.zMin}–${q.limits.zMax}`);
    for (const i of r.issues) {
      expect(SAFETY_MESSAGES[i.key]).toBeTruthy();
      expect(i.message).not.toMatch(/\{\w+\}/);
    }

    const blank = calibrated();
    blank.pen.zDown = null;
    blank.calibration = {};
    const c = checkProgramSafety(buildProgram(paths, pens, blank, { dryRun: true }), blank, { page }).issues.find((i) => i.key === 'calibration-incomplete')!;
    expect(c.missing!.values).toEqual([]);
    expect(c.missing!.steps.length).toBeGreaterThan(0);
    expect(c.message).toBe(`Calibration incomplete: ${c.missing!.steps.join(', ')}`);
  });

  it('flags drawing outside the paper', () => {
    const d2 = docWithShapes();
    d2.pages[0]!.layers[0]!.objects.push({ id: 'off', type: 'line', transform: identityTransform(200, 10), x2: 30, y2: 0 });
    const c = collectPlotPaths(d2, 0, NO_RESOURCES);
    const p = calibrated();
    p.limits.xMax = 400;
    const r = checkProgramSafety(buildProgram(c.paths, c.pens, p), p, { page: d2.pages[0]! });
    expect(r.issues.find((i) => i.code === 'paper-bounds')).toBeTruthy();
  });

  it('inserts pen changes between pens', () => {
    const d2 = docWithShapes();
    d2.pens.push({ id: 'pen_red', name: 'Red', color: '#ff0000', width: 0.4 });
    d2.pages[0]!.layers[0]!.objects[1]!.penId = 'pen_red';
    const c = collectPlotPaths(d2, 0, NO_RESOURCES);
    const opt = optimizePaths(c.paths);
    const prog = buildProgram(opt.paths, c.pens, calibrated());
    expect(simulate(prog).stats.penChanges).toBe(2);
    expect(exportGcode(prog, calibrated(), { page: d2.pages[0]! })).toMatch(/M0 Insert pen Red/);
    const p = calibrated();
    p.firmware = 'klipper';
    p.gcode.end = 'END_PRINT';
    const text = exportGcode(prog, p, { page: d2.pages[0]! }, { documentName: '色' });
    expect(checkGcodeForPrinter(text, p).ok).toBe(true);
    expect(text).not.toMatch(/END_PRINT|M84|M0 /);
    const stops = penStops(text);
    expect(stops).toHaveLength(2);
    expect(stops.map(s => s.pen)).toContain('Red #ff0000');
    for (const stop of stops) expect(Buffer.from(text).subarray(stop.start, stop.end).toString()).toBe('PAUSE\n');
  });

  it('exports plotter SVG with single-line paths in mm', () => {
    const svg = exportPlotSvg(paths, pens, page);
    expect(svg).toMatch(/width="210mm" height="297mm"/);
    expect(svg).toMatch(/fill="none"/);
  });
});

describe('printer profiles', () => {
  it('Sidewinder template validates and requires calibration', () => {
    const p = validatePrinterProfile(JSON.parse(JSON.stringify(sidewinderX1Template())));
    expect(p.bed).toEqual({ width: 300, height: 300 });
    expect(p.feeds).toEqual({ draw: 30, travel: 60, z: 5 });
    expect(p.allowHoming).toBe(false);
    const s = calibrationStatus(p);
    expect(s.ready).toBe(false);
    expect(s.missingValues).toEqual(['pen.offset', 'pen.zDown', 'pen.zUp', 'paper.origin']);
  });
  it('rejects inverted limits', () => {
    const p = sidewinderX1Template();
    p.limits.xMin = 400;
    expect(() => validatePrinterProfile(p)).toThrow(/xMin must be < xMax/);
  });
});

describe('G-code inspection', () => {
  it('keeps safety findings across multiple comments and unfinished lines', () => {
    const r = inspectGcode('(note) M104 (heater) S210' + '('.repeat(5000));
    expect(r.findings.some(f => f.code === 'heating' && f.severity === 'danger')).toBe(true);
  });
  it('flags dangerous commands and tracks bounds in absolute and relative mode', () => {
    const r = inspectGcode('G28\nM104 S210 ; heat\nG1 X10 Y10 E5\nG91\nG1 X5\nT1\nM600\nG90\nG1 Z2 F600');
    const codes = r.findings.map((f) => f.code);
    expect(codes).toEqual(expect.arrayContaining(['homing', 'heating', 'extrusion', 'relative-mode', 'tool-select', 'filament-change']));
    expect(r.xyBounds).toEqual({ minX: 10, minY: 10, maxX: 15, maxY: 10 });
    expect(r.maxFeed).toBe(600);
  });
  it('flags Klipper heating macros', () => {
    expect(inspectGcode('PRINT_START BED=60').findings[0]!.code).toBe('heating');
  });
});

describe('collectPlotPaths with groups', () => {
  it('keeps each group child on its own pen and applies the group transform', () => {
    const doc = createDocument('g');
    doc.pens.push({ id: 'red', name: 'Red', color: '#ff0000', width: 0.4 });
    doc.pages[0]!.layers[0]!.objects.push({
      id: 'grp',
      type: 'group',
      transform: identityTransform(10, 20),
      children: [
        { id: 'a', type: 'line', transform: identityTransform(0, 0), x2: 5, y2: 0 },
        { id: 'b', type: 'line', transform: identityTransform(0, 5), x2: 5, y2: 0, penId: 'red' },
      ],
    });
    const { paths, pens } = collectPlotPaths(doc, 0, NO_RESOURCES);
    expect(paths.map((p) => p.penId)).toEqual([doc.pens[0]!.id, 'red']);
    expect(pens.map((p) => p.id).sort()).toEqual([doc.pens[0]!.id, 'red'].sort());
    expect(paths[1]!.points[0]).toEqual([10, 25]);
  });
});

describe('paper types', () => {
  const doc = docWithShapes();
  const { paths, pens } = collectPlotPaths(doc, 0, NO_RESOURCES);
  const page = doc.pages[0]!;
  const card: PaperType = { id: 'paper_card', name: 'Card 300 g/m²', thickness: 0.35, drawSpeed: 15 };

  it('raises the pen by the extra thickness and never lowers it', () => {
    const p = calibrated(); // contact height 1.2 found on 0.1 mm paper (the default), pen up 3
    expect(paperAdjustment(card, p)).toEqual({ lift: 0.25, draw: 15, thinner: false });
    const prog = buildProgram(paths, pens, p, { paper: card });
    expect([prog.zDown, prog.zUp]).toEqual([1.45, 3.25]);
    expect(prog.feeds.draw).toBe(15);
    expect(prog.feeds.travel).toBe(p.feeds.travel);
    expect(prog.paper).toEqual({ name: card.name, thickness: 0.35, lift: 0.25, thinner: false });
    const g = exportGcode(prog, p, { page }, { date: new Date(0) });
    expect(inspectGcode(g).zRange![0]).toBe(1.45);
    expect(g).toMatch(/^G1 Z3.25 /m);
    expect(g).toContain('; Paper: Card 300 g/m² (0.35 mm); pen 0.25 mm higher than calibrated');
    expect(g).toContain(`F${15 * 60}`);
    expect(g).not.toContain(`F${p.feeds.draw * 60} `);

    // A dry run keeps the pen up, raised the same way.
    const dry = buildProgram(paths, pens, p, { paper: card, dryRun: true });
    expect([dry.zDown, dry.zUp]).toEqual([3.25, 3.25]);

    // Thinner than the calibration paper: the calibrated heights stay.
    const thin = { id: 'paper_thin', name: 'Thin', thickness: 0.06 };
    expect(paperAdjustment(thin, p)).toEqual({ lift: 0, draw: p.feeds.draw, thinner: true });
    const t = buildProgram(paths, pens, p, { paper: thin });
    expect([t.zDown, t.zUp, t.feeds.draw]).toEqual([1.2, 3, p.feeds.draw]);
    expect(exportGcode(t, p, { page })).toContain('thinner than the calibration paper, pen not lowered');

    // The profile can say which paper the contact height was found on; a paper speed never speeds up.
    p.pen.paperThickness = 0.35;
    expect(paperAdjustment({ thickness: 0.35, drawSpeed: 500 }, p)).toEqual({ lift: 0, draw: p.feeds.draw, thinner: false });
    expect(buildProgram(paths, pens, p, {}).paper).toBeUndefined();
  });

  it('keeps raised moves inside the machine limits', () => {
    const p = calibrated();
    p.limits.zMax = 4;
    const prog = buildProgram(paths, pens, p, { paper: { id: 'paper_board', name: 'Board', thickness: 2 } });
    expect(prog.zUp).toBeCloseTo(4.9);
    expect(checkProgramSafety(prog, p, { page }).issues.map((i) => i.code)).toContain('z-range');
    expect(() => exportGcode(prog, p, { page })).toThrow(SafetyError);
  });

  it('validates saved paper types and the calibration paper', () => {
    expect(validatePaperTypes([card, { id: 'paper_a', name: 'Office 80 g/m²', thickness: 0.1 }])).toHaveLength(2);
    for (const bad of [[{ ...card, thickness: 0 }], [{ ...card, thickness: 6 }], [{ ...card, drawSpeed: 0 }], [card, card], [{ ...card, id: 'a/b' }], [{ ...card, name: 3 }], 'x']) {
      expect(() => validatePaperTypes(bad)).toThrow(ValidationError);
    }
    expect(() => paperAdjustment({ thickness: Number.NaN }, null)).toThrow(RangeError);
    const p = calibrated();
    expect(validatePrinterProfile({ ...p, pen: { ...p.pen, paperThickness: 0.3 } }).pen.paperThickness).toBe(0.3);
    expect(() => validatePrinterProfile({ ...p, pen: { ...p.pen, paperThickness: -1 } })).toThrow(ValidationError);
  });
});
