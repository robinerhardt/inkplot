// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Stylus data from Pointer Events. Browsers report pressure and tilt for pens (Apple Pencil in
 * Safari on iPad, Wacom and Surface pens elsewhere); InkPlot records what they report and does
 * not guess what they don't.
 */

export interface PenEventLike {
  pointerType: string;
  pressure: number;
  tiltX?: number;
  tiltY?: number;
  altitudeAngle?: number;
  azimuthAngle?: number;
}

/** Tilt in whole degrees [tiltX, tiltY] for a pen; null for mice, fingers or no data. */
export function penTilt(e: PenEventLike): [number, number] | null {
  if (e.pointerType !== 'pen') return null;
  let tx = e.tiltX;
  let ty = e.tiltY;
  // Pointer Events 3 browsers may report only altitude and azimuth (radians).
  const alt = e.altitudeAngle;
  const az = e.azimuthAngle;
  if (!tx && !ty && typeof alt === 'number' && typeof az === 'number' && alt > 0 && alt < Math.PI / 2 - 1e-3) {
    const t = Math.tan(alt);
    tx = (Math.atan(Math.cos(az) / t) * 180) / Math.PI;
    ty = (Math.atan(Math.sin(az) / t) * 180) / Math.PI;
  }
  if (typeof tx !== 'number' || typeof ty !== 'number' || !Number.isFinite(tx) || !Number.isFinite(ty)) return null;
  const clamp = (v: number) => Math.max(-90, Math.min(90, Math.round(v)));
  return [clamp(tx), clamp(ty)];
}

/** What follows [x, y, t] in a captured point: pressure and tilt for a pen, nothing otherwise. */
export function penExtras(e: PenEventLike): number[] {
  if (e.pointerType !== 'pen') return [];
  const tilt = penTilt(e);
  return [Math.round(e.pressure * 1000) / 1000, ...(tilt ?? [])];
}

/** How fingers act on writing surfaces: draw until a pen is used, never draw, or always draw. */
export type TouchMode = 'auto' | 'pen' | 'any';
const TOUCH_KEY = 'inkplot.touchInput';
let penSeen = false;

export function getTouchMode(): TouchMode {
  try {
    const v = localStorage.getItem(TOUCH_KEY);
    return v === 'pen' || v === 'any' ? v : 'auto';
  } catch {
    return 'auto';
  }
}

/** Stored on this device only: it depends on the device and its stylus, not on the server. */
export function setTouchMode(mode: TouchMode): void {
  try {
    if (mode === 'auto') localStorage.removeItem(TOUCH_KEY);
    else localStorage.setItem(TOUCH_KEY, mode);
  } catch {
    // Private browsing without storage: the default applies.
  }
}

/**
 * Palm rejection: whether a pointer is a touch that must not draw because a pen is in use.
 * Every call notes pens, so after the first pen stroke resting hands stop drawing ('auto').
 */
export function isPalm(e: { pointerType: string }): boolean {
  if (e.pointerType === 'pen') {
    penSeen = true;
    return false;
  }
  if (e.pointerType !== 'touch') return false;
  const mode = getTouchMode();
  return mode === 'pen' || (mode === 'auto' && penSeen);
}

/** For tests: forget that a pen was seen. */
export function forgetPen(): void {
  penSeen = false;
}

/**
 * Keep receiving a pointer's events when it leaves the element. A convenience: browsers throw
 * for pointers they no longer track (lifted early, some synthetic events), and drawing works without it.
 */
export function capturePointer(el: Element, pointerId: number): void {
  try {
    el.setPointerCapture(pointerId);
  } catch {
    // Not capturable: events outside the element are lost, nothing else.
  }
}
