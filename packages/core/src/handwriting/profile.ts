// SPDX-License-Identifier: AGPL-3.0-only
import { newId } from '../random.js';
import { Checker, isPoint } from '../validate.js';
import { round3 } from '../geometry/index.js';
import { segmentGraphemes } from '../text/graphemes.js';
import { captureTarget } from './targets.js';
import {
  PROFILE_FORMAT,
  PROFILE_VERSION,
  STYLE_FORMAT,
  type HandwritingProfile,
  type HandwritingSample,
  type HandwritingStyle,
  type ProfileSummary,
  type SamplePoint,
  type StyleExport,
  type StyleMetrics,
} from './types.js';

export const DEFAULT_STYLE_METRICS: StyleMetrics = {
  xHeight: 3,
  capHeight: 4.5,
  ascender: 4.8,
  descender: 2.2,
  wordSpacing: 2.2,
  letterSpacing: 0.3,
  lineHeight: 9,
};

export function createStyle(name = 'Everyday'): HandwritingStyle {
  return { id: newId('style'), name, metrics: { ...DEFAULT_STYLE_METRICS }, samples: [] };
}

export function createProfile(name: string, consent: HandwritingProfile['consent']): HandwritingProfile {
  const now = new Date().toISOString();
  return {
    format: PROFILE_FORMAT,
    version: PROFILE_VERSION,
    id: newId('prof'),
    name,
    consent,
    createdAt: now,
    updatedAt: now,
    styles: [createStyle()],
  };
}

export function duplicateStyle(style: HandwritingStyle, name = `${style.name} (copy)`): HandwritingStyle {
  const copy = structuredClone(style);
  copy.id = newId('style');
  copy.name = name;
  copy.samples = copy.samples.map((s) => ({ ...s, id: newId('smp') }));
  return copy;
}

export function duplicateProfile(p: HandwritingProfile, name = `${p.name} (copy)`): HandwritingProfile {
  const now = new Date().toISOString();
  return { ...structuredClone(p), id: newId('prof'), name, createdAt: now, updatedAt: now, styles: p.styles.map((s) => duplicateStyle(s, s.name)) };
}

/** Merge selected samples from `source` into `target` (new ids; duplicates by id skipped). */
export function mergeSamples(target: HandwritingStyle, samples: readonly HandwritingSample[]): HandwritingStyle {
  const existing = new Set(target.samples.map((s) => s.id));
  const added = samples.filter((s) => !existing.has(s.id)).map((s) => ({ ...structuredClone(s), id: newId('smp') }));
  return { ...target, samples: [...target.samples, ...added] };
}

const SAMPLE_KINDS = ['glyph', 'ligature', 'word'] as const;
const POSITIONS = ['any', 'initial', 'medial', 'final', 'isolated'] as const;
const SOURCES = ['capture', 'goodnotes', 'pdf-vector', 'scan', 'import', 'synthesized'] as const;

function checkStyle(c: Checker, path: string, s: unknown): void {
  if (!c.obj(path, s)) return;
  c.id(`${path}.id`, s.id);
  c.str(`${path}.name`, s.name, 200);
  if (c.obj(`${path}.metrics`, s.metrics)) {
    const m = s.metrics;
    c.num(`${path}.metrics.xHeight`, m.xHeight, 0.05, 1000);
    for (const k of ['capHeight', 'ascender', 'descender', 'wordSpacing', 'letterSpacing', 'lineHeight'] as const)
      c.num(`${path}.metrics.${k}`, m[k], -1000, 1000);
    if (m.cellSize !== undefined) c.num(`${path}.metrics.cellSize`, m.cellSize, 0.05, 1000);
  }
  if (c.arr(`${path}.samples`, s.samples, 100_000)) {
    const ids = new Set<string>();
    s.samples.forEach((smp, i) => {
      const sp = `${path}.samples[${i}]`;
      if (!c.obj(sp, smp)) return;
      if (c.id(`${sp}.id`, smp.id)) {
        if (ids.has(smp.id)) c.fail(`${sp}.id`, 'duplicate id');
        ids.add(smp.id);
      }
      if (c.str(`${sp}.grapheme`, smp.grapheme, 64) && smp.grapheme.length === 0) c.fail(`${sp}.grapheme`, 'empty');
      c.oneOf(`${sp}.kind`, smp.kind, SAMPLE_KINDS);
      c.oneOf(`${sp}.position`, smp.position, POSITIONS);
      c.num(`${sp}.advance`, smp.advance, 0, 10_000);
      c.num(`${sp}.weight`, smp.weight, 0, 1000);
      c.str(`${sp}.createdAt`, smp.createdAt, 40);
      for (const k of ['entry', 'exit'] as const) {
        const v = smp[k];
        if (v !== undefined && !(Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === 'number' && Number.isFinite(n))))
          c.fail(`${sp}.${k}`, 'expected [x, y]');
      }
      if (smp.context !== undefined && c.obj(`${sp}.context`, smp.context))
        for (const k of ['before', 'after'] as const) if (smp.context[k] !== undefined) c.str(`${sp}.context.${k}`, smp.context[k], 64);
      if (smp.joins !== undefined && c.obj(`${sp}.joins`, smp.joins))
        for (const k of ['entry', 'exit'] as const) if (smp.joins[k] !== undefined) c.bool(`${sp}.joins.${k}`, smp.joins[k]);
      if (c.obj(`${sp}.source`, smp.source)) {
        c.oneOf(`${sp}.source.type`, smp.source.type, SOURCES);
        c.bool(`${sp}.source.exact`, smp.source.exact);
        if (smp.source.type === 'synthesized' && smp.source.exact) c.fail(sp,'synthetic samples cannot be exact');
      }
      if (c.arr(`${sp}.strokes`, smp.strokes, 10_000)) {
        if (smp.strokes.length === 0) c.fail(`${sp}.strokes`, 'a sample needs at least one stroke');
        smp.strokes.forEach((st, j) => {
          if (!c.obj(`${sp}.strokes[${j}]`, st)) return;
          if (!c.arr(`${sp}.strokes[${j}].points`, st.points, 100_000)) return;
          for (const p of st.points) {
            if (!isPoint(p)) {
              c.fail(`${sp}.strokes[${j}].points`, 'expected [x, y, t?, p?, tiltX?, tiltY?]');
              break;
            }
          }
        });
      }
    });
  }
}

export function validateProfile(data: unknown): HandwritingProfile {
  const c = new Checker();
  if (!c.obj('$', data)) c.throwIfAny();
  const d = data as Record<string, unknown>;
  if (d.format !== PROFILE_FORMAT) c.fail('$.format', `expected "${PROFILE_FORMAT}"`);
  if (d.version !== PROFILE_VERSION) c.fail('$.version', `unsupported version ${String(d.version)}`);
  c.id('$.id', d.id);
  c.str('$.name', d.name, 200);
  c.str('$.createdAt', d.createdAt, 40);
  c.str('$.updatedAt', d.updatedAt, 40);
  if (c.obj('$.consent', d.consent)) c.bool('$.consent.confirmed', d.consent.confirmed);
  if (c.arr('$.styles', d.styles, 100)) d.styles.forEach((s, i) => checkStyle(c, `$.styles[${i}]`, s));
  if (d.collections !== undefined && c.arr('$.collections', d.collections, 200))
    d.collections.forEach((col, i) => {
      const at = `$.collections[${i}]`;
      if (!c.obj(at, col)) return;
      c.id(`${at}.id`, col.id);
      c.str(`${at}.name`, col.name, 200);
      if (c.arr(`${at}.chars`, col.chars, 10_000)) col.chars.forEach((ch, j) => c.str(`${at}.chars[${j}]`, ch, 64));
    });
  c.throwIfAny();
  return data as HandwritingProfile;
}

export function validateStyleExport(data: unknown): StyleExport {
  const c = new Checker();
  if (!c.obj('$', data)) c.throwIfAny();
  const d = data as Record<string, unknown>;
  if (d.format !== STYLE_FORMAT) c.fail('$.format', `expected "${STYLE_FORMAT}"`);
  if (d.version !== PROFILE_VERSION) c.fail('$.version', `unsupported version ${String(d.version)}`);
  checkStyle(c, '$.style', d.style);
  c.throwIfAny();
  return data as StyleExport;
}

/** Canonical export: rounds coordinates to 0.001 mm; keeps unknown `extra` fields. */
export function exportProfile(p: HandwritingProfile): string {
  return JSON.stringify(roundProfile(p));
}

export function exportStyle(style: HandwritingStyle, profileName?: string): string {
  const out: StyleExport = { format: STYLE_FORMAT, version: PROFILE_VERSION, style: roundStyle(style) };
  if (profileName) out.exportedFrom = { profileName };
  return JSON.stringify(out);
}

function roundPoint(p: SamplePoint): SamplePoint {
  return p.map((v, i) => (i < 2 ? round3(v) : i === 2 ? Math.round(v * 10) / 10 : i === 3 ? Math.round(v * 1000) / 1000 : Math.round(v))) as SamplePoint;
}

function roundStyle(s: HandwritingStyle): HandwritingStyle {
  return {
    ...s,
    samples: s.samples.map((smp) => ({ ...smp, strokes: smp.strokes.map((st) => ({ points: st.points.map(roundPoint) })) })),
  };
}

function roundProfile(p: HandwritingProfile): HandwritingProfile {
  return { ...p, styles: p.styles.map(roundStyle) };
}

/**
 * Combine two versions of a profile that were changed apart (two devices, one of them offline).
 * Nothing either side captured is lost: styles, samples and collections are joined by id, and
 * where both versions have the same one, `mine` wins. A sample deleted on only one side comes
 * back, which is the price of never dropping a capture.
 */
export function mergeProfiles(mine: HandwritingProfile, theirs: HandwritingProfile): HandwritingProfile {
  const join = <T extends { id: string }>(a: readonly T[], b: readonly T[]): T[] => {
    const have = new Set(a.map((x) => x.id));
    return [...a, ...b.filter((x) => !have.has(x.id))];
  };
  const theirStyles = new Map(theirs.styles.map((s) => [s.id, s]));
  const styles = join(
    mine.styles.map((s) => {
      const other = theirStyles.get(s.id);
      return other ? { ...s, samples: join(s.samples, other.samples) } : s;
    }),
    theirs.styles,
  );
  const collections = mine.collections || theirs.collections ? join(mine.collections ?? [], theirs.collections ?? []) : undefined;
  const merged: HandwritingProfile = { ...mine, styles, updatedAt: mine.updatedAt > theirs.updatedAt ? mine.updatedAt : theirs.updatedAt };
  if (collections) merged.collections = collections;
  return merged;
}

export function summarizeProfile(p: HandwritingProfile): ProfileSummary {
  return {
    id: p.id,
    name: p.name,
    updatedAt: p.updatedAt,
    styles: p.styles.map((s) => ({
      id: s.id,
      name: s.name,
      sampleCount: s.samples.length,
      graphemeCount: new Set(s.samples.map((x) => x.grapheme)).size,
    })),
  };
}

export const CHARACTER_SETS = {
  lowercase: [...'abcdefghijklmnopqrstuvwxyz'],
  uppercase: [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'],
  digits: [...'0123456789'],
  german: [...'äöüÄÖÜß'],
  punctuation: [...'.,;:!?-–()"\'/'],
  symbols: [...'%&+=@€#*'],
} as const;

export type CharacterSetId = keyof typeof CHARACTER_SETS;

export interface QualityReport {
  totalSamples: number;
  /** Per character: samples, exact samples, target number of variants, and how much the variants differ (mean distance in x-heights; 0 for one sample). */
  graphemes: { grapheme: string; count: number; exactCount: number; target: number; spread: number }[];
  missing: Record<CharacterSetId, string[]>;
  coverage: Record<CharacterSetId, number>;
  duplicates: { a: string; b: string; grapheme: string; distance: number }[];
  /** Samples far from the other samples of their character (at least three): perhaps written by mistake. */
  outliers: { id: string; grapheme: string; distance: number }[];
  approximateShare: number;
  warnings: string[];
}

/** Mean distance between two samples after resampling each to N points along all strokes. */
export function sampleDistance(a: HandwritingSample, b: HandwritingSample, n = 32): number {
  const ra = resampleAll(a, n);
  const rb = resampleAll(b, n);
  let sum = 0;
  for (let i = 0; i < n; i++) sum += Math.hypot(ra[i]![0] - rb[i]![0], ra[i]![1] - rb[i]![1]);
  return sum / n;
}

function resampleAll(s: HandwritingSample, n: number): [number, number][] {
  const pts: [number, number][] = s.strokes.flatMap((st) => st.points.map((p) => [p[0], p[1]] as [number, number]));
  if (pts.length === 0) return Array.from({ length: n }, () => [0, 0]);
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1]! + Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]));
  const total = cum[cum.length - 1]!;
  const out: [number, number][] = [];
  let j = 0;
  for (let k = 0; k < n; k++) {
    const target = total === 0 ? 0 : (k / (n - 1)) * total;
    while (j < pts.length - 2 && cum[j + 1]! < target) j++;
    const seg = cum[j + 1]! - cum[j]!;
    const t = seg > 0 ? (target - cum[j]!) / seg : 0;
    const p0 = pts[j]!;
    const p1 = pts[Math.min(j + 1, pts.length - 1)]!;
    out.push([p0[0] + (p1[0] - p0[0]) * t, p0[1] + (p1[1] - p0[1]) * t]);
  }
  return out;
}

export function qualityReport(style: HandwritingStyle): QualityReport {
  const byG = new Map<string, HandwritingSample[]>();
  for (const s of style.samples) {
    const list = byG.get(s.grapheme) ?? [];
    list.push(s);
    byG.set(s.grapheme, list);
  }
  const missing = {} as Record<CharacterSetId, string[]>;
  const coverage = {} as Record<CharacterSetId, number>;
  for (const [id, chars] of Object.entries(CHARACTER_SETS) as [CharacterSetId, readonly string[]][]) {
    missing[id] = chars.filter((ch) => !byG.has(ch));
    coverage[id] = (chars.length - missing[id].length) / chars.length;
  }
  const duplicates: QualityReport['duplicates'] = [];
  const outliers: QualityReport['outliers'] = [];
  const spread = new Map<string, number>();
  const xh = style.metrics.xHeight;
  for (const [g, list] of byG) {
    // Pairwise distances (at most 40 samples per character are compared).
    const sub = list.slice(0, 40);
    const meanDist = sub.map(() => 0);
    for (let i = 0; i < sub.length; i++)
      for (let j = i + 1; j < sub.length; j++) {
        const d = sampleDistance(sub[i]!, sub[j]!);
        meanDist[i]! += d;
        meanDist[j]! += d;
        if (d < xh * 0.02 && duplicates.length < 200) duplicates.push({ a: sub[i]!.id, b: sub[j]!.id, grapheme: g, distance: d });
      }
    if (sub.length < 2) continue;
    const means = meanDist.map((d) => d / (sub.length - 1));
    spread.set(g, means.reduce((a, b) => a + b, 0) / means.length / xh);
    if (sub.length < 3) continue;
    const median = [...means].sort((a, b) => a - b)[means.length >> 1]!;
    const limit = Math.max(median * 2.5, xh * 0.25);
    sub.forEach((s, i) => {
      if (means[i]! > limit) outliers.push({ id: s.id, grapheme: g, distance: means[i]! });
    });
  }
  const approx = style.samples.filter((s) => !s.source.exact).length;
  const warnings: string[] = [];
  if (style.samples.length === 0) warnings.push('no-samples');
  if (missing.lowercase.length > 0 && style.samples.length > 0) warnings.push('lowercase-incomplete');
  if (duplicates.length) warnings.push('duplicates');
  if (outliers.length) warnings.push('outliers');
  if (style.samples.length && approx / style.samples.length > 0.5) warnings.push('mostly-approximate');
  return {
    totalSamples: style.samples.length,
    graphemes: [...byG.entries()]
      .map(([grapheme, list]) => ({
        grapheme,
        count: list.length,
        exactCount: list.filter((s) => s.source.exact).length,
        target: captureTarget(grapheme),
        spread: spread.get(grapheme) ?? 0,
      }))
      .sort((a, b) => a.grapheme.localeCompare(b.grapheme)),
    missing,
    coverage,
    duplicates,
    outliers,
    approximateShare: style.samples.length ? approx / style.samples.length : 0,
    warnings,
  };
}

/** Writing guide of a capture, in capture pixels (y down). */
export type CaptureGuide =
  | {
      /** Baseline position. */
      baselineY: number;
      /** Distance from the baseline to the x-height line. */
      xHeightPx: number;
      /** Left and right edge of the character on the line; default: its ink. */
      left?: number;
      right?: number;
    }
  | {
      /** A square writing cell for kanji and kana: the sample keeps its place in the cell. */
      cell: { left: number; top: number; size: number };
    };

/** Size of a style's square writing cell in style units. */
export const cellUnitsOf = (m: StyleMetrics): number => m.cellSize ?? m.xHeight * 2.1;

/**
 * Convert raw pointer strokes (pixels, y down) into a normalised sample in style units.
 * On a line: scaled so the guide x-height equals `metrics.xHeight`, baseline at y = 0,
 * the left edge (default: leftmost ink) at x = 0. In a cell: scaled to the style's cell,
 * the cell's left edge at x = 0, its bottom 0.12 cells below the baseline, advance one
 * cell. Timing is made relative to the first point.
 */
export function normalizeCapture(
  rawStrokes: readonly (readonly (readonly number[])[])[],
  guide: CaptureGuide,
  metrics: StyleMetrics,
  grapheme: string,
  source: HandwritingSample['source'] = { type: 'capture', exact: true },
): HandwritingSample {
  const strokes = rawStrokes.filter((s) => s.length > 0);
  if (strokes.length === 0) throw new Error('Nothing was written');
  const cell = 'cell' in guide ? guide.cell : null;
  if (cell && !(cell.size > 0)) throw new Error('The writing cell has no size');
  const k = cell ? cellUnitsOf(metrics) / cell.size : metrics.xHeight / (guide as { xHeightPx: number }).xHeightPx;
  const baselineY = cell ? cell.top + cell.size * 0.88 : (guide as { baselineY: number }).baselineY;
  let minX = Infinity;
  let maxX = -Infinity;
  let t0 = Infinity;
  for (const s of strokes)
    for (const p of s) {
      minX = Math.min(minX, p[0]!);
      maxX = Math.max(maxX, p[0]!);
      if (p.length > 2) t0 = Math.min(t0, p[2]!);
    }
  const left = cell ? cell.left : 'left' in guide && guide.left !== undefined ? guide.left : minX;
  const right = cell ? cell.left + cell.size : 'right' in guide && guide.right !== undefined ? guide.right : maxX;
  const converted = strokes.map((s) => ({
    points: s.map((p) => {
      const out: number[] = [round3((p[0]! - left) * k), round3((p[1]! - baselineY) * k)];
      if (p.length > 2 && Number.isFinite(t0)) out.push(Math.round((p[2]! - t0) * 10) / 10);
      if (p.length > 3) out.push(Math.round(p[3]! * 1000) / 1000);
      if (p.length > 5 && out.length === 4) out.push(Math.round(p[4]!), Math.round(p[5]!));
      return out as SamplePoint;
    }),
  }));
  const first = converted[0]!.points[0]!;
  const lastStroke = converted[converted.length - 1]!.points;
  const last = lastStroke[lastStroke.length - 1]!;
  const g = segmentGraphemes(grapheme);
  return {
    id: newId('smp'),
    grapheme,
    kind: grapheme.includes(' ') || g.length > 3 ? 'word' : g.length > 1 ? 'ligature' : 'glyph',
    strokes: converted,
    advance: round3(Math.max(0, right - left) * k),
    entry: [first[0], first[1]],
    exit: [last[0], last[1]],
    position: 'any',
    weight: 1,
    source,
    createdAt: new Date().toISOString(),
  };
}
