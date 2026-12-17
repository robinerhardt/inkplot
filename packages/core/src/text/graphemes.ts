// SPDX-License-Identifier: AGPL-3.0-only
/** Unicode grapheme segmentation (keeps "ä" written as a + U+0308 together). */

let segmenter: Intl.Segmenter | null = null;

export function segmentGraphemes(text: string): string[] {
  const normalized = text.normalize('NFC');
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    segmenter ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' });
    return Array.from(segmenter.segment(normalized), (s) => s.segment);
  }
  return Array.from(normalized);
}
