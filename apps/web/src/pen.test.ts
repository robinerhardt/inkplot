// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { penExtras, penTilt } from './pen';

describe('pen data', () => {
  it('records pressure and tilt for pens only', () => {
    expect(penExtras({ pointerType: 'pen', pressure: 0.4567, tiltX: 12.4, tiltY: -30.6 })).toEqual([0.457, 12, -31]);
    expect(penExtras({ pointerType: 'mouse', pressure: 0.5, tiltX: 0, tiltY: 0 })).toEqual([]);
    expect(penExtras({ pointerType: 'touch', pressure: 1 })).toEqual([]);
    expect(penExtras({ pointerType: 'pen', pressure: 0.5 })).toEqual([0.5]);
  });

  it('derives tilt from altitude and azimuth when that is all the browser gives', () => {
    // Leaning 45° towards +x.
    expect(penTilt({ pointerType: 'pen', pressure: 0.5, tiltX: 0, tiltY: 0, altitudeAngle: Math.PI / 4, azimuthAngle: 0 })).toEqual([45, 0]);
    // Upright: no tilt.
    expect(penTilt({ pointerType: 'pen', pressure: 0.5, tiltX: 0, tiltY: 0, altitudeAngle: Math.PI / 2, azimuthAngle: 0 })).toEqual([0, 0]);
  });
});

describe('palm rejection', () => {
  it('lets fingers draw until a pen is used, unless the device is set otherwise', async () => {
    const store = new Map<string, string>();
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    };
    const { isPalm, forgetPen, setTouchMode, getTouchMode } = await import('./pen');
    forgetPen();
    const touch = { pointerType: 'touch' };
    expect(isPalm(touch)).toBe(false);
    expect(isPalm({ pointerType: 'mouse' })).toBe(false);
    expect(isPalm({ pointerType: 'pen' })).toBe(false);
    expect(isPalm(touch)).toBe(true);
    setTouchMode('any');
    expect(isPalm(touch)).toBe(false);
    forgetPen();
    setTouchMode('pen');
    expect(getTouchMode()).toBe('pen');
    expect(isPalm(touch)).toBe(true);
    setTouchMode('auto');
    expect(store.size).toBe(0);
    expect(isPalm(touch)).toBe(false);
  });
});
