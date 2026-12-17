// SPDX-License-Identifier: AGPL-3.0-only
// Writes the brand assets (docs/assets/brand, the web favicon and app icons) from apps/web/src/brand.ts.
// Usage: npm run brand   (Node ≥ 22.18 strips the TypeScript types itself.)
// The PNG app icons are rendered with @napi-rs/canvas (MIT, installed with pdf.js's optional
// dependencies); without it, only the SVG files are written.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BRAND_COLORS, MARK, SMALL_MARK, WORDMARK_STROKE, wordmarkPath } from '../apps/web/src/brand.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const header = '<!-- SPDX-License-Identifier: AGPL-3.0-only -->\n';
const round = (v) => Math.round(v * 100) / 100;

/** The mark's strokes; `small` drops the travel line and thickens the strokes. */
function mark(color, { small = false } = {}) {
  const sw = small ? SMALL_MARK.strokeWidth : MARK.strokeWidth;
  const r = small ? SMALL_MARK.dotR : MARK.dot.r;
  let s = `<path d="${MARK.stroke}" fill="none" stroke="${color}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"/>`;
  if (!small)
    s += `<path d="${MARK.travel}" fill="none" stroke="${color}" stroke-opacity="${MARK.travelOpacity}" stroke-width="${MARK.travelWidth}" stroke-linecap="round" stroke-dasharray="${MARK.travelDash}"/>`;
  return s + `<circle cx="${MARK.dot.cx}" cy="${MARK.dot.cy}" r="${r}" fill="${color}"/>`;
}

const tile = (opts) => `<rect width="${MARK.size}" height="${MARK.size}" rx="${MARK.cornerRadius}" fill="${BRAND_COLORS.ink}"/>${mark('#fff', opts)}`;

function svg(viewBox, width, height, title, body) {
  return `${header}<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="${width}" height="${height}" role="img" aria-label="${title}"><title>${title}</title>${body}</svg>\n`;
}

const wm = wordmarkPath();
const half = WORDMARK_STROKE / 2;
const wordmarkBody = (color) =>
  `<path d="${wm.d}" fill="none" stroke="${color}" stroke-width="${WORDMARK_STROKE}" stroke-linecap="round" stroke-linejoin="round"/>`;

/** Icon tile and wordmark side by side; the wordmark's cap height is centred on the tile. */
function lockup(textColor) {
  const scale = 1.06;
  const gap = 18;
  const tx = MARK.size + gap + half * scale;
  const ty = MARK.size / 2 - 26 * scale;
  const width = Math.ceil(tx + (wm.width - half) * scale + 2);
  const body = `${tile()}<g transform="translate(${round(tx)} ${round(ty)}) scale(${scale})">${wordmarkBody(textColor)}</g>`;
  return svg(`0 0 ${width} ${MARK.size}`, width * 4, MARK.size * 4, 'InkPlot', body);
}

const wmBox = `${-half} ${round(wm.top)} ${wm.width} ${round(wm.bottom - wm.top)}`;
const files = {
  'docs/assets/brand/inkplot-icon.svg': svg(`0 0 ${MARK.size} ${MARK.size}`, 256, 256, 'InkPlot', tile()),
  'docs/assets/brand/inkplot-mark-light.svg': svg(`0 0 ${MARK.size} ${MARK.size}`, 256, 256, 'InkPlot', mark(BRAND_COLORS.ink)),
  'docs/assets/brand/inkplot-mark-dark.svg': svg(`0 0 ${MARK.size} ${MARK.size}`, 256, 256, 'InkPlot', mark(BRAND_COLORS.inkOnDark)),
  'docs/assets/brand/inkplot-logo-light.svg': lockup(BRAND_COLORS.text),
  'docs/assets/brand/inkplot-logo-dark.svg': lockup(BRAND_COLORS.textOnDark),
  'docs/assets/brand/inkplot-wordmark-light.svg': svg(wmBox, round(wm.width * 4), round((wm.bottom - wm.top) * 4), 'InkPlot', wordmarkBody(BRAND_COLORS.text)),
  'docs/assets/brand/inkplot-wordmark-dark.svg': svg(wmBox, round(wm.width * 4), round((wm.bottom - wm.top) * 4), 'InkPlot', wordmarkBody(BRAND_COLORS.textOnDark)),
  'apps/web/public/favicon.svg': svg(`0 0 ${MARK.size} ${MARK.size}`, MARK.size, MARK.size, 'InkPlot', tile({ small: true })),
};

for (const [rel, content] of Object.entries(files)) {
  const out = join(root, rel);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, content);
  console.log(`wrote ${rel}`);
}

/** The mark on a full square: systems that cut their own shape (iOS, maskable icons) need no corners. */
const fullBleed = (scale) =>
  `<rect width="${MARK.size}" height="${MARK.size}" fill="${BRAND_COLORS.ink}"/><g transform="translate(${MARK.size / 2} ${MARK.size / 2}) scale(${scale}) translate(${-MARK.size / 2} ${-MARK.size / 2})">${mark('#fff')}</g>`;
const pngs = {
  'apps/web/public/icons/icon-192.png': [192, tile()],
  'apps/web/public/icons/icon-512.png': [512, tile()],
  // Maskable icons keep their content in the central circle of 80 % diameter.
  'apps/web/public/icons/maskable-512.png': [512, fullBleed(0.8)],
  'apps/web/public/icons/apple-touch-icon.png': [180, fullBleed(1)],
};
let canvas = null;
try {
  canvas = await import('@napi-rs/canvas');
} catch {
  console.warn('PNG app icons skipped: @napi-rs/canvas is not installed');
}
if (canvas) {
  for (const [rel, [size, body]] of Object.entries(pngs)) {
    const img = await canvas.loadImage(Buffer.from(svg(`0 0 ${MARK.size} ${MARK.size}`, size, size, 'InkPlot', body)));
    const c = canvas.createCanvas(size, size);
    c.getContext('2d').drawImage(img, 0, 0, size, size);
    const out = join(root, rel);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, await c.encode('png'));
    console.log(`wrote ${rel}`);
  }
}
