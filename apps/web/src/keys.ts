// SPDX-License-Identifier: AGPL-3.0-only

/** The parts of a DOM or React keyboard event that tell whether an input method is composing. */
export interface KeyEventLike {
  key?: string;
  isComposing?: boolean;
  keyCode?: number;
  nativeEvent?: { isComposing?: boolean; keyCode?: number };
}

/**
 * True while an input method editor (IME), e.g. for Japanese, is composing text. Enter then
 * confirms a conversion and Escape cancels it, so neither may trigger an action of ours.
 * Safari sends the keydown that confirms a conversion with isComposing = false but keyCode 229.
 */
export function isComposing(e: KeyEventLike): boolean {
  const n = e.nativeEvent ?? e;
  return n.isComposing === true || n.keyCode === 229;
}

/** Enter pressed to act, not to confirm an IME conversion. */
export const isEnter = (e: KeyEventLike): boolean => e.key === 'Enter' && !isComposing(e);

/** Escape pressed to cancel or close, not to cancel an IME conversion. */
export const isEscape = (e: KeyEventLike): boolean => e.key === 'Escape' && !isComposing(e);
