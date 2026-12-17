// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Stationery templates: page size, printed guides (`PageMark`, never plotted) and the text
 * areas the letter studio fills. Postal code boxes and stamp areas follow the usual layouts
 * approximately; pre-printed cards and envelopes have their own and take precedence.
 */
import { createLayer, identityTransform } from './factory.js';
import { newId } from '../random.js';
import type { FrameRole, Margins, Page, PageMark, PathObject, TextObject } from './types.js';

export interface TemplateFrame {
  role: FrameRole;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Vertical writing (縦書き). */
  vertical?: boolean;
  /** Default: the letter's alignment for the body, otherwise left (top). */
  align?: TextObject['align'];
  /** Size relative to the letter's x-height (default 1). */
  size?: number;
  /** The template's ruling or manuscript squares under this area. */
  ruling?: { pitch: number; cell?: number };
  /** Moves up below the filled areas above it (or to the top margin) when they are empty. */
  float?: boolean;
}

export type TemplateGroup = 'letter' | 'card' | 'envelope' | 'japanese';

export interface PageTemplate {
  id: string;
  group: TemplateGroup;
  width: number;
  height: number;
  margins: Margins;
  marks: PageMark[];
  frames: TemplateFrame[];
  /** Most pages the body may take (cards and envelopes: 1). Default: no limit of its own. */
  pages?: number;
  /**
   * Western letters: on the first page the body starts below the lowest filled area above it
   * (or at the top margin), and on further pages at the top margin.
   */
  flexibleBody?: boolean;
  /** A good x-height for the body, mm. */
  xHeight: number;
  /** Suggested text for areas, such as the new-year greeting. */
  defaults?: (now: Date) => Partial<Record<FrameRole, string>>;
}

const KANJI_DIGITS = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九'];

/** 1–99 in kanji numerals (九, 十一, 二十). */
export function kanjiNumber(n: number): string {
  if (!Number.isInteger(n) || n < 1 || n > 99) return String(n);
  const tens = Math.floor(n / 10);
  return (tens > 1 ? KANJI_DIGITS[tens]! : '') + (tens >= 1 ? '十' : '') + KANJI_DIGITS[n % 10]!;
}

/** The new year a 年賀状 written on `now` greets (from October on: the next year), in the Reiwa era. */
export function newYearDate(now: Date): string {
  const year = now.getMonth() >= 9 ? now.getFullYear() + 1 : now.getFullYear();
  const reiwa = year - 2018;
  return `令和${reiwa === 1 ? '元' : kanjiNumber(reiwa)}年\u3000元旦`; // with a full-width space
}

/** Seven postal code boxes (3 + 4), Japan Post style, the first at `x`. */
function postalBoxes(x: number, y: number, w: number, h: number, pitch3: number, pitch4: number): PageMark[] {
  const out: PageMark[] = [];
  for (let i = 0; i < 3; i++) out.push({ kind: 'box', x: x + i * pitch3, y, width: w, height: h });
  const x4 = x + 2 * pitch3 + w + (pitch4 - w) * 1.45;
  out.push({ kind: 'line', x1: x + 2 * pitch3 + w + 0.3, y1: y + h / 2, x2: x4 - 0.3, y2: y + h / 2 });
  for (let i = 0; i < 4; i++) out.push({ kind: 'box', x: x4 + i * pitch4, y, width: w, height: h });
  return out;
}

const m = (top: number, right: number, bottom: number, left: number): Margins => ({ top, right, bottom, left });

function westernEnvelope(id: string, width: number, height: number): PageTemplate {
  return {
    id,
    group: 'envelope',
    width,
    height,
    margins: m(10, 10, 10, 10),
    marks: [{ kind: 'box', x: width - 32, y: 10, width: 22, height: 26 }],
    frames: [
      { role: 'sender', x: 10, y: 10, width: Math.min(85, width * 0.4), height: 26, size: 0.8 },
      { role: 'recipient', x: width * 0.45, y: height * 0.45, width: width * 0.5, height: height * 0.45 },
    ],
    pages: 1,
    xHeight: 3,
  };
}

function genkoVertical(): PageTemplate {
  // 400 squares (20 × 20) on A4 landscape, two halves of ten columns with a fold between them.
  const cell = 7.8;
  const gap = 2.2;
  const half = 10 * cell + 9 * gap;
  const fold = 15;
  const x0 = (297 - 2 * half - fold) / 2;
  const y0 = (210 - 20 * cell) / 2;
  const ruling = { pitch: cell + gap, cell };
  const area = (x: number) => ({ role: 'body' as const, x, y: y0, width: half, height: 20 * cell, vertical: true, ruling });
  const cells = (x: number): PageMark => ({ kind: 'cells', x, y: y0, cols: 10, rows: 20, cell, gap, vertical: true });
  const xr = x0 + half + fold;
  return {
    id: 'genko-vertical',
    group: 'japanese',
    width: 297,
    height: 210,
    margins: m(y0 - 3, x0 - 3, y0 - 3, x0 - 3),
    marks: [{ kind: 'box', x: x0 - 3, y: y0 - 3, width: 2 * half + fold + 6, height: 20 * cell + 6 }, cells(xr), cells(x0)],
    frames: [area(xr), area(x0)],
    xHeight: 3,
  };
}

function genkoHorizontal(): PageTemplate {
  const cell = 8;
  const gap = 3;
  const w = 20 * cell;
  const h = 20 * cell + 19 * gap;
  const x0 = (210 - w) / 2;
  const y0 = (297 - h) / 2;
  return {
    id: 'genko-horizontal',
    group: 'japanese',
    width: 210,
    height: 297,
    margins: m(y0 - 3, x0 - 3, y0 - 3, x0 - 3),
    marks: [{ kind: 'box', x: x0 - 3, y: y0 - 3, width: w + 6, height: h + 6 }, { kind: 'cells', x: x0, y: y0, cols: 20, rows: 20, cell, gap }],
    frames: [{ role: 'body', x: x0, y: y0, width: w, height: h, ruling: { pitch: cell + gap, cell } }],
    xHeight: 3,
  };
}

export const PAGE_TEMPLATES: readonly PageTemplate[] = [
  {
    id: 'letter-a4',
    group: 'letter',
    width: 210,
    height: 297,
    margins: m(20, 20, 20, 25),
    marks: [],
    frames: [
      { role: 'sender', x: 110, y: 20, width: 80, height: 28, size: 0.85 },
      { role: 'recipient', x: 25, y: 45, width: 85, height: 35 },
      { role: 'date', x: 100, y: 86, width: 90, height: 8, align: 'right', size: 0.85, float: true },
      { role: 'body', x: 25, y: 100, width: 165, height: 177 },
    ],
    flexibleBody: true,
    xHeight: 3,
  },
  {
    id: 'letter-a4-lined',
    group: 'letter',
    width: 210,
    height: 297,
    margins: m(14, 20, 24, 25),
    marks: [{ kind: 'rules', x: 25, y: 30, width: 165, height: 243, pitch: 9 }],
    frames: [
      { role: 'date', x: 100, y: 14, width: 90, height: 9, align: 'right', size: 0.85 },
      { role: 'body', x: 25, y: 30, width: 165, height: 243, ruling: { pitch: 9 } },
    ],
    xHeight: 2.6,
  },
  {
    id: 'letter-us',
    group: 'letter',
    width: 215.9,
    height: 279.4,
    margins: m(25.4, 25.4, 25.4, 25.4),
    marks: [],
    frames: [
      { role: 'sender', x: 110, y: 25.4, width: 80.5, height: 28, size: 0.85 },
      { role: 'recipient', x: 25.4, y: 50, width: 85, height: 35 },
      { role: 'date', x: 100, y: 88, width: 90.5, height: 8, align: 'right', size: 0.85, float: true },
      { role: 'body', x: 25.4, y: 102, width: 165.1, height: 152 },
    ],
    flexibleBody: true,
    xHeight: 3,
  },
  {
    id: 'note-a5',
    group: 'letter',
    width: 148,
    height: 210,
    margins: m(15, 15, 15, 18),
    marks: [],
    frames: [
      { role: 'date', x: 58, y: 15, width: 75, height: 7, align: 'right', size: 0.85 },
      { role: 'body', x: 18, y: 28, width: 115, height: 167 },
    ],
    flexibleBody: true,
    xHeight: 2.6,
  },
  {
    id: 'postcard-a6',
    group: 'card',
    width: 148,
    height: 105,
    margins: m(8, 8, 8, 8),
    marks: [
      { kind: 'line', x1: 78, y1: 12, x2: 78, y2: 93 },
      { kind: 'box', x: 120, y: 8, width: 20, height: 24 },
    ],
    frames: [
      { role: 'body', x: 8, y: 8, width: 64, height: 89 },
      { role: 'recipient', x: 84, y: 48, width: 56, height: 45 },
    ],
    pages: 1,
    xHeight: 2.2,
  },
  {
    id: 'postcard-us',
    group: 'card',
    width: 152.4,
    height: 101.6,
    margins: m(8, 8, 8, 8),
    marks: [
      { kind: 'line', x1: 80, y1: 12, x2: 80, y2: 89.6 },
      { kind: 'box', x: 124.4, y: 8, width: 20, height: 24 },
    ],
    frames: [
      { role: 'body', x: 8, y: 8, width: 66, height: 85.6 },
      { role: 'recipient', x: 86, y: 46, width: 58, height: 47 },
    ],
    pages: 1,
    xHeight: 2.2,
  },
  westernEnvelope('envelope-dl', 220, 110),
  westernEnvelope('envelope-c5', 229, 162),
  westernEnvelope('envelope-c6', 162, 114),
  westernEnvelope('envelope-us10', 241.3, 104.8),
  {
    // はがき, address side: postal code boxes at the top right, address on the right, the
    // name in the middle, the sender at the bottom left.
    id: 'hagaki-address',
    group: 'japanese',
    width: 100,
    height: 148,
    margins: m(6, 6, 6, 6),
    marks: [
      ...postalBoxes(44.3, 12, 5.7, 8, 7, 6.8),
      { kind: 'box', x: 8, y: 8, width: 20, height: 24 },
      ...postalBoxes(6, 132, 4, 6, 4.5, 4.5),
    ],
    frames: [
      { role: 'recipient', x: 64, y: 26, width: 26, height: 112, vertical: true },
      { role: 'name', x: 38, y: 30, width: 22, height: 106, vertical: true, size: 1.5, align: 'center' },
      { role: 'sender', x: 8, y: 62, width: 26, height: 66, vertical: true, size: 0.8 },
    ],
    pages: 1,
    xHeight: 2.6,
  },
  {
    id: 'hagaki-message',
    group: 'japanese',
    width: 100,
    height: 148,
    margins: m(8, 8, 8, 8),
    marks: [],
    frames: [{ role: 'body', x: 8, y: 8, width: 84, height: 132, vertical: true }],
    pages: 1,
    xHeight: 2.6,
  },
  {
    id: 'nengajo',
    group: 'japanese',
    width: 100,
    height: 148,
    margins: m(8, 8, 8, 8),
    marks: [],
    frames: [
      { role: 'greeting', x: 66, y: 14, width: 24, height: 80, vertical: true, size: 2 },
      { role: 'body', x: 24, y: 20, width: 40, height: 110, vertical: true },
      { role: 'date', x: 10, y: 20, width: 12, height: 100, vertical: true, size: 0.85 },
    ],
    pages: 1,
    xHeight: 2.4,
    defaults: (now) => ({ greeting: '謹賀新年', date: newYearDate(now) }),
  },
  {
    // 縦書き便箋 (B5): columns between vertical rules.
    id: 'binsen-vertical',
    group: 'japanese',
    width: 182,
    height: 257,
    margins: m(20, 14, 20, 14),
    marks: [{ kind: 'rules', x: 14, y: 20, width: 154, height: 217, pitch: 11, vertical: true }],
    frames: [{ role: 'body', x: 14, y: 20, width: 154, height: 217, vertical: true, ruling: { pitch: 11 } }],
    xHeight: 3.2,
  },
  {
    id: 'binsen-horizontal',
    group: 'japanese',
    width: 182,
    height: 257,
    margins: m(24, 18, 17, 18),
    marks: [{ kind: 'rules', x: 18, y: 24, width: 146, height: 216, pitch: 8 }],
    frames: [{ role: 'body', x: 18, y: 24, width: 146, height: 216, ruling: { pitch: 8 } }],
    xHeight: 2.4,
  },
  genkoVertical(),
  genkoHorizontal(),
  {
    // 長形3号 (A4 folded in three), front: postal code boxes, address and name in columns.
    id: 'envelope-naga3',
    group: 'japanese',
    width: 120,
    height: 235,
    margins: m(10, 10, 10, 10),
    marks: [...postalBoxes(62.4, 10, 5.7, 8, 7, 6.8), { kind: 'box', x: 10, y: 10, width: 24, height: 30 }],
    frames: [
      { role: 'recipient', x: 78, y: 30, width: 30, height: 175, vertical: true },
      { role: 'name', x: 44, y: 40, width: 30, height: 160, vertical: true, size: 1.5, align: 'center' },
    ],
    pages: 1,
    xHeight: 3,
  },
  {
    id: 'envelope-naga4',
    group: 'japanese',
    width: 90,
    height: 205,
    margins: m(8, 8, 8, 8),
    marks: [...postalBoxes(32.4, 10, 5.7, 8, 7, 6.8), { kind: 'box', x: 8, y: 8, width: 20, height: 26 }],
    frames: [
      { role: 'recipient', x: 56, y: 28, width: 26, height: 160, vertical: true },
      { role: 'name', x: 30, y: 36, width: 24, height: 150, vertical: true, size: 1.4, align: 'center' },
    ],
    pages: 1,
    xHeight: 2.8,
  },
];

export function findTemplate(id: string): PageTemplate | undefined {
  return PAGE_TEMPLATES.find((t) => t.id === id);
}

/** A blank page with the template's size, margins and printed guides. */
export function pageFromTemplate(t: PageTemplate, layerName?: string): Page {
  return {
    id: newId('page'),
    width: t.width,
    height: t.height,
    margins: { ...t.margins },
    background: { kind: 'none', spacing: 5 },
    marks: structuredClone(t.marks) as PageMark[],
    layers: [createLayer(layerName)],
  };
}

const num = (n: number) => String(Math.round(n * 1000) / 1000);
const rectPath = (x: number, y: number, w: number, h: number) => `M${num(x)} ${num(y)}H${num(x + w)}V${num(y + h)}H${num(x)}Z`;

/** SVG path data of a template guide, page mm. Shared edges of squares are drawn once. */
export function markPathData(mark: PageMark): string {
  switch (mark.kind) {
    case 'box':
      return rectPath(mark.x, mark.y, mark.width, mark.height);
    case 'line':
      return `M${num(mark.x1)} ${num(mark.y1)}L${num(mark.x2)} ${num(mark.y2)}`;
    case 'rules': {
      const n = Math.floor((mark.vertical ? mark.width : mark.height) / mark.pitch + 1e-6);
      let d = '';
      for (let i = 0; i <= n; i++)
        d += mark.vertical ? `M${num(mark.x + i * mark.pitch)} ${num(mark.y)}V${num(mark.y + mark.height)}` : `M${num(mark.x)} ${num(mark.y + i * mark.pitch)}H${num(mark.x + mark.width)}`;
      return d;
    }
    case 'cells': {
      // A strip of squares per column (vertical) or row (horizontal): its outline, then the cross lines.
      const { cell, gap, cols, rows } = mark;
      let d = '';
      const strips = mark.vertical ? cols : rows;
      const along = mark.vertical ? rows : cols;
      for (let i = 0; i < strips; i++) {
        const x = mark.vertical ? mark.x + i * (cell + gap) : mark.x;
        const y = mark.vertical ? mark.y : mark.y + i * (cell + gap);
        d += mark.vertical ? rectPath(x, y, cell, along * cell) : rectPath(x, y, along * cell, cell);
        for (let j = 1; j < along; j++) d += mark.vertical ? `M${num(x)} ${num(y + j * cell)}H${num(x + cell)}` : `M${num(x + j * cell)} ${num(y)}V${num(y + cell)}`;
      }
      return d;
    }
  }
}

/** The guides as drawings, one path each, for plotting them on purpose (e.g. manuscript squares on plain paper). */
export function marksToPaths(marks: readonly PageMark[]): PathObject[] {
  return marks.map((mark) => ({ id: newId('obj'), type: 'path', transform: identityTransform(), d: markPathData(mark) }));
}
