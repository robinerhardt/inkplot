// SPDX-License-Identifier: AGPL-3.0-only
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { check } from '../../../ai-toolkit/check.mjs';
import {
  alignPaper,
  checkGcodeForPrinter,
  penTravel,
  resizeBed,
  withinPenTravel,
  contactHeight,
  reachable,
  corners,
  genericProfile,
  placementFromProfile,
  pageToMachine,
  machineToPage,
  buildProgram,
  checkProgramSafety,
  exportGcode,
  createDocument,
  identityTransform,
  plotPage,
  NO_RESOURCES,
  validateProfile,
  handwritingProvider,
  layoutText,
  type Vec2,
  type HandwritingProfile,
} from '../src/index.js';

const read = (file: string) => JSON.parse(readFileSync(new URL('../../../ai-toolkit/' + file + '.json', import.meta.url), 'utf8'));
const schema = read('profile.schema');
describe('handwriting exchange', () => {
  it('enforces unit, per-sample and total budgets independently', () => {
    const p = read('example-latin');
    const template = p.styles[0].samples[0];
    const points = Array.from({ length: 2048 }, () => [1, 2]);
    const sample = (i: number) => ({ ...template, grapheme: String.fromCodePoint(0x4e00 + i), id: 's' + i, strokes: [{ points }] });
    p.styles[0].samples = [sample(0)];
    check(p, schema);
    p.styles[0].samples[0].strokes.push({ points: [[2, 3]] });
    expect(() => check(p, schema)).toThrow();
    p.styles[0].samples = Array.from({ length: 41 }, (_, i) => ({ ...sample(i), grapheme: 'a' }));
    expect(() => check(p, schema)).toThrow(/samples\[40\]/);
    p.styles[0].samples = Array.from({ length: 98 }, (_, i) => sample(i));
    expect(() => check(p, schema)).toThrow(/samples\[97\]/);
  });
  it('checks both synthetic examples and rejects invalid geometry, provenance and metadata', () => {
    for (const id of ['example-latin', 'example-kana']) {
      const p = read(id);
      check(p, schema);
      expect(validateProfile(p).styles).toHaveLength(1);
    }
    for (const change of [
      { source: { type: 'synthesized', exact: true } },
      { kind: 'word' },
      { strokes: [{ points: [] }] },
      { strokes: [{ points: [[0, 1, 1, 1.1]] }] },
      {
        strokes: [
          {
            points: [
              [0, 0, 9],
              [1, 1, 8],
            ],
          },
        ],
      },
      { script: 'unused' },
      { weight: -1 },
      { id: 'v1' },
    ]) {
      const p = read('example-latin');
      Object.assign(p.styles[0].samples[0], change);
      expect(() => check(p, schema)).toThrow();
    }
  });
  it('blends short joins with pressure and timing while rejecting detached anchors', () => {
    const style = (read('example-latin') as HandwritingProfile).styles[0]!;
    const sample = style.samples[0]!;
    style.samples = [
      {
        ...sample,
        entry: [0, -0.5],
        exit: [3, 0],
        joins: { entry: true, exit: true },
        strokes: [
          {
            points: [
              [0, -0.5, 0, 0.2],
              [1, -1, 50, 0.6],
              [3, 0, 100, 0.4],
            ],
          },
        ],
      },
    ];
    const run = () => layoutText('aa', handwritingProvider(style), { xHeight: 3, width: 100, preset: 'exact', connect: true });
    const text = run();
    expect(text.strokes[0]).toHaveLength(9);
    expect(text.strokeData[0]?.p).toHaveLength(9);
    expect(text.strokeData[0]?.t).toHaveLength(9);
    style.samples[0]!.exit = [30, 0];
    expect(run().strokes).toHaveLength(2);
  });
  it('respects disabled samples, genuine alternates, words and punctuation across seeds', () => {
    const style = (read('example-latin') as HandwritingProfile).styles[0]!;
    const a = style.samples[0]!;
    style.samples.push(
      { ...a, id: 'real', source: { type: 'capture', exact: true } },
      { ...a, id: 'word', grapheme: 'an', kind: 'word', source: { type: 'capture', exact: true } },
      { ...a, id: 'off', grapheme: 'x', weight: 0 },
    );
    const provider = handwritingProvider(style);
    expect(provider.variants('x')).toHaveLength(0);
    for (const seed of [1, 2, 23]) {
      const options = { xHeight: 3, width: 120, preset: 'natural' as const, seed };
      const run = () => layoutText('anna an! aa', provider, options);
      const result = run();
      expect(result.strokes).toEqual(run().strokes);
      expect(result.glyphs.filter((g) => g.variantId === 'word')).toHaveLength(1);
      expect(result.glyphs.filter((g) => g.unit === 'a').every((g) => g.variantId === 'real')).toBe(true);
    }
  });
});

function printer() {
  const p = genericProfile('klipper');
  p.pen = { offsetX: 3, offsetY: 4, zDown: 1, zUp: 3 };
  p.paper.originX = 12;
  p.paper.originY = 180;
  for (const step of ['home-without-pen', 'pen-contact', 'pen-clearance', 'xy-offset', 'paper-origin', 'plot-area'] as const)
    p.calibration[step] = { done: true };
  return p;
}
describe('rigid placement and physical pens', () => {
  it('intersects holder limits, live travel and offset tip with the physical bed', () => {
    const p = printer();
    p.pen.offsetX = 25;
    p.pen.offsetY = -12;
    const r = penTravel(p);
    expect(r.tip).toEqual([25, 0, 220, 208]);
    expect(r.contains(195,12)).toBe(true);
    expect(r.contains(196,12)).toBe(false);
    expect(r.contains(195,11)).toBe(false);
    expect(penTravel(p,{ min: [2,0], max: [170,210] }).tip).toEqual([27,0,195,198]);
    expect(withinPenTravel(p,[195,12,4],'X',195.1)).toBe(false);
    expect(withinPenTravel(p,[195,12,4],'Y',11.9)).toBe(false);
    expect(withinPenTravel(p,[196,12,4],'Z',3)).toBe(false);
    expect(withinPenTravel(p,[196,12,4],'Z',5)).toBe(true);
    p.pen.offsetX = -15;
    p.pen.offsetY = 10;
    expect(penTravel(p).tip).toEqual([0,10,205,220]);
    p.limits.xMax = 14;
    expect(penTravel(p).valid).toBe(false);
  });

  it('updates untouched bed defaults but keeps measured nozzle limits on resize', () => {
    const initial = resizeBed(genericProfile(), 'height', 275);
    expect(initial.limits.yMax).toBe(275);
    const p = printer();
    const changed = resizeBed(p, 'width', 275);
    expect(changed.limits.xMax).toBe(220);
    expect(changed.calibration['plot-area']?.done).toBe(false);
    expect(p.calibration['plot-area']?.done).toBe(true);
  });

  it('rejects pen overhang in alignment, dry run, export, park and file validation', () => {
    const p = printer();
    p.paper.originX = 200;
    const page = {width: 30, height: 20};
    expect(reachable(p, corners(30,20))).toBe(false);
    const path = { role: 'ink' as const, points: [[1,1],[22,2]] as Vec2[], penId: 'p', sourceId: 's', preserveDirection: true, orderGroup: 's' };
    const pens = [{ ...createDocument('Synthetic').pens[0]!, id:'p' }];
    for (const dryRun of [false,true]) {
      const program = buildProgram([path], pens, p, {dryRun});
      expect(checkProgramSafety(program,p,{page}).issues.some(q => q.code === 'machine-bounds')).toBe(true);
      expect(() => exportGcode(program,p,{page})).toThrow();
    }
    const raw = checkGcodeForPrinter('G90\nG1 X219 Y100 F600',p);
    expect(raw.issues.some(q => q.code === 'bounds')).toBe(true);
    p.gcode.parkX = 218;
    expect(checkProgramSafety(buildProgram([path],pens,p),p,{page}).issues.some(q => q.code === 'park-bounds')).toBe(true);
  });

  it('fits a rotated sheet without scaling and rejects skew, mirror, bad measurements and unreachable points', () => {
    const p = printer();
    const points: Vec2[] = [
      [20, 50],
      [20, 110],
      [100, 110],
      [100, 50],
    ];
    for (const count of [2, 4]) {
      const fit = alignPaper(p, { points: points.slice(0, count), width: 60, height: 80 });
      expect(fit.valid).toBe(true);
      const pl = placementFromProfile({ ...p, paper: fit.paper });
      const xy = pageToMachine(pl, [30, 60]);
      expect(xy[0]).toBeCloseTo(77);
      expect(xy[1]).toBeCloseTo(76);
      expect(machineToPage(pl, xy)[0]).toBeCloseTo(30);
      expect(p.paper.originX).toBe(12);
    }
    for (const q of [
      [
        [20, 50],
        [20, 112],
      ],
      [
        [20, 50],
        [20, 110],
        [101, 120],
        [100, 50],
      ],
      [
        [20, 50],
        [20, 110],
        [-60, 110],
        [-60, 50],
      ],
    ] as Vec2[][])
      expect(alignPaper(p, { points: q, width: 60, height: 80 }).valid).toBe(false);
    expect(() =>
      alignPaper(p, {
        width: 20,
        height: 30,
        points: [
          [NaN, 1],
          [0, 0],
        ],
      }),
    ).toThrow();
    expect(reachable(p, corners(400, 200))).toBe(false);
  });
  it('bounds contact travel and keeps rigid holders at initial contact', () => {
    const p = printer();
    expect(contactHeight(p, 1, 3, true, 0.1).zDown).toBe(0.9);
    for (const [z, lift, spring, c] of [
      [1, 3, false, 0.01],
      [1, 3, true, 0.21],
      [1, 1.1, false, 0],
      [0.1, 3, true, 0.2],
      [1, 50, false, 0],
    ] as const)
      expect(() => contactHeight(p, z, lift, spring, c)).toThrow();
  });
  it('uses physical mapping before optimizing, checks rotated limits and keeps boundaries raised', () => {
    const doc = createDocument('Synthetic', 60, 80);
    const first = doc.pens[0]!,
      red = { ...first, id: 'red', color: '#ff0000' };
    doc.pens.push(red);
    doc.pages[0]!.layers[0]!.objects.push(
      ...doc.pens.map((p, i) => ({ id: 's' + i, penId: p.id, transform: identityTransform(10 + i * 10, 10), type: 'line' as const, x2: 20, y2: 20 })),
    );
    const p = printer();
    p.paper = alignPaper(p, {
      width: 60,
      height: 80,
      points: [
        [20, 50],
        [20, 110],
      ],
    }).paper;
    const one = new Map(doc.pens.map((q) => [q.id, first]));
    const normal = plotPage(doc, 0, NO_RESOURCES);
    const single = plotPage(doc, 0, NO_RESOURCES, { map: one });
    expect(normal.pens).toHaveLength(2);
    expect(single.pens).toHaveLength(1);
    expect(
      plotPage(doc, 0, NO_RESOURCES, {
        map: new Map([
          [first.id, null],
          [red.id, red],
        ]),
      }).paths,
    ).toHaveLength(1);
    expect(doc.pens[1]!.color).toBe('#ff0000');
    expect(buildProgram(single.paths, single.pens, p).ops.some((o) => o.k === 'tool')).toBe(false);
    const b = plotPage(doc, 0, NO_RESOURCES, { boundary: true, map: one });
    const prog = buildProgram(b.paths, b.pens, p, { dryRun: true });
    const ctx = { page: doc.pages[0]! };
    const code = exportGcode(prog, p, ctx);
    expect(code).toContain('G1 X27 Y56');
    expect(code).not.toMatch(/G1 Z1 |PAUSE/);
    p.limits.xMax = 29;
    expect(checkProgramSafety(prog, p, ctx).ok).toBe(false);
  });
});
