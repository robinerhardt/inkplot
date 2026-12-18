// SPDX-License-Identifier: AGPL-3.0-only
/**
 * A local copy of KanjiVG (https://kanjivg.tagaini.net, © Ulrich Apel, CC BY-SA 3.0) as a
 * fallback for kanji and kana that the handwriting lacks. InkPlot never bundles or downloads
 * KanjiVG: users import a copy they downloaded themselves. Its strokes are centrelines in
 * writing order and direction, so each plots as one pen stroke, and they show stroke order.
 */
import { Gunzip, strFromU8, unzipSync } from 'fflate';
import { flattenPathData } from '../geometry/svgpath.js';
import type { Vec2 } from '../geometry/index.js';
import type { GlyphProvider, GlyphVariant } from '../text/layout.js';
import { ValidationError } from '../validate.js';

export const KANJIVG_FORMAT = 'inkplot-kanjivg';
export const KANJIVG_VERSION = 1;
export const KANJIVG_ATTRIBUTION = 'KanjiVG © Ulrich Apel, Creative Commons Attribution-Share Alike 3.0 (https://kanjivg.tagaini.net)';

/** KanjiVG draws every character in a 109 × 109 box, y down. */
export const KANJIVG_BOX = 109;

/** An imported KanjiVG copy: SVG path data of each character's strokes, in stroke order. */
export interface KanjiVgFont {
  format: typeof KANJIVG_FORMAT;
  version: typeof KANJIVG_VERSION;
  /** File name the user imported. */
  source: string;
  importedAt: string;
  attribution: string;
  glyphs: Record<string, string[]>;
}

export const KANJIVG_LIMITS = {
  /** Compressed or plain input files. */
  maxInputBytes: 200 * 1024 * 1024,
  /** Text after unpacking a .gz or .zip, all files together. */
  maxUnpackedBytes: 400 * 1024 * 1024,
  maxCharacters: 20_000,
  maxStrokes: 80,
  maxPathLength: 4000,
} as const;

/** A file the import refuses because of a limit; `limit` is in MB for `too-large`, in characters for `too-many`. */
export class KanjiVgLimitError extends ValidationError {
  constructor(
    public readonly code: 'too-large' | 'too-many',
    public readonly limit: number,
  ) {
    super([code === 'too-large' ? `file larger than ${limit} MB` : `more than ${limit} characters`]);
    this.name = 'KanjiVgLimitError';
  }
}

const MB = 1024 * 1024;

/** Path data as KanjiVG writes it: commands, numbers and separators, nothing else. */
const PATH_DATA = /^[MmLlHhVvCcSsQqTtZz0-9eE.,+\- \t\r\n]+$/;
// No tag may scan across the next opening bracket, even on truncated input.
const KANJI_TAG = /<kanji\s+id="kvg:kanji_([0-9a-fA-F]{4,6})(-[^"<>]*)?"\s*>|<\/kanji>/g;
const GROUP_TAG = /<g\b[^<>]*>/g;
const GROUP_ID = /^kvg:StrokePaths_([0-9a-fA-F]{4,6})(-[^"]*)?$/;
const PATH_TAG = /<path\b[^<>]*>/g;
// eslint-disable-next-line security/detect-non-literal-regexp -- two hard-coded XML attribute names
const ATTRIBUTE = (name: 'id' | 'd') => new RegExp(`\\s${name}="([^"]*)"`);
const STROKE_ID = /^kvg:[0-9a-fA-F]{4,6}(?:-[^"]*?)?-s(\d+)$/;

export interface KanjiVgReadResult {
  glyphs: Map<string, string[]>;
  /** Variant forms (e.g. -Kaisho) left out: InkPlot uses each character's standard form. */
  variants: number;
  /** Characters whose path data was not usable. */
  rejected: string[];
}

/** The strokes of one character from the inside of a <kanji> element or an SVG file, in stroke order. */
function strokesOf(xml: string): string[] | null {
  const strokes: { n: number; d: string }[] = [];
  for (const tag of xml.match(PATH_TAG) ?? []) {
    const id = ATTRIBUTE('id').exec(tag)?.[1] ?? '';
    const d = ATTRIBUTE('d').exec(tag)?.[1];
    const n = STROKE_ID.exec(id)?.[1];
    if (!d || !n) continue;
    if (d.length > KANJIVG_LIMITS.maxPathLength || !PATH_DATA.test(d)) return null;
    strokes.push({ n: Number(n), d: d.replace(/\s+/g, ' ').trim() });
  }
  if (!strokes.length || strokes.length > KANJIVG_LIMITS.maxStrokes) return null;
  return strokes.sort((a, b) => a.n - b.n).map((s) => s.d);
}

function add(out: KanjiVgReadResult, hex: string, variant: string | undefined, body: string): void {
  if (variant) {
    out.variants++;
    return;
  }
  const cp = parseInt(hex, 16);
  if (!(cp > 0x7f && cp <= 0x10ffff) || (cp >= 0xd800 && cp <= 0xdfff)) return;
  const ch = String.fromCodePoint(cp);
  if (out.glyphs.has(ch)) return;
  if (out.glyphs.size >= KANJIVG_LIMITS.maxCharacters) throw new KanjiVgLimitError('too-many', KANJIVG_LIMITS.maxCharacters);
  const strokes = strokesOf(body);
  if (strokes) out.glyphs.set(ch, strokes);
  else out.rejected.push(ch);
}

/**
 * Read KanjiVG text: the combined file (kanjivg-YYYYMMDD.xml) or one character's SVG file.
 * Adds to `into` when given, so that the files of an archive collect in one result.
 */
export function readKanjiVg(text: string, into?: KanjiVgReadResult): KanjiVgReadResult {
  const out = into ?? { glyphs: new Map(), variants: 0, rejected: [] };
  let open: RegExpMatchArray | undefined;
  let found = false;
  for (const tag of text.matchAll(KANJI_TAG)) {
    if (tag[1]) {
      open = tag;
      found = true;
    } else if (open) {
      add(out, open[1]!, open[2], text.slice(open.index! + open[0].length, tag.index));
      open = undefined;
    }
  }
  if (!found) {
    for (const [tag] of text.matchAll(GROUP_TAG)) {
      const group = GROUP_ID.exec(ATTRIBUTE('id').exec(tag)?.[1] ?? '');
      if (group) {
        add(out, group[1]!, group[2], text);
        break;
      }
    }
  }
  return out;
}

/**
 * Inflate gzip data, stopping once the output passes `limit`. The input goes in small pieces, so
 * a compression bomb is caught after a few megabytes instead of filling the memory.
 */
function gunzipLimited(bytes: Uint8Array, limit: number): Uint8Array {
  const parts: Uint8Array[] = [];
  let total = 0;
  const g = new Gunzip((chunk) => {
    total += chunk.length;
    if (total > limit) throw new KanjiVgLimitError('too-large', Math.round(limit / MB));
    parts.push(chunk);
  });
  const piece = 16 * 1024;
  for (let i = 0; i < bytes.length; i += piece) g.push(bytes.subarray(i, i + piece), i + piece >= bytes.length);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** Unpack and read a file the user chose: .xml, .svg, .xml.gz or a .zip of KanjiVG's SVG files. */
export function readKanjiVgFile(bytes: Uint8Array, limits: Pick<typeof KANJIVG_LIMITS, 'maxInputBytes' | 'maxUnpackedBytes'> = KANJIVG_LIMITS): KanjiVgReadResult {
  if (bytes.length > limits.maxInputBytes) throw new KanjiVgLimitError('too-large', Math.round(limits.maxInputBytes / MB));
  const out: KanjiVgReadResult = { glyphs: new Map(), variants: 0, rejected: [] };
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) return readKanjiVg(strFromU8(gunzipLimited(bytes, limits.maxUnpackedBytes)), out);
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    let total = 0;
    let count = 0;
    const files = unzipSync(bytes, {
      filter: (f) => {
        if (++count > 100_000) throw new ValidationError(['Too many archive entries']);
        if (f.compression === 0 && f.size !== f.originalSize) throw new ValidationError(['Invalid stored entry size']);
        const base = f.name.split('/').pop() ?? '';
        if (!/\.(svg|xml)$/i.test(base) || f.name.includes('..')) return false;
        total += f.originalSize;
        if (total > limits.maxUnpackedBytes) throw new KanjiVgLimitError('too-large', Math.round(limits.maxUnpackedBytes / MB));
        return true;
      },
    });
    for (const [, data] of Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1))) readKanjiVg(strFromU8(data), out);
    return out;
  }
  return readKanjiVg(strFromU8(bytes), out);
}

/** The data InkPlot stores for an imported copy. */
export function kanjiVgFont(read: KanjiVgReadResult, source: string, importedAt = new Date().toISOString()): KanjiVgFont {
  return { format: KANJIVG_FORMAT, version: KANJIVG_VERSION, source: source.slice(0, 200), importedAt, attribution: KANJIVG_ATTRIBUTION, glyphs: Object.fromEntries(read.glyphs) };
}

/** Check stored or uploaded KanjiVG data; throws ValidationError. */
export function validateKanjiVgFont(data: unknown): KanjiVgFont {
  const issues: string[] = [];
  if (typeof data !== 'object' || data === null) throw new ValidationError(['$: expected object']);
  const d = data as Record<string, unknown>;
  if (d.format !== KANJIVG_FORMAT) issues.push('$.format: expected inkplot-kanjivg');
  if (d.version !== KANJIVG_VERSION) issues.push('$.version: unsupported');
  if (typeof d.source !== 'string' || d.source.length > 200) issues.push('$.source: invalid');
  if (typeof d.importedAt !== 'string' || Number.isNaN(Date.parse(d.importedAt))) issues.push('$.importedAt: invalid');
  if (typeof d.glyphs !== 'object' || d.glyphs === null || Array.isArray(d.glyphs)) issues.push('$.glyphs: expected object');
  else {
    const entries = Object.entries(d.glyphs as Record<string, unknown>);
    if (entries.length > KANJIVG_LIMITS.maxCharacters) issues.push('$.glyphs: too many characters');
    for (const [ch, strokes] of entries) {
      if (issues.length > 20) break;
      const cp = ch.codePointAt(0) ?? 0;
      if ([...ch].length !== 1 || cp <= 0x7f) issues.push(`$.glyphs: invalid character ${JSON.stringify(ch)}`);
      else if (!Array.isArray(strokes) || !strokes.length || strokes.length > KANJIVG_LIMITS.maxStrokes) issues.push(`$.glyphs.${ch}: expected 1–${KANJIVG_LIMITS.maxStrokes} strokes`);
      else if (strokes.some((s) => typeof s !== 'string' || s.length > KANJIVG_LIMITS.maxPathLength || !PATH_DATA.test(s))) issues.push(`$.glyphs.${ch}: invalid path data`);
    }
  }
  if (issues.length) throw new ValidationError(issues);
  return { format: KANJIVG_FORMAT, version: KANJIVG_VERSION, source: d.source as string, importedAt: d.importedAt as string, attribution: KANJIVG_ATTRIBUTION, glyphs: d.glyphs as Record<string, string[]> };
}

/** A character's strokes as polylines in KanjiVG's 109-unit box (y down), in stroke order and direction. */
export function kanjiVgStrokes(font: KanjiVgFont, ch: string): Vec2[][] | null {
  const strokes = font.glyphs[ch];
  if (!strokes) return null;
  try {
    return strokes.map((d) => flattenPathData(d, 0.15).flatMap((s) => s.points)).filter((s) => s.length > 1);
  } catch {
    return null;
  }
}

/**
 * KanjiVG as a glyph provider for fallback use. Its box is the cell (cellSize 109), with the
 * baseline at 88 % of the cell like the other fonts. Glyphs are flattened when first used.
 */
export function kanjiVgProvider(font: KanjiVgFont): GlyphProvider {
  const cell = KANJIVG_BOX;
  const baseline = cell * 0.88;
  const cache = new Map<string, GlyphVariant[]>();
  return {
    id: `kanjivg:${font.importedAt}`,
    kind: 'single-line',
    metrics: { xHeight: cell * 0.476, ascender: baseline, descender: cell - baseline, lineHeight: cell * 1.45, wordSpacing: cell * 0.5, letterSpacing: 0, cellSize: cell },
    maxUnitLength: 1,
    variants(unit) {
      const hit = cache.get(unit);
      if (hit) return hit;
      const strokes = kanjiVgStrokes(font, unit);
      const list: GlyphVariant[] = strokes?.length
        ? [{ id: `kanjivg:${unit}`, unit, strokes: strokes.map((s) => s.map((p) => [p[0], p[1] - baseline] as Vec2)), advance: cell, position: 'any', weight: 1, exact: true }]
        : [];
      cache.set(unit, list);
      return list;
    },
  };
}
