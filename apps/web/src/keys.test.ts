// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { isComposing, isEnter, isEscape } from './keys';

describe('IME-safe keys', () => {
  it('ignores Enter and Escape while an input method composes', () => {
    // Chrome and Firefox: the keydown that confirms or cancels a conversion has isComposing.
    expect(isEnter({ key: 'Enter', isComposing: true, keyCode: 229 })).toBe(false);
    expect(isEscape({ key: 'Escape', isComposing: true, keyCode: 229 })).toBe(false);
    // Safari: isComposing is already false, but keyCode is 229.
    expect(isEnter({ key: 'Enter', isComposing: false, keyCode: 229 })).toBe(false);
    expect(isComposing({ key: 'Process', keyCode: 229 })).toBe(true);
  });

  it('accepts plain Enter and Escape', () => {
    expect(isEnter({ key: 'Enter', isComposing: false, keyCode: 13 })).toBe(true);
    expect(isEscape({ key: 'Escape', isComposing: false, keyCode: 27 })).toBe(true);
    expect(isEnter({ key: 'a', keyCode: 65 })).toBe(false);
  });

  it('reads React events through nativeEvent', () => {
    expect(isEnter({ key: 'Enter', keyCode: 13, nativeEvent: { isComposing: true, keyCode: 229 } })).toBe(false);
    expect(isEnter({ key: 'Enter', keyCode: 13, nativeEvent: { isComposing: false, keyCode: 13 } })).toBe(true);
  });
});
