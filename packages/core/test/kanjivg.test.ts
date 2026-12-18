// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { gzipSync, strToU8, zipSync } from 'fflate';
import {
  BUILTIN_FONTS,
  collectPlotPaths,
  createDocument,
  fallbacksFor,
  kanjiVgFont,
  kanjiVgProvider,
  kanjiVgStrokes,
  layoutText,
  readKanjiVg,
  readKanjiVgFile,
  KanjiVgLimitError,
  singleLineProvider,
  validateKanjiVgFont,
  ValidationError,
  type KanjiVgFont,
} from '../src/index.js';

// Synthetic data in KanjiVG's file structure; the coordinates are made up for these tests.
const COMBINED = `<?xml version="1.0" encoding="UTF-8"?>
<kanjivg xmlns:kvg='http://kanjivg.tagaini.net'>
<kanji id="kvg:kanji_04e00">
<g id="kvg:04e00" kvg:element="一">
	<path id="kvg:04e00-s1" kvg:type="㇐" d="M12,55c20,-1 60,-3 86,-4"/>
</g>
</kanji>
<kanji id="kvg:kanji_04e00-Kaisho">
<g id="kvg:04e00-Kaisho"><path id="kvg:04e00-Kaisho-s1" d="M10,50L99,50"/></g>
</kanji>
<kanji id="kvg:kanji_04e8c">
<g id="kvg:04e8c" kvg:element="二">
	<path id="kvg:04e8c-s2" kvg:type="㇐" d="M8,82c25,-2 65,-3 93,-2"/>
	<path id="kvg:04e8c-s1" kvg:type="㇐" d="M24,30c18,-1 40,-2 60,-2"/>
</g>
</kanji>
<kanji id="kvg:kanji_0304b">
<g id="kvg:0304b" kvg:element="か">
	<path id="kvg:0304b-s1" d="M20,40c20,-2 40,-4 45,8c3,15 -2,35 -12,40"/>
	<path id="kvg:0304b-s2" d="M40,20c-4,25 -12,55 -22,70"/>
	<path id="kvg:0304b-s3" d="M75,30c8,8 14,18 16,28"/>
</g>
</kanji>
<kanji id="kvg:kanji_04e09">
<g id="kvg:04e09"><path id="kvg:04e09-s1" d="M10,10<script>"/></g>
</kanji>
</kanjivg>`;

const SVG_FILE = (hex: string, paths: string[]) => `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="109" height="109" viewBox="0 0 109 109">
<g id="kvg:StrokePaths_${hex}" style="fill:none;stroke:#000000;stroke-width:3;">
<g id="kvg:${hex}">
${paths.map((d, i) => `\t<path id="kvg:${hex}-s${i + 1}" d="${d}"/>`).join('\n')}
</g>
</g>
<g id="kvg:StrokeNumbers_${hex}" style="font-size:8;fill:#808080">
${paths.map((_, i) => `\t<text transform="matrix(1 0 0 1 10 ${20 + i * 10})">${i + 1}</text>`).join('\n')}
</g>
</svg>`;

describe('KanjiVG import (local copy)', () => {
  it('reads the combined file in stroke order and leaves out variants and unusable data', () => {
    const r = readKanjiVg(COMBINED);
    expect([...r.glyphs.keys()]).toEqual(['一', '二', 'か']);
    expect(r.glyphs.get('二')).toEqual(['M24,30c18,-1 40,-2 60,-2', 'M8,82c25,-2 65,-3 93,-2']);
    expect(r.variants).toBe(1);
    expect(r.rejected).toEqual(['三']);
  });

  it('reads single SVG files, gzip and zip archives', () => {
    const svg = SVG_FILE('053e3', ['M50,10L50,100', 'M10,50L100,50']);
    expect([...readKanjiVg(svg).glyphs.keys()]).toEqual(['口']);
    expect(readKanjiVgFile(gzipSync(strToU8(COMBINED))).glyphs.size).toBe(3);
    const zip = zipSync({
      'kanjivg-main/kanji/053e3.svg': strToU8(svg),
      'kanjivg-main/kanji/04eba.svg': strToU8(SVG_FILE('04eba', ['M50,10c-5,30 -20,60 -40,80', 'M52,40c10,20 25,40 45,50'])),
      'kanjivg-main/kanji/04eba-Kaisho.svg': strToU8(SVG_FILE('04eba-Kaisho', ['M1,1L2,2'])),
      'kanjivg-main/README.md': strToU8('not read'),
    });
    const z = readKanjiVgFile(zip);
    expect([...z.glyphs.keys()].sort()).toEqual(['人', '口']);
    expect(z.variants).toBe(1);
  });

  it('stops unpacking archives that grow too large', () => {
    const bomb = gzipSync(new Uint8Array(2_000_000));
    expect(bomb.length).toBeLessThan(10_000);
    expect(() => readKanjiVgFile(bomb, { maxInputBytes: 1e6, maxUnpackedBytes: 100_000 })).toThrow(ValidationError);
    const zip = zipSync({ 'a.svg': new Uint8Array(200_000), 'b.svg': new Uint8Array(200_000) });
    expect(() => readKanjiVgFile(zip, { maxInputBytes: 1e6, maxUnpackedBytes: 300_000 })).toThrow(ValidationError);
    expect(() => readKanjiVgFile(new Uint8Array(2000), { maxInputBytes: 1000, maxUnpackedBytes: 1000 })).toThrow(KanjiVgLimitError);
    const e = (() => {
      try {
        readKanjiVgFile(gzipSync(new Uint8Array(3 * 1024 * 1024)), { maxInputBytes: 1e7, maxUnpackedBytes: 2 * 1024 * 1024 });
      } catch (err) {
        return err as KanjiVgLimitError;
      }
    })();
    expect([e?.code, e?.limit]).toEqual(['too-large', 2]);
  });

  it('keeps truncated XML tags separate from subsequent valid entries', () => {
    const incomplete = '<kanji id="kvg:kanji_0304c">';
    expect(readKanjiVg(incomplete.repeat(2000)).glyphs.size).toBe(0);
    expect(readKanjiVg(incomplete + COMBINED).glyphs.has('が')).toBe(false);
    expect(readKanjiVg(incomplete + COMBINED).glyphs.has('一')).toBe(true);
    expect(readKanjiVg('<g <g id="kvg:StrokePaths_04e00"><path id="kvg:04e00-s1" d="M1 1L2 2"/>').glyphs.has('一')).toBe(true);
  });

  it('validates stored data', () => {
    const font = kanjiVgFont(readKanjiVg(COMBINED), 'kanjivg-test.xml', '2026-12-17T00:00:00.000Z');
    expect(validateKanjiVgFont(JSON.parse(JSON.stringify(font)))).toEqual(font);
    const bad = (glyphs: Record<string, unknown>) => () => validateKanjiVgFont({ ...font, glyphs });
    expect(bad({ 一: ['M0,0<script>'] })).toThrow(ValidationError);
    expect(bad({ a: ['M0,0L1,1'] })).toThrow(ValidationError);
    expect(bad({ 一: Array.from({ length: 81 }, () => 'M0,0L1,1') })).toThrow(ValidationError);
    expect(() => validateKanjiVgFont({ ...font, format: 'other' })).toThrow(ValidationError);
  });

  const font: KanjiVgFont = kanjiVgFont(readKanjiVg(COMBINED), 'kanjivg-test.xml', '2026-12-17T00:00:00.000Z');
  const kv = kanjiVgProvider(font);

  it('gives strokes in writing order and direction for stroke-order hints', () => {
    const s = kanjiVgStrokes(font, '二')!;
    expect(s).toHaveLength(2);
    expect(s[0]![0]).toEqual([24, 30]);
    expect(s[1]![0]).toEqual([8, 82]);
    expect(s[1]!.at(-1)![0]).toBeCloseTo(101, 6);
    expect(kanjiVgStrokes(font, '漢')).toBeNull();
  });

  it('is tried before the bundled Japanese font and reported as fallback', () => {
    const latin = singleLineProvider(BUILTIN_FONTS.hersheySans!);
    const r = layoutText('一日か', latin, { xHeight: 3, width: 0, preset: 'exact', fallback: fallbacksFor('hersheySans', [kv]) });
    expect(r.glyphs.map((g) => g.resolution)).toEqual(['fallback', 'fallback', 'fallback']);
    expect(r.glyphs.map((g) => g.variantId)).toEqual(['kanjivg:一', 'hersheyJapanese:日', 'kanjivg:か']);
    expect(r.fallbackUsed).toEqual(['一', '日', 'か']);
    // Without the import, 一 comes from the bundled font, and か too.
    expect(layoutText('一か', latin, { xHeight: 3, width: 0, preset: 'exact', fallback: fallbacksFor('hersheySans') }).glyphs.map((g) => g.variantId)).toEqual(['hersheyJapanese:一', 'hersheyJapanese:か']);
  });

  it('reaches the plot through the resolver, so preview and plot match', () => {
    // 口 is not among the bundled font's kanji.
    const box = kanjiVgProvider(kanjiVgFont(readKanjiVg(SVG_FILE('053e3', ['M20,20L20,90', 'M20,20L90,20L90,90', 'M20,88L90,88'])), 'x.svg', '2026-12-17T00:00:00.000Z'));
    const doc = createDocument('t');
    doc.pages[0]!.layers[0]!.objects.push({
      id: 'txt',
      type: 'text',
      text: '口',
      font: { kind: 'single-line', fontId: 'hersheySans' },
      xHeight: 3,
      width: 0,
      align: 'left',
      lineHeight: 1,
      variation: { preset: 'exact', intensity: 0, seed: 1 },
      transform: { x: 20, y: 30, rotation: 0, scaleX: 1, scaleY: 1 },
    });
    const without = collectPlotPaths(doc, 0, { getStyle: () => undefined });
    const withKv = collectPlotPaths(doc, 0, { getStyle: () => undefined, fallbacks: [box] });
    expect(without.paths).toHaveLength(0);
    expect(withKv.paths).toHaveLength(3);
    expect(withKv.warnings.map((w) => w.code)).toContain('fallback-font');
    // Writing direction is kept: the first stroke runs downwards, the last one to the right.
    const first = withKv.paths[0]!.points;
    const last = withKv.paths[2]!.points;
    expect(first.at(-1)![1]).toBeGreaterThan(first[0]![1]);
    expect(last.at(-1)![0]).toBeGreaterThan(last[0]![0]);
  });
});
