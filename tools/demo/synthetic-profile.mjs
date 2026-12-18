// SPDX-License-Identifier: AGPL-3.0-only
// Synthetic demonstration handwriting for tests, screenshots and manual checks.
// Built from the bundled Hershey Script and Japanese fonts: every variant is the font glyph with a
// small random deformation, plus synthetic timing and pressure. It is nobody's
// handwriting. Deterministic for a given seed.
import { BUILTIN_FONTS, createRng, getSingleLineGlyph } from '@inkplot/core';

const XH = 3; // style x-height in mm at capture size, as InkPlot's default style metrics
const CHARS = [...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789äöüÄÖÜß.,;:!?-\'"()'];

export function syntheticProfile({ seed = 2026, variants = 4, name = 'Demo Writer (synthetic)', id = 'prof_demo_synthetic' } = {}) {
  const kana = 'またいっしょにこようね。';
  const rng = createRng(seed);
  const samples = [];
  for (const ch of [...CHARS, ...kana]) {
    const cell = kana.includes(ch);
    const font = cell ? BUILTIN_FONTS.hersheyJapanese : BUILTIN_FONTS.hersheyScript;
    const m = font.metrics;
    const k = cell ? XH * 2.1 / m.cellSize : XH / m.xHeight;
    const g = getSingleLineGlyph(font, ch);
    if (!g) continue;
    const base = g.strokes.map((s) => s.map(([x, y]) => [x * k, (y - m.baseline) * k]));
    for (let v = 0; v < variants; v++) samples.push(sample(ch, deform(base, rng.fork(`${ch}:${v}`)), `smp_demo_${ch.codePointAt(0).toString(16)}_${v}`, rng.fork(`t:${ch}:${v}`), cell));
  }
  return {
    format: 'inkplot-profile',
    version: 1,
    id,
    name,
    consent: { confirmed: true, date: '2026-01-01', note: 'Synthetic demonstration data generated from Hershey Script and Japanese. Not a real person.' },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    styles: [
      {
        id: 'style_demo_everyday',
        name: 'Everyday',
        metrics: { xHeight: XH, capHeight: 4.5, ascender: 4.8, descender: 2.2, wordSpacing: 2.2, letterSpacing: 0.3, lineHeight: 9 },
        samples,
      },
    ],
  };
}

/** Small affine change plus smooth low-frequency wobble: variants differ like real ones. */
function deform(strokes, rng) {
  const sx = 1 + rng.normal() * 0.03;
  const sy = 1 + rng.normal() * 0.03;
  const shear = rng.normal() * 0.03;
  const rot = rng.normal() * 0.015;
  const ph = [0, 1, 2, 3].map(() => rng.next() * Math.PI * 2);
  const amp = 0.035 * XH;
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  return strokes.map((st) =>
    st.map(([x, y]) => {
      const X0 = x * sx + y * shear;
      const Y0 = y * sy;
      const X = X0 * c - Y0 * s + amp * Math.sin((x / XH) * 1.7 + ph[0]) + amp * 0.5 * Math.sin((y / XH) * 2.3 + ph[1]);
      const Y = X0 * s + Y0 * c + amp * Math.sin((x / XH) * 1.3 + ph[2]) + amp * 0.5 * Math.sin((y / XH) * 2.9 + ph[3]);
      return [X, Y];
    }),
  );
}

/** Normalised sample with synthetic timing (slower in tight turns) and pressure. */
function sample(grapheme, strokes, id, rng, cell) {
  const minX = cell ? 0 : Math.min(...strokes.flat().map((p) => p[0]));
  const maxX = Math.max(...strokes.flat().map((p) => p[0]));
  const r3 = (v) => Math.round(v * 1000) / 1000;
  let t = 0;
  const out = strokes.map((st, si) => {
    if (si > 0) t += 110 + rng.next() * 60;
    let prevDir = null;
    return {
      points: st.map((p, i) => {
        if (i > 0) {
          const dx = p[0] - st[i - 1][0];
          const dy = p[1] - st[i - 1][1];
          const dir = Math.atan2(dy, dx);
          const turn = prevDir === null ? 0 : Math.abs(Math.atan2(Math.sin(dir - prevDir), Math.cos(dir - prevDir))) / Math.PI;
          prevDir = dir;
          t += (Math.hypot(dx, dy) / 0.025) * (1 + 0.8 * turn);
        }
        const progress = st.length > 1 ? i / (st.length - 1) : 0.5;
        const pressure = Math.min(1, Math.max(0.05, 0.3 + 0.4 * Math.sin(Math.PI * progress) + rng.normal() * 0.03));
        return [r3(p[0] - minX), r3(p[1]), Math.round(t * 10) / 10, Math.round(pressure * 1000) / 1000];
      }),
    };
  });
  const first = out[0].points[0];
  const lastStroke = out[out.length - 1].points;
  const last = lastStroke[lastStroke.length - 1];
  return {
    id,
    grapheme,
    kind: 'glyph',
    strokes: out,
    advance: r3(cell ? XH * 2.1 : maxX - minX),
    entry: [first[0], first[1]],
    exit: [last[0], last[1]],
    position: 'any',
    weight: 1,
    source: { type: 'synthesized', exact: false, ref: cell ? 'synthetic:hershey-japanese' : 'synthetic:hershey-script' },
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}
