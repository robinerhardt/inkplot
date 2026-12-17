// SPDX-License-Identifier: AGPL-3.0-only
import { useMemo, useRef, useState } from 'react';
import { apply, boundsOf, normalizeCapture, transformMatrix, type InkObject, type Vec2 } from '@inkplot/core';
import { useT } from '../i18n';
import { useApp } from '../store';
import { Dialog, errorMessage, Notice, useToast } from '../ui';
import { polylinesToD } from '../components/render';

interface PageStroke {
  key: string;
  /** Page mm points with optional t, p. */
  points: number[][];
  source: 'goodnotes' | 'capture';
  ref?: string;
}

function strokesOf(objs: InkObject[]): PageStroke[] {
  const out: PageStroke[] = [];
  for (const o of objs) {
    const m = transformMatrix(o.transform);
    o.strokes.forEach((s, i) =>
      out.push({
        key: `${o.id}:${i}`,
        points: s.points.map((p) => {
          const q = apply(m, [p[0], p[1]]);
          return [q[0], q[1], ...p.slice(2)];
        }),
        source: o.source?.kind === 'goodnotes' ? 'goodnotes' : 'capture',
        ref: o.source?.ref,
      }),
    );
  }
  return out;
}

/**
 * Assign real pen strokes (e.g. from a Goodnotes notebook or freehand ink) to a character, pair or word of a
 * handwriting style. The strokes are stored exactly (normalised to the style's x-height), never re-drawn.
 */
export function AssignStrokesDialog({ objects, onClose }: { objects: InkObject[]; onClose: () => void }) {
  const t = useT();
  const app = useApp();
  const toast = useToast();
  const strokes = useMemo(() => strokesOf(objects), [objects]);
  const [included, setIncluded] = useState<Set<string>>(() => new Set(strokes.map((s) => s.key)));
  const [used, setUsed] = useState<Set<string>>(new Set());
  const all = useMemo(() => boundsOf(strokes.map((s) => s.points.map((p) => [p[0]!, p[1]!] as Vec2))), [strokes]);
  const h = Math.max(1, all.maxY - all.minY);
  const [baseline, setBaseline] = useState(all.minY + h * 0.78);
  const [xLine, setXLine] = useState(all.minY + h * 0.35);
  const [grapheme, setGrapheme] = useState('');
  const firstStyle = app.profiles.flatMap((p) => p.styles.map((s) => `${p.id}:${s.id}`))[0] ?? '';
  const [target, setTarget] = useState(firstStyle);
  const [error, setError] = useState<string | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const dragLine = useRef<'baseline' | 'x' | null>(null);

  const pad = h * 0.4 + 2;
  const vb = { x: all.minX - pad, y: all.minY - pad, w: all.maxX - all.minX + pad * 2, h: h + pad * 2 };
  const sel = strokes.filter((s) => included.has(s.key) && !used.has(s.key));

  const toY = (clientY: number) => {
    const r = svgRef.current!.getBoundingClientRect();
    const scale = Math.max(vb.w / r.width, vb.h / r.height);
    const offY = (r.height - vb.h / scale) / 2;
    return vb.y + (clientY - r.top - offY) * scale;
  };

  const save = async () => {
    setError(null);
    const [pid, sid] = target.split(':');
    const profile = app.profiles.find((p) => p.id === pid);
    const style = profile?.styles.find((s) => s.id === sid);
    if (!profile || !style) return;
    const g = grapheme.trim().normalize('NFC');
    if (!g || !sel.length) return;
    if (baseline - xLine < 0.3) {
      setError('x-height line must be above the baseline');
      return;
    }
    try {
      const sample = normalizeCapture(
        sel.map((s) => s.points),
        { baselineY: baseline, xHeightPx: baseline - xLine },
        style.metrics,
        g,
        { type: sel[0]!.source, exact: true, ...(sel[0]!.ref ? { ref: sel[0]!.ref.slice(0, 500) } : {}) },
      );
      await app.saveProfile({ ...profile, styles: profile.styles.map((s) => (s.id === style.id ? { ...s, samples: [...s.samples, sample] } : s)) });
      setUsed((u) => new Set([...u, ...sel.map((s) => s.key)]));
      setGrapheme('');
      toast(`${t('hw.saved')}: ${g}`);
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  return (
    <Dialog
      title={t('hw.extractTitle')}
      onClose={onClose}
      wide
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {t('common.done')}
          </button>
          <button className="btn primary" disabled={!grapheme.trim() || !sel.length || !target} onClick={save}>
            {t('hw.saveSample')}
          </button>
        </>
      }
    >
      <p className="muted">{t('hw.extractHint')}</p>
      {app.profiles.length === 0 && <Notice kind="warn">{t('hw.noProfileForExtract')}</Notice>}
      <div className="preview-paper" style={{ height: 340, touchAction: 'none' }}>
        <svg
          ref={svgRef}
          viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`}
          style={{ width: '100%', height: '100%', display: 'block' }}
          onPointerMove={(e) => {
            if (!dragLine.current) return;
            const y = toY(e.clientY);
            if (dragLine.current === 'baseline') setBaseline(Math.max(y, xLine + 0.3));
            else setXLine(Math.min(y, baseline - 0.3));
          }}
          onPointerUp={() => (dragLine.current = null)}
          onPointerCancel={() => (dragLine.current = null)}
        >
          <rect x={vb.x} y={xLine} width={vb.w} height={baseline - xLine} fill="var(--accent)" opacity={0.06} />
          {strokes.map((s) => {
            const on = included.has(s.key);
            const done = used.has(s.key);
            return (
              <g key={s.key}>
                <path
                  d={polylinesToD([s.points.map((p) => [p[0]!, p[1]!] as Vec2)])}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={Math.max(1.5, h * 0.06)}
                  style={{ cursor: done ? 'default' : 'pointer' }}
                  onClick={() =>
                    !done &&
                    setIncluded((x) => {
                      const n = new Set(x);
                      if (n.has(s.key)) n.delete(s.key);
                      else n.add(s.key);
                      return n;
                    })
                  }
                />
                <path
                  d={polylinesToD([s.points.map((p) => [p[0]!, p[1]!] as Vec2)])}
                  fill="none"
                  stroke={done ? 'var(--success)' : on ? '#1f2937' : '#b8c0cc'}
                  strokeWidth={Math.max(0.25, h * 0.012)}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  pointerEvents="none"
                  opacity={done ? 0.5 : 1}
                />
              </g>
            );
          })}
          {(
            [
              ['baseline', baseline, t('hw.baseline')],
              ['x', xLine, t('editor.xHeight')],
            ] as const
          ).map(([k, y, label]) => (
            <g key={k} style={{ cursor: 'ns-resize' }} onPointerDown={(e) => {
              (e.currentTarget.ownerSVGElement as SVGSVGElement).setPointerCapture(e.pointerId);
              dragLine.current = k;
            }}>
              <line x1={vb.x} x2={vb.x + vb.w} y1={y} y2={y} stroke="transparent" strokeWidth={vb.h * 0.04} />
              <line x1={vb.x} x2={vb.x + vb.w} y1={y} y2={y} stroke="var(--accent)" strokeWidth={vb.h * 0.004} strokeDasharray={k === 'x' ? `${vb.h * 0.015} ${vb.h * 0.01}` : undefined} />
              <text x={vb.x + vb.w * 0.005} y={y - vb.h * 0.01} fontSize={vb.h * 0.035} fill="var(--accent)">
                {label}
              </text>
            </g>
          ))}
        </svg>
      </div>
      <p className="faint" style={{ fontSize: 12 }}>
        {t('hw.selectedStrokes', { n: sel.length, m: strokes.length - used.size })}
      </p>
      {error && <Notice kind="err">{error}</Notice>}
      <div className="grid2">
        <label className="field">
          <span>{t('hw.extractGrapheme')}</span>
          <input
            className="input"
            value={grapheme}
            maxLength={64}
            onChange={(e) => setGrapheme(e.currentTarget.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') void save();
            }}
            autoFocus
            data-testid="assign-grapheme"
          />
        </label>
        <label className="field">
          <span>{t('hw.profileStyle')}</span>
          <select className="input" value={target} onChange={(e) => setTarget(e.currentTarget.value)}>
            {app.profiles.flatMap((p) =>
              p.styles.map((s) => (
                <option key={s.id} value={`${p.id}:${s.id}`}>
                  {p.name} — {s.name}
                </option>
              )),
            )}
          </select>
        </label>
      </div>
    </Dialog>
  );
}
