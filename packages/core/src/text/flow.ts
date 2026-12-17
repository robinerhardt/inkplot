// SPDX-License-Identifier: AGPL-3.0-only
import { layoutText, textGraphemes, type GlyphProvider, type LayoutOptions, type TextLayout } from './layout.js';

export interface FlowPart {
  /** This part's text; all parts joined give the original text. */
  text: string;
  /** The part continues a paragraph of the previous part (no first-line indent). */
  continued: boolean;
  layout: TextLayout;
}

export interface FlowResult {
  parts: FlowPart[];
  /** False when `maxParts` boxes were not enough for the whole text. */
  complete: boolean;
}

/**
 * Flow text through a series of boxes (for example one per page): box `i` takes the lines that
 * fit it (by `boxHeight`, or by `width` for vertical text) and the next box continues where it
 * stopped. Parts break between lines only, so joining them gives the text back; blank lines at a
 * break stay at the end of the earlier part. Each part is checked on its own, because its last
 * glyph no longer has a neighbour that could change the choice of variant.
 */
export function flowText(text: string, provider: GlyphProvider, box: (i: number) => LayoutOptions, maxParts = 200): FlowResult {
  const parts: FlowPart[] = [];
  let gs = textGraphemes(text);
  let continued = false;
  for (let i = 0; i < maxParts; i++) {
    const opts: LayoutOptions = { ...box(i), continued };
    const rest = gs.join('');
    const first = layoutText(rest, provider, { ...opts, truncate: true });
    if (first.rest === undefined) {
      parts.push({ text: rest, continued, layout: layoutText(rest, provider, opts) });
      return { parts, complete: true };
    }
    let cut = first.rest;
    let layout = layoutText(gs.slice(0, cut).join(''), provider, opts);
    for (let guard = 0; layout.rest !== undefined && layout.rest > 0 && layout.rest < cut && guard < 20; guard++) {
      cut = layout.rest;
      layout = layoutText(gs.slice(0, cut).join(''), provider, opts);
    }
    parts.push({ text: gs.slice(0, cut).join(''), continued, layout });
    continued = gs[cut - 1] !== '\n';
    gs = gs.slice(cut);
    if (!gs.length) return { parts, complete: true };
  }
  return { parts, complete: false };
}
