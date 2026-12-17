// SPDX-License-Identifier: AGPL-3.0-only
import { useMemo } from 'react';
import { kanjiVgStrokes, KANJIVG_BOX, type KanjiVgFont, type Vec2 } from '@inkplot/core';
import { useT } from '../i18n';

/** Places to try for a stroke number, around the stroke's starting point (KanjiVG units). */
const OFFSETS: Vec2[] = [
  [0, -12],
  [-12, 0],
  [12, 0],
  [0, 12],
  [-10, -10],
  [10, -10],
  [-10, 10],
  [10, 10],
  [-18, -18],
  [18, -18],
  [-18, 18],
  [18, 18],
];
const LABEL_GAP = 13;

/**
 * Where to put each stroke's number: near its start, on the side facing away from the stroke's
 * direction, and clear of the numbers placed before it (strokes of 口 or 日 start at one corner).
 */
export function strokeLabelPositions(strokes: readonly (readonly Vec2[])[], box = KANJIVG_BOX): Vec2[] {
  const out: Vec2[] = [];
  for (const s of strokes) {
    const [x, y] = s[0]!;
    const q = s[Math.min(s.length - 1, 3)]!;
    const len = Math.hypot(q[0] - x, q[1] - y) || 1;
    const d: Vec2 = [(q[0] - x) / len, (q[1] - y) / len];
    const score = (o: Vec2) => (o[0] * d[0] + o[1] * d[1]) / Math.hypot(o[0], o[1]) + 0.02 * Math.hypot(o[0], o[1]);
    const candidates = [...OFFSETS].sort((a, b) => score(a) - score(b)).map((o): Vec2 => [x + o[0], y + o[1]]);
    const inside = (p: Vec2) => p[0] > 5 && p[0] < box - 5 && p[1] > 6 && p[1] < box - 6;
    const free = candidates.find((p) => inside(p) && out.every((o) => Math.hypot(o[0] - p[0], o[1] - p[1]) >= LABEL_GAP));
    out.push(free ?? candidates.find(inside) ?? [x, y]);
  }
  return out;
}

/**
 * A character's strokes from the user's KanjiVG copy, numbered at their starting points: a hint
 * for writing order and direction while capturing, never a sample of the handwriting.
 */
export function StrokeOrder({ font, ch, size = 96 }: { font: KanjiVgFont; ch: string; size?: number }) {
  const t = useT();
  const strokes = useMemo(() => kanjiVgStrokes(font, ch), [font, ch]);
  const labels = useMemo(() => (strokes ? strokeLabelPositions(strokes) : []), [strokes]);
  if (!strokes?.length) return null;
  const label = t('hw.strokeOrder', { g: ch, n: strokes.length });
  return (
    <svg className="stroke-order" width={size} height={size} viewBox={`0 0 ${KANJIVG_BOX} ${KANJIVG_BOX}`} role="img" aria-label={label} data-testid="stroke-order">
      <title>{label}</title>
      {strokes.map((s, i) => (
        <polyline key={i} points={s.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ')} />
      ))}
      {strokes.map((s, i) => (
        <g key={i}>
          <circle cx={s[0]![0]} cy={s[0]![1]} r={4} />
          <text x={labels[i]![0]} y={labels[i]![1]} textAnchor="middle" dominantBaseline="central">
            {i + 1}
          </text>
        </g>
      ))}
    </svg>
  );
}
