// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { detectLang, formatDay, formatNumber, LANGUAGES, makeT, type MessageKey } from './i18n';
import source from './i18n.ts?raw';

/** The entries of one dictionary, read from the source so that missing keys show up by name. */
function dictionary(name: string): Map<string, string> {
  const start = source.indexOf(`const ${name}`);
  const body = source.slice(start, source.indexOf('\n};', start));
  const out = new Map<string, string>();
  for (const m of body.matchAll(/^ {2}'([^']+)': '((?:[^'\\]|\\.)*)',$/gm)) out.set(m[1]!, m[2]!);
  return out;
}
const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe('translations', () => {
  const en = dictionary('en');
  const plural = (k: string) => k.endsWith('_one');

  it('reads every English entry', () => {
    expect(en.size).toBeGreaterThan(600);
  });

  for (const lang of ['de', 'ja'] as const) {
    it(`${lang} translates every message with the same placeholders`, () => {
      const dict = dictionary(lang);
      for (const [key, text] of en) {
        // Japanese has no singular forms; the general message is used for n = 1.
        if (lang === 'ja' && plural(key)) continue;
        expect(dict.get(key), key).toBeTruthy();
        expect(placeholders(dict.get(key)!), key).toEqual(placeholders(text));
      }
      for (const key of dict.keys()) expect(en.has(key), key).toBe(true);
    });
  }

  it('keeps Japanese free of half-width punctuation inside sentences', () => {
    for (const [key, text] of dictionary('ja')) {
      // "。" and "、" belong in Japanese prose; ASCII commas or full stops after kana or kanji are slips.
      expect(/[぀-ヿ一-鿿][,.](?!\d)/.test(text), `${key}: ${text}`).toBe(false);
    }
  });

  it('uses the general Japanese message for one item', () => {
    const t = makeT('ja');
    expect(t('import.pdf.shapes', { n: 1 })).toBe('1個の図形がプロットできる線になります。');
    expect(makeT('de')('import.pdf.shapes', { n: 1 })).not.toContain('{n}');
    expect(t('missing.key' as MessageKey)).toBe('missing.key');
  });

  it('offers each language under its own name', () => {
    expect(LANGUAGES.map((l) => l.label)).toEqual(['English', 'Deutsch', '日本語']);
  });
});

describe('language detection and formatting', () => {
  it('picks the interface language from the browser', () => {
    expect(detectLang('ja-JP')).toBe('ja');
    expect(detectLang('ja')).toBe('ja');
    expect(detectLang('de-AT')).toBe('de');
    expect(detectLang('en-US')).toBe('en');
    expect(detectLang('fr-FR')).toBe('en');
    expect(detectLang(undefined)).toBe('en');
  });

  it('formats numbers and days the way each language writes them', () => {
    expect(formatNumber('ja', 1234.56, 1)).toBe('1,234.6');
    expect(formatNumber('de', 1234.56, 1)).toBe('1.234,6');
    expect(formatDay('ja', '2026-12-17T12:00:00Z')).toBe('2026/12/17');
    expect(formatDay('de', '2026-12-17T12:00:00Z')).toBe('17.12.2026');
  });
});
