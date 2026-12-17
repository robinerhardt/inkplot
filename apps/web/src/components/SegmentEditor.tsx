// SPDX-License-Identifier: AGPL-3.0-only
import { useMemo, useRef, useState } from 'react';
import { applySegmentation, type RawStroke, type Segmentation, type Vec2 } from '@inkplot/core';
import { useT } from '../i18n';
import { capturePointer } from '../pen';
import { polylinesToD } from './render';

/** Distinct colours for neighbouring characters (readable on the light paper in both themes). */
const PALETTE = ['#2f5bd3', '#c2410c', '#15803d', '#9333ea', '#b45309', '#0e7490', '#be123c', '#4d7c0f'];
export const segmentColor = (i: number) => PALETTE[i % PALETTE.length]!;

/**
 * Shows a proposed split of written strokes into characters and lets the writer correct
 * it: drag the boundaries, or pick a character and click strokes to give them to it.
 * Coordinates are those of the strokes; the parent supplies the view box.
 */
export function SegmentEditor({
  strokes,
  seg,
  onChange,
  viewBox,
  lineWidth,
  height,
  children,
}: {
  strokes: readonly RawStroke[];
  seg: Segmentation;
  onChange: (seg: Segmentation) => void;
  viewBox: { x: number; y: number; w: number; h: number };
  lineWidth: number;
  /** Height of the drawing area (CSS). */
  height: number | string;
  /** Drawn under the strokes, in stroke coordinates (guides). */
  children?: React.ReactNode;
}) {
  const t = useT();
  const svgRef = useRef<SVGSVGElement>(null);
  const drag = useRef<number | null>(null);
  const [pick, setPick] = useState<number | null>(null);
  const parts = useMemo(() => applySegmentation(strokes, seg), [strokes, seg]);
  const horizontal = seg.axis === 'x';
  const owner = useMemo(() => {
    // Which character each whole stroke belongs to (for clicks).
    const m = new Map<number, number>();
    for (const p of parts) for (const k of p.sources) if (!m.has(k)) m.set(k, p.index);
    return m;
  }, [parts]);

  const toAxis = (e: React.PointerEvent) => {
    const svg = svgRef.current!;
    const r = svg.getBoundingClientRect();
    const scale = Math.max(viewBox.w / r.width, viewBox.h / r.height);
    const offX = (r.width - viewBox.w / scale) / 2;
    const offY = (r.height - viewBox.h / scale) / 2;
    return horizontal ? viewBox.x + (e.clientX - r.left - offX) * scale : viewBox.y + (e.clientY - r.top - offY) * scale;
  };
  const moveBound = (j: number, u: number) => {
    const lo = seg.bounds[j - 1]! + lineWidth;
    const hi = seg.bounds[j + 1]! - lineWidth;
    if (lo >= hi) return;
    const bounds = seg.bounds.slice();
    bounds[j] = Math.min(hi, Math.max(lo, u));
    onChange({ ...seg, bounds });
  };
  const label = viewBox.h * 0.07;
  const n = seg.graphemes.length;

  return (
    <div className="segment-editor">
      <div className="segment-box" style={{ height }}>
        <svg
          ref={svgRef}
          viewBox={`${viewBox.x} ${viewBox.y} ${viewBox.w} ${viewBox.h}`}
          style={{ width: '100%', height: '100%', display: 'block', touchAction: 'none' }}
          onPointerMove={(e) => drag.current !== null && moveBound(drag.current, toAxis(e))}
          onPointerUp={() => (drag.current = null)}
          onPointerCancel={() => (drag.current = null)}
        >
          {children}
          {parts.map((p) => (
            <g key={p.index}>
              {horizontal ? (
                <rect x={p.start} y={viewBox.y} width={Math.max(0, p.end - p.start)} height={viewBox.h} fill={segmentColor(p.index)} opacity={pick === p.index ? 0.12 : 0.04} />
              ) : (
                <rect x={viewBox.x} y={p.start} width={viewBox.w} height={Math.max(0, p.end - p.start)} fill={segmentColor(p.index)} opacity={pick === p.index ? 0.12 : 0.04} />
              )}
              <path d={polylinesToD(p.strokes.map((s) => s.map((q) => [q[0]!, q[1]!] as Vec2)))} fill="none" stroke={segmentColor(p.index)} strokeWidth={lineWidth} strokeLinecap="round" strokeLinejoin="round" pointerEvents="none" />
              <text
                x={horizontal ? (p.start + p.end) / 2 : viewBox.x + viewBox.w - label * 0.6}
                y={horizontal ? viewBox.y + label * 1.1 : (p.start + p.end) / 2}
                fontSize={label}
                textAnchor="middle"
                dominantBaseline="middle"
                fill={segmentColor(p.index)}
                style={{ fontWeight: 600 }}
              >
                {p.grapheme}
              </text>
            </g>
          ))}
          {/* Click targets for whole strokes (to give them to the picked character). */}
          {strokes.map((s, k) => (
            <path
              key={k}
              d={polylinesToD([s.map((q) => [q[0]!, q[1]!] as Vec2)])}
              fill="none"
              stroke="transparent"
              strokeWidth={lineWidth * 6}
              style={{ cursor: pick !== null ? 'pointer' : 'default' }}
              onClick={() => {
                if (pick === null) return;
                const assigned = { ...seg.assigned };
                if (assigned[k] === pick) delete assigned[k];
                else assigned[k] = pick;
                onChange({ ...seg, assigned });
              }}
            >
              <title>{seg.graphemes[owner.get(k) ?? 0]}</title>
            </path>
          ))}
          {seg.bounds.slice(1, -1).map((u, i) => {
            const j = i + 1;
            const line = horizontal ? { x1: u, x2: u, y1: viewBox.y, y2: viewBox.y + viewBox.h } : { x1: viewBox.x, x2: viewBox.x + viewBox.w, y1: u, y2: u };
            return (
              <g
                key={j}
                style={{ cursor: horizontal ? 'ew-resize' : 'ns-resize' }}
                onPointerDown={(e) => {
                  capturePointer(e.currentTarget.ownerSVGElement as SVGSVGElement, e.pointerId);
                  drag.current = j;
                }}
                role="slider"
                aria-label={t('seg.boundary', { a: seg.graphemes[j - 1] ?? '', b: seg.graphemes[j] ?? '' })}
                aria-valuenow={Math.round(u * 10) / 10}
                tabIndex={0}
                onKeyDown={(e) => {
                  const d = (e.shiftKey ? 5 : 1) * lineWidth;
                  if (e.key === (horizontal ? 'ArrowLeft' : 'ArrowUp')) moveBound(j, u - d);
                  else if (e.key === (horizontal ? 'ArrowRight' : 'ArrowDown')) moveBound(j, u + d);
                  else return;
                  e.preventDefault();
                }}
              >
                <line {...line} stroke="transparent" strokeWidth={lineWidth * 8} />
                <line {...line} stroke="var(--accent)" strokeWidth={lineWidth * 0.7} strokeDasharray={`${lineWidth * 3} ${lineWidth * 2}`} />
              </g>
            );
          })}
        </svg>
      </div>
      <div className="btn-row" style={{ marginTop: 8 }}>
        <span className="faint" style={{ fontSize: 12 }}>
          {t('seg.assignTo')}
        </span>
        {seg.graphemes.map((g, i) => (
          <button
            key={i}
            className={`chip ${pick === i ? 'active' : ''}`}
            style={{ borderColor: segmentColor(i), color: segmentColor(i) }}
            aria-pressed={pick === i}
            onClick={() => setPick(pick === i ? null : i)}
          >
            {g}
            {parts[i]!.strokes.length === 0 && ' ∅'}
          </button>
        ))}
        {Object.keys(seg.assigned).length > 0 && (
          <button className="btn small ghost" onClick={() => onChange({ ...seg, assigned: {} })}>
            {t('seg.resetAssigned')}
          </button>
        )}
        <span className="faint" style={{ fontSize: 12 }}>
          {t(n > 1 ? 'seg.hint' : 'seg.hintOne')}
        </span>
      </div>
    </div>
  );
}
