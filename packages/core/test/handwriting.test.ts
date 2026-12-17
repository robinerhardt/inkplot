// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import {
  BUILTIN_FONTS,
  createProfile,
  exportProfile,
  exportStyle,
  handwritingProvider,
  layoutText,
  mergeProfiles,
  normalizeCapture,
  qualityReport,
  segmentGraphemes,
  singleLineProvider,
  validateProfile,
  validateStyleExport,
  ValidationError,
  type HandwritingSample,
  type HandwritingStyle,
} from '../src/index.js';

/** Synthetic glyph: a small zig-zag whose shape encodes the variant number. */
function sample(grapheme: string, variant: number, opts: Partial<HandwritingSample> = {}): HandwritingSample {
  const w = 2 + grapheme.length * 1.5;
  return {
    id: `smp_${grapheme.codePointAt(0)}_${grapheme.length}_${variant}`,
    grapheme,
    kind: grapheme.length > 1 ? 'ligature' : 'glyph',
    strokes: [{ points: [[0, 0], [w / 2, -3 - variant * 0.1], [w, 0]] }],
    advance: w,
    entry: [0, 0],
    exit: [w, 0],
    position: 'any',
    weight: 1,
    source: { type: 'capture', exact: true },
    createdAt: '2026-01-01T00:00:00.000Z',
    ...opts,
  };
}

function styleWith(chars: string, variants = 5, extra: HandwritingSample[] = []): HandwritingStyle {
  const samples: HandwritingSample[] = [];
  for (const ch of segmentGraphemes(chars)) for (let v = 0; v < variants; v++) samples.push(sample(ch, v));
  return {
    id: 'style_test',
    name: 'Test',
    metrics: { xHeight: 3, capHeight: 4.5, ascender: 5, descender: 2, wordSpacing: 2, letterSpacing: 0.3, lineHeight: 9 },
    samples: [...samples, ...extra],
  };
}

describe('text layout engine', () => {
  const style = styleWith('abcdefghijklmnopqrstuvwxyzäöüß');
  const provider = handwritingProvider(style);

  it('is reproducible for the same seed and differs for another seed', () => {
    const opts = { xHeight: 3, width: 100, preset: 'natural' as const, seed: 1234 };
    const a = layoutText('hallo welt', provider, opts);
    const b = layoutText('hallo welt', provider, opts);
    const c = layoutText('hallo welt', provider, { ...opts, seed: 99 });
    expect(b.strokes).toEqual(a.strokes);
    expect(c.strokes).not.toEqual(a.strokes);
  });

  it('avoids repeating the same variant for consecutive uses of a letter', () => {
    const r = layoutText('aaaaaaaaaaaaaaaaaaaa', provider, { xHeight: 3, width: 0, preset: 'consistent', seed: 5 });
    const ids = r.glyphs.map((g) => g.variantId);
    for (let i = 1; i < ids.length; i++) expect(ids[i]).not.toBe(ids[i - 1]);
    // With 5 variants and a window of 3, no variant repeats within any 4 consecutive glyphs.
    for (let i = 3; i < ids.length; i++) expect(new Set(ids.slice(i - 3, i + 1)).size).toBe(4);
  });

  it('keeps preset "consistent" free of geometric jitter', () => {
    const r = layoutText('abc', provider, { xHeight: 3, width: 0, preset: 'consistent', seed: 1 });
    // All glyph origins sit on the same baseline.
    expect(new Set(r.glyphs.map((g) => g.y.toFixed(6))).size).toBe(1);
  });

  it('variation stays small relative to x-height for "natural"', () => {
    const r = layoutText('abcdefghij abcdefghij abcdefghij', provider, { xHeight: 3, width: 0, preset: 'natural', seed: 3 });
    const ys = r.glyphs.map((g) => g.y);
    expect(Math.max(...ys) - Math.min(...ys)).toBeLessThan(3 * 0.5);
  });

  it('wraps lines to the box width', () => {
    const r = layoutText('abc abc abc abc abc abc abc abc', provider, { xHeight: 3, width: 40, preset: 'consistent', seed: 1 });
    expect(r.lineCount).toBeGreaterThan(1);
    for (const s of r.strokes) for (const p of s) expect(p[0]).toBeLessThanOrEqual(40 + 1e-6);
  });

  it('respects explicit newlines and alignment', () => {
    const left = layoutText('ab\nab', provider, { xHeight: 3, width: 60, align: 'left', preset: 'consistent', seed: 1 });
    const right = layoutText('ab\nab', provider, { xHeight: 3, width: 60, align: 'right', preset: 'consistent', seed: 1 });
    expect(left.lineCount).toBe(2);
    expect(Math.max(...right.strokes.flat().map((p) => p[0]))).toBeCloseTo(60, 0);
  });

  it('prefers the longest available unit (ligature / word samples)', () => {
    const s = styleWith('ch', 3, [sample('ch', 0), sample('ch', 1)]);
    const r = layoutText('ch', handwritingProvider(s), { xHeight: 3, width: 0, preset: 'consistent', seed: 1 });
    expect(r.glyphs).toHaveLength(1);
    expect(r.glyphs[0]!.unit).toBe('ch');
  });

  it('uses positional variants when available', () => {
    const s = styleWith('e', 4, [sample('e', 9, { id: 'final_e', position: 'final' })]);
    const r = layoutText('ee', handwritingProvider(s), { xHeight: 3, width: 0, preset: 'consistent', seed: 1 });
    expect(r.glyphs[1]!.variantId).toBe('final_e');
  });

  it('reports missing graphemes and uses the single-line fallback only when given', () => {
    const fallback = singleLineProvider(BUILTIN_FONTS.hersheySans!);
    const without = layoutText('aQb', provider, { xHeight: 3, width: 0, seed: 1 });
    expect(without.missing).toEqual(['Q']);
    expect(without.glyphs.map((g) => g.unit)).toEqual(['a', 'b']);
    const withFb = layoutText('aQb', provider, { xHeight: 3, width: 0, seed: 1, fallback });
    expect(withFb.fallbackUsed).toEqual(['Q']);
    expect(withFb.glyphs[1]!.fallback).toBe(true);
  });

  it('treats combining sequences as one grapheme (a + U+0308 = ä)', () => {
    const r = layoutText('ä', provider, { xHeight: 3, width: 0, seed: 1 });
    expect(r.missing).toEqual([]);
    expect(r.glyphs[0]!.unit).toBe('ä');
  });

  it('joins glyphs inside a word only when asked and when the samples mark joins', () => {
    const joined = styleWith('ab', 2).samples.map((smp) => ({ ...smp, joins: { entry: true, exit: true } }));
    const p = handwritingProvider({ ...styleWith('', 0), samples: joined });
    const r = layoutText('ab', p, { xHeight: 3, width: 0, preset: 'consistent', seed: 1, connect: true });
    expect(r.strokes).toHaveLength(1); // both glyphs drawn without a pen lift
    expect(r.glyphs[1]!.joined).toBe(true);
    expect(layoutText('a b', p, { xHeight: 3, width: 0, preset: 'consistent', seed: 1, connect: true }).strokes).toHaveLength(2); // never across words
    expect(layoutText('ab', p, { xHeight: 3, width: 0, preset: 'consistent', seed: 1 }).strokes).toHaveLength(2); // off by default
    expect(layoutText('ab', provider, { xHeight: 3, width: 0, preset: 'consistent', seed: 1, connect: true }).strokes).toHaveLength(2); // zig-zags end on a downstroke
  });

  it('scales glyphs to the requested x-height', () => {
    const h = (xHeight: number) => {
      const ys = layoutText('a', provider, { xHeight, width: 0, preset: 'consistent', seed: 1 }).strokes.flat().map((p) => p[1]);
      return Math.max(...ys) - Math.min(...ys);
    };
    // Same seed → same variant; doubling the x-height doubles the glyph (style x-height is 3 units).
    expect(h(6) / h(3)).toBeCloseTo(2, 9);
    expect(h(3)).toBeGreaterThanOrEqual(3);
  });
});

describe('single-line fonts', () => {
  const p = singleLineProvider(BUILTIN_FONTS.hersheySans!);
  it('renders ASCII and synthesises German umlauts and ß', () => {
    const r = layoutText('Grüße, Ärger', p, { xHeight: 3, width: 0, seed: 1, preset: 'consistent' });
    expect(r.missing).toEqual([]);
    expect(r.strokes.length).toBeGreaterThan(10);
  });
  it('places the x-height correctly', () => {
    const r = layoutText('x', p, { xHeight: 4, width: 0, seed: 1, preset: 'consistent' });
    const ys = r.strokes.flat().map((q) => q[1]);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(4, 5);
  });
});

describe('handwriting profiles', () => {
  it('round-trips through export and validation losslessly', () => {
    const p = createProfile('Alex Example', { confirmed: true, date: '2026-12-17' });
    p.styles[0]!.samples.push(sample('a', 0, { strokes: [{ points: [[0, 0, 0, 0.5], [1.23456, -2.5, 16.7, 0.75]] }] }));
    p.extra = { custom: 'kept' };
    const json = exportProfile(p);
    const back = validateProfile(JSON.parse(json));
    expect(back.styles[0]!.samples[0]!.strokes[0]!.points[1]).toEqual([1.235, -2.5, 16.7, 0.75]);
    expect(back.extra).toEqual({ custom: 'kept' });
    expect(exportProfile(back)).toBe(json);
  });

  it('exports and validates a single style', () => {
    const s = styleWith('ab', 2);
    const parsed = validateStyleExport(JSON.parse(exportStyle(s, 'Alex Example')));
    expect(parsed.style.samples).toHaveLength(4);
  });

  it('rejects malformed profiles with useful messages', () => {
    expect(() => validateProfile({ format: 'inkplot-profile', version: 1 })).toThrow(ValidationError);
    const p = createProfile('X', { confirmed: true });
    p.styles[0]!.samples.push(sample('a', 0, { strokes: [] }));
    try {
      validateProfile(JSON.parse(JSON.stringify(p)));
      expect.unreachable();
    } catch (e) {
      expect((e as ValidationError).issues.join()).toMatch(/at least one stroke/);
    }
    expect(() => validateProfile({ ...createProfile('X', { confirmed: true }), id: '../../etc/passwd' })).toThrow(/invalid id/);
  });

  it('joins two versions of a profile changed apart without losing a capture', () => {
    const base = createProfile('Alex Example', { confirmed: true, date: '2026-12-17' });
    base.styles[0]!.samples.push(sample('a', 0));
    const mine = structuredClone(base);
    mine.name = 'Alex (iPad)';
    mine.updatedAt = '2026-12-18T10:00:00.000Z';
    mine.styles[0]!.samples.push(sample('b', 0), sample('a', 1));
    mine.styles[0]!.samples[0]!.weight = 0.5;
    const theirs = structuredClone(base);
    theirs.updatedAt = '2026-12-19T10:00:00.000Z';
    theirs.styles[0]!.samples.push(sample('c', 0), sample('a', 1, { weight: 2 }));
    theirs.styles.push({ ...styleWith('x', 1), id: 'style_desk', name: 'Desk' });
    theirs.collections = [{ id: 'col_names', name: 'Names', chars: ['A', 'B'] }];

    const merged = mergeProfiles(mine, theirs);
    expect(merged.name).toBe('Alex (iPad)');
    expect(merged.updatedAt).toBe('2026-12-19T10:00:00.000Z');
    expect(merged.styles.map((s) => s.id)).toEqual([base.styles[0]!.id, 'style_desk']);
    const samples = merged.styles[0]!.samples;
    expect(samples.map((s) => s.id)).toEqual([sample('a', 0).id, sample('b', 0).id, sample('a', 1).id, sample('c', 0).id]);
    // Where both sides have a sample, this side's version stays.
    expect(samples[0]!.weight).toBe(0.5);
    expect(samples[2]!.weight).toBe(1);
    expect(merged.collections).toEqual(theirs.collections);
    expect(validateProfile(JSON.parse(exportProfile(merged)))).toEqual(merged);
    // Nothing to join: the same profile back, and no collections field appears from nowhere.
    expect(mergeProfiles(base, base)).toEqual(base);
    expect('collections' in mergeProfiles(base, base)).toBe(false);
  });

  it('keeps pen tilt with pressure, and rejects tilt that is incomplete or out of range', () => {
    const style = styleWith('', 0);
    const s = normalizeCapture([[[100, 200, 1000, 0.5, 20.4, -10.6], [130, 140, 1016, 0.6, 21, -9]]], { baselineY: 200, xHeightPx: 60 }, style.metrics, 'a');
    expect(s.strokes[0]!.points).toEqual([
      [0, 0, 0, 0.5, 20, -11],
      [1.5, -3, 16, 0.6, 21, -9],
    ]);
    const p = createProfile('Alex Example', { confirmed: true });
    p.styles[0]!.samples.push(s);
    expect(validateProfile(JSON.parse(exportProfile(p))).styles[0]!.samples[0]!.strokes[0]!.points[0]).toEqual([0, 0, 0, 0.5, 20, -11]);
    for (const bad of [[0, 0, 0, 0.5, 20], [0, 0, 0, 0.5, 20, 95], [0, 0, 0, 0.5, 1, 2, 3]]) {
      const q = createProfile('X', { confirmed: true });
      q.styles[0]!.samples.push(sample('a', 0, { strokes: [{ points: [bad as never] }] }));
      expect(() => validateProfile(JSON.parse(JSON.stringify(q)))).toThrow(ValidationError);
    }
  });

  it('normalises captured pointer strokes to style units', () => {
    const style = styleWith('', 0);
    const raw = [[[100, 200, 1000, 0.5], [130, 140, 1016, 0.6]], [[140, 200, 1100]]];
    const s = normalizeCapture(raw, { baselineY: 200, xHeightPx: 60 }, style.metrics, 'a');
    // xHeight 3 mm ↔ 60 px → 0.05 mm/px
    expect(s.strokes[0]!.points[0]).toEqual([0, 0, 0, 0.5]);
    expect(s.strokes[0]!.points[1]).toEqual([1.5, -3, 16, 0.6]);
    expect(s.advance).toBe(2);
    expect(s.exit).toEqual([2, 0]);
  });

  it('quality report counts coverage, variants and duplicates', () => {
    const s = styleWith('abc', 3, [sample('a', 0, { id: 'dup' })]);
    const q = qualityReport(s);
    expect(q.coverage.lowercase).toBeCloseTo(3 / 26);
    expect(q.missing.german).toContain('ß');
    expect(q.graphemes.find((g) => g.grapheme === 'a')!.count).toBe(4);
    expect(q.duplicates.some((d) => d.b === 'dup' || d.a === 'dup')).toBe(true);
  });
});
