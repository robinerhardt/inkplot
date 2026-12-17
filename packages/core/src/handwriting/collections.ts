// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Character collections for handwriting training: the Latin sets, kana, Japanese
 * punctuation, kanji by school grade and the Jōyō / Jinmeiyō lists, plus collections
 * the writer makes from any text.
 */
import { parseRuby, textGraphemes } from '../text/layout.js';
import { JINMEIYO_KANJI, JINMEIYO_VARIANTS, KANJI_BY_GRADE, KANJI_SECONDARY } from './data/kanji.js';
import { CHARACTER_SETS } from './profile.js';
import type { CustomCollection } from './types.js';

export type CollectionGroup = 'latin' | 'japanese' | 'kanji';

export interface CharacterCollection {
  id: string;
  group: CollectionGroup;
  chars: readonly string[];
}

const HIRAGANA = [
  ...'あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわをん',
  ...'がぎぐげござじずぜぞだぢづでどばびぶべぼぱぴぷぺぽ',
  ...'ぁぃぅぇぉっゃゅょゎ',
];
const toKatakana = (s: readonly string[]) => s.map((c) => String.fromCodePoint(c.codePointAt(0)! + 0x60));

export const BUILTIN_COLLECTIONS: readonly CharacterCollection[] = [
  ...(Object.entries(CHARACTER_SETS) as [string, readonly string[]][]).map(([id, chars]) => ({ id, group: 'latin' as const, chars })),
  { id: 'combos', group: 'latin', chars: ['th', 'he', 'in', 'er', 'an', 'en', 'ch', 'sch', 'ie', 'ei', 'st', 'nd', 'ck', 'll', 'ss', 'tt'] },
  { id: 'words', group: 'latin', chars: ['und', 'der', 'die', 'das', 'ist', 'the', 'and', 'of', 'to', 'is'] },
  { id: 'hiragana', group: 'japanese', chars: HIRAGANA },
  { id: 'katakana', group: 'japanese', chars: [...toKatakana(HIRAGANA), ...'ヴヵヶ'] },
  { id: 'jpunct', group: 'japanese', chars: [...'、。・ー〜「」『』（）【】！？…々ゝゞヽヾ〆〇※〒'] },
  ...KANJI_BY_GRADE.map((s, i) => ({ id: `grade${i + 1}`, group: 'kanji' as const, chars: [...s] })),
  { id: 'secondary', group: 'kanji', chars: [...KANJI_SECONDARY] },
  { id: 'jinmeiyo', group: 'kanji', chars: [...JINMEIYO_KANJI] },
  { id: 'jinmeiyoVariants', group: 'kanji', chars: [...JINMEIYO_VARIANTS] },
];

export function builtinCollection(id: string): CharacterCollection | undefined {
  return BUILTIN_COLLECTIONS.find((c) => c.id === id);
}

/** The school grade (1–6) in which a kanji is taught in Japan, or null. */
export function kanjiGrade(g: string): number | null {
  const i = KANJI_BY_GRADE.findIndex((s) => s.includes(g));
  return i >= 0 ? i + 1 : null;
}

/**
 * How often each grapheme is written in a text, in order of first use. Whitespace and
 * furigana notation (｜《》) are left out; the readings themselves count.
 */
export function textUsage(text: string): Map<string, number> {
  const gs = textGraphemes(text.normalize('NFC'));
  const notation = rubyNotation(gs);
  const uses = new Map<string, number>();
  gs.forEach((g, i) => {
    if (notation.has(i) || /^\s+$/u.test(g) || /^\p{C}+$/u.test(g)) return;
    uses.set(g, (uses.get(g) ?? 0) + 1);
  });
  return uses;
}

/** Indices of furigana notation (｜《》) in a text's graphemes, not of the readings. */
export function rubyNotation(gs: readonly string[]): Set<number> {
  const { spans, hidden } = parseRuby(gs);
  const out = new Set(hidden);
  for (const s of spans) for (let r = s.rubyStart; r <= s.rubyEnd; r++) out.delete(r);
  return out;
}

/** A collection made by the writer from any text: its characters, each once, in order of first use. */
export function makeCustomCollection(id: string, name: string, text: string): CustomCollection {
  return { id, name: name.trim().slice(0, 200) || 'Collection', chars: [...textUsage(text).keys()].slice(0, 10_000) };
}
