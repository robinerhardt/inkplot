// SPDX-License-Identifier: AGPL-3.0-only
/**
 * InkPlot brand geometry: the single source for the in-app logo, the favicon and the
 * assets in docs/assets/brand (regenerate those with `npm run brand`).
 *
 * The mark is a cursive "i" written in one stroke. The dotted line is the pen-up move
 * to its dot, drawn the way Plot Studio shows travel moves. The wordmark is monoline
 * with round caps, so a pen plotter could draw it.
 */

export const BRAND_COLORS = {
  /** Ink blue: the accent colour on light backgrounds and the icon tile. */
  ink: '#2f5bd3',
  /** Ink blue for dark backgrounds. */
  inkOnDark: '#6f93f5',
  text: '#1b1f27',
  textOnDark: '#e7eaf0',
} as const;

/** The mark on a 64 × 64 tile. */
export const MARK = {
  size: 64,
  cornerRadius: 15,
  stroke: 'M16 48C22 47 27.5 38 31 28C29.5 36 28 42 30.5 46.5C33 50.5 41.5 49 48 40.5',
  strokeWidth: 4.6,
  travel: 'M48 40.5L35.6 20.6',
  travelWidth: 2.3,
  travelDash: '0.01 4.6',
  travelOpacity: 0.72,
  dot: { cx: 34.2, cy: 18.2, r: 3.2 },
} as const;

/** Heavier strokes and no travel line: legible at 16–32 px (favicon, collapsed sidebar). */
export const SMALL_MARK = { strokeWidth: 6, dotR: 4.2 } as const;

export const WORDMARK_STROKE = 4.7;

/**
 * Wordmark "InkPlot" as one SVG path (stroke only). Baseline y = 40, x-height 20,
 * cap height 28; x starts at 0. `width` includes the round caps.
 */
export function wordmarkPath(): { d: string; width: number; top: number; bottom: number } {
  const p: string[] = [];
  let x = 0;
  const I = x;
  p.push(`M${I} 12V40`);
  x = I + 11.6;
  const n = x;
  p.push(`M${n} 20V40M${n} 27.6A7.4 7.4 0 0 1 ${r(n + 14.8)} 27.6V40`);
  x = n + 14.8 + 12.6;
  const k = x;
  p.push(`M${r(k)} 12V40M${r(k + 12)} 20L${r(k)} 31.6M${r(k + 4.4)} 27.8L${r(k + 12.4)} 40`);
  x = k + 12.4 + 11;
  const P = x;
  p.push(`M${r(P)} 40V12H${r(P + 6.6)}A7.6 7.6 0 0 1 ${r(P + 6.6)} 27.2H${r(P)}`);
  x = P + 6.6 + 7.6 + 10.8;
  const l = x;
  p.push(`M${r(l)} 12V34.4Q${r(l)} 40 ${r(l + 5)} 40`);
  x = l + 18.6;
  const o = x;
  p.push(`M${r(o - 9.7)} 30A9.7 10 0 1 0 ${r(o + 9.7)} 30A9.7 10 0 1 0 ${r(o - 9.7)} 30Z`);
  x = o + 9.7 + 13.2;
  const t = x;
  p.push(`M${r(t)} 13V34.4Q${r(t)} 40 ${r(t + 5)} 40M${r(t - 4.6)} 20H${r(t + 6.8)}`);
  x = t + 6.8;
  const half = WORDMARK_STROKE / 2;
  return { d: p.join(''), width: r(x + half * 2), top: 12 - half, bottom: 40 + half };
}

function r(v: number): number {
  return Math.round(v * 100) / 100;
}

export const TAGLINE = {
  en: 'Your handwriting. Your printer. Your privacy.',
  ja: 'あなたの手書き文字。あなたのプリンター。あなたのプライバシー。',
  de: 'Deine Handschrift. Dein Drucker. Deine Privatsphäre.',
} as const;
