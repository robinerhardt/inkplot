// SPDX-License-Identifier: AGPL-3.0-only
import { charClass } from '../text/script.js';

/** Frequent letters (German and English) and kana, which deserve more variants. */
const FREQUENT_LATIN = new Set([...'enisratdhulcgmobwfkzvpyENISRATDHUL']);
const FREQUENT_KANA = new Set([...'のにはをたてがでとしいるかもなっ']);

/**
 * How many variants of a character a style should have: more for frequent letters and
 * kana, fewer for kanji, and more for characters a text uses often.
 */
export function captureTarget(g: string, uses = 0): number {
  const cls = charClass(g);
  const base = FREQUENT_LATIN.has(g) ? 12 : cls === 'han' ? 3 : FREQUENT_KANA.has(g) ? 8 : cls === 'kana' ? 4 : 5;
  return uses > 0 ? Math.max(base, Math.min(12, Math.ceil(uses / 3))) : base;
}
