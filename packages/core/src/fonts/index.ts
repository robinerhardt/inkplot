// SPDX-License-Identifier: AGPL-3.0-only
import { hersheySans } from './data/hersheySans.js';
import { hersheyScript } from './data/hersheyScript.js';
import type { SingleLineFont } from './single-line.js';

export { getSingleLineGlyph, type SingleLineFont, type SingleLineGlyph } from './single-line.js';

/** Fonts bundled with InkPlot. All are single-line (open path) fonts suitable for pens. */
export const BUILTIN_FONTS: Record<string, SingleLineFont> = {
  [hersheySans.id]: hersheySans,
  [hersheyScript.id]: hersheyScript,
};

export const DEFAULT_FONT_ID = hersheySans.id;
