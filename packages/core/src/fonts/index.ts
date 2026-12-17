// SPDX-License-Identifier: AGPL-3.0-only
import { hersheySans } from './data/hersheySans.js';
import { hersheyScript } from './data/hersheyScript.js';
import { hersheyJapanese } from './data/hersheyJapanese.js';
import type { SingleLineFont } from './single-line.js';

export { getSingleLineGlyph, type SingleLineFont, type SingleLineGlyph } from './single-line.js';

/** Fonts bundled with InkPlot. All are single-line (open path) fonts suitable for pens. */
export const BUILTIN_FONTS: Record<string, SingleLineFont> = {
  [hersheySans.id]: hersheySans,
  [hersheyScript.id]: hersheyScript,
  [hersheyJapanese.id]: hersheyJapanese,
};

export const DEFAULT_FONT_ID = hersheySans.id;

/** Fonts that draw characters the chosen font or handwriting lacks, in this order. Always reported as fallback. */
export const FALLBACK_FONT_IDS: readonly string[] = [hersheySans.id, hersheyJapanese.id];
/** The bundled font for kana and a few kanji; imported kanji fonts are tried before it. */
export const JAPANESE_FALLBACK_ID = hersheyJapanese.id;
