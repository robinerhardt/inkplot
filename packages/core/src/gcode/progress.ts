// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Where a printer is in a G-code file InkPlot wrote, from the byte position OctoPrint or Moonraker
 * reports. Printers read ahead of the pen (planner and serial buffers), so the stroke found is the
 * one the printer has started reading, which can be a few strokes ahead of the pen on paper.
 */

export interface StrokeMark {
  /** Byte offset of the stroke's comment line in the UTF-8 file. */
  offset: number;
  /** 1-based sheet of the job. */
  sheet: number;
  /** 1-based stroke number on its page, as in the file's comments and Plot Studio's resume field. */
  stroke: number;
  /** Strokes on that page. */
  total: number;
}

/** UTF-8 length of a string, without encoding it. */
export function utf8Length(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

const STROKE = /^; stroke (\d+)\/(\d+)\s*$/;
const SHEET = /^; new sheet (\d+) of \d+/;

/** Every stroke of a file from exportGcode or exportGcodeJob, in file order. */
export function strokeMarks(text: string): StrokeMark[] {
  const marks: StrokeMark[] = [];
  let offset = 0;
  let sheet = 1;
  for (const line of text.split('\n')) {
    const s = SHEET.exec(line);
    if (s) sheet = Number(s[1]);
    else {
      const m = STROKE.exec(line);
      if (m) marks.push({ offset, sheet, stroke: Number(m[1]), total: Number(m[2]) });
    }
    offset += utf8Length(line) + 1;
  }
  return marks;
}

/** Index of the last mark at or before a position; -1 before the first. */
function indexAt(marks: readonly StrokeMark[], position: number): number {
  let lo = 0;
  let hi = marks.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (marks[mid]!.offset <= position) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

/** The last stroke the printer has started reading at a byte position; null before the first one. */
export function strokeAt(marks: readonly StrokeMark[], position: number): StrokeMark | null {
  const i = indexAt(marks, position);
  return i < 0 ? null : marks[i]!;
}

/**
 * The sheet a job is about to start: set when the position lies after the last stroke of one sheet
 * and before the first stroke of the next, where the file pauses for a new sheet. Null elsewhere.
 */
export function sheetAhead(marks: readonly StrokeMark[], position: number): number | null {
  const i = indexAt(marks, position);
  const next = marks[i + 1];
  if (!next) return null;
  const sheet = i < 0 ? 1 : marks[i]!.sheet;
  return next.sheet !== sheet ? next.sheet : null;
}

/** Only label a planned Klipper stop at the actual PAUSE line or its end.
 * A manual mid-stroke pause must never be mistaken for a request to change pens. */
export function penStops(text: string): { start: number; end: number; pen: string }[] {
  const stops: { start: number; end: number; pen: string }[] = [];
  let offset = 0;
  let previous = '';
  for (const line of text.split('\n')) {
    if (line === 'PAUSE' && previous.startsWith('; pen change: ')) {
      stops.push({ start: offset, end: offset + line.length + 1, pen: previous.slice(14, 114) });
    }
    offset += utf8Length(line) + 1;
    previous = line;
  }
  return stops;
}
