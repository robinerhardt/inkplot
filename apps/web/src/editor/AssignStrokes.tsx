// SPDX-License-Identifier: AGPL-3.0-only
import { createContext, useContext, useMemo, useRef, useState } from 'react';
import { Scissors } from 'lucide-react';
import {
  apply,
  applySegmentation,
  autoSegment,
  boundsOf,
  normalizeCapture,
  samplesFromSegments,
  transformMatrix,
  writtenGraphemes,
  type InkObject,
  type Segmentation,
  type Vec2,
} from '@inkplot/core';
import { useT } from '../i18n';
import { useApp } from '../store';
import { Dialog, errorMessage, Notice, Seg, useToast } from '../ui';
import { capturePointer } from '../pen';
import { isEnter } from '../keys';
import { polylinesToD } from '../components/render';
import { NewProfileDialog } from '../components/NewProfile';
import { SegmentEditor } from '../components/SegmentEditor';

export const ImportStyle = createContext<string | null>(null);

interface PageStroke {
  key: string;
  /** Page mm points with optional t, p. */
  points: number[][];
  source: 'goodnotes' | 'capture' | 'pdf-vector' | 'scan';
  exact: boolean;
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
        source: o.source?.kind === 'goodnotes' ? 'goodnotes' : o.source?.kind === 'pdf' ? 'pdf-vector' : o.source?.kind === 'scan' ? 'scan' : 'capture',
        exact: o.source?.exact ?? true,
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
  const [creating, setCreating] = useState(false);
  const [saving, setSaving] = useState(false);
  const initialStyle = useContext(ImportStyle);
  const [target, setTarget] = useState(initialStyle ?? firstStyle);
  const [error, setError] = useState<string | null>(null);
  const [seg, setSeg] = useState<Segmentation | null>(null);
  const [axis, setAxis] = useState<'x' | 'y'>('x');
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

  const text = grapheme.trim().normalize('NFC');
  const several = writtenGraphemes(text).graphemes.length > 1;
  const lineWidth = Math.max(0.25, h * 0.012);

  const save = async (split: boolean) => {
    setError(null);
    const [pid, sid] = target.split(':');
    const profile = app.profiles.find((p) => p.id === pid);
    const style = profile?.styles.find((s) => s.id === sid);
    if (!profile || !style) return;
    if (!text || !sel.length || saving) return;
    if (axis === 'x' && baseline - xLine < 0.3) {
      setError(t('hw.xLineAbove'));
      return;
    }
    try {
      setSaving(true);
      const points = sel.map((s) => s.points);
      const frame = { baselineY: baseline, xHeightPx: baseline - xLine };
      const source = { type: sel[0]!.source, exact: sel.every(s => s.exact), ...(sel[0]!.ref ? { ref: sel[0]!.ref.slice(0, 500) } : {}) };
      let samples;
      let empty: string[] = [];
      if (split && seg) ({ samples, empty } = samplesFromSegments(applySegmentation(points, seg), seg, frame, style.metrics, source));
      else samples = [normalizeCapture(points, frame, style.metrics, text, source)];
      await app.saveProfile({ ...profile, styles: profile.styles.map((s) => (s.id === style.id ? { ...s, samples: [...s.samples, ...samples] } : s)) });
      setUsed((u) => new Set([...u, ...sel.map((s) => s.key)]));
      setGrapheme('');
      setSeg(null);
      toast(split ? t('hw.savedParts', { n: samples.length }) : `${t('hw.saved')}: ${text}`);
      if (empty.length) toast(t('hw.emptyParts', { g: empty.join(' ') }), 'err');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };
  const split = () => {
    setError(null);
    try {
      const points = sel.map((s) => s.points);
      const b = boundsOf(points.map((s) => s.map((p) => [p[0]!, p[1]!] as Vec2)));
      const xHeight = axis === 'x' ? baseline - xLine : (b.maxX - b.minX) / 2.1;
      setSeg(autoSegment(points, text, { xHeight, axis }));
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  if (creating) return <NewProfileDialog onClose={() => setCreating(false)} onCreated={p => setTarget(p.id + ':' + p.styles[0]!.id)} />;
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
          {seg ? (
            <>
              <button className="btn" onClick={() => setSeg(null)}>
                {t('hw.backToStrokes')}
              </button>
              <button className="btn primary" disabled={saving} data-testid="assign-save-parts" onClick={() => void save(true)}>
                {t('hw.saveParts', { n: seg.graphemes.length })}
              </button>
            </>
          ) : (
            <>
              {several && (
                <button className="btn" disabled={!sel.length || !target} onClick={split} data-testid="assign-split">
                  <Scissors size={14} /> {t('hw.split')}
                </button>
              )}
              <button className="btn primary" disabled={saving || !text || !sel.length || !target} data-testid="assign-save" onClick={() => void save(false)}>
                {several ? t('hw.saveWhole') : t('hw.saveSample')}
              </button>
            </>
          )}
        </>
      }
    >
      <div className="btn-row">
        <button className="btn small" disabled={saving} onClick={() => setCreating(true)} data-testid="assign-new">{t('hw.newProfile')}</button>
        <span className="muted">{t('hw.extractHint')}</span>
      </div>
      <p className="muted">{t('flow.training')}</p>
      {app.profiles.length === 0 && <Notice kind="warn">{t('hw.noProfileForExtract')}</Notice>}
      {seg && (
        <SegmentEditor strokes={sel.map((s) => s.points)} seg={seg} onChange={setSeg} viewBox={vb} lineWidth={lineWidth} height={340}>
          {axis === 'x' &&
            [baseline, xLine].map((y) => <line key={y} x1={vb.x} x2={vb.x + vb.w} y1={y} y2={y} stroke="var(--accent)" strokeWidth={vb.h * 0.003} opacity={0.6} />)}
        </SegmentEditor>
      )}
      <div className="preview-paper" style={{ height: 340, touchAction: 'none', display: seg ? 'none' : undefined }}>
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
              capturePointer(e.currentTarget.ownerSVGElement as SVGSVGElement, e.pointerId);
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
      {several && (
        <div className="btn-row">
          <span className="field-label">{t('editor.writingMode')}</span>
          <Seg
            label={t('editor.writingMode')}
            value={axis}
            onChange={(v) => {
              setAxis(v);
              setSeg(null);
            }}
            options={[
              { value: 'x', label: t('editor.horizontal') },
              { value: 'y', label: t('editor.vertical') },
            ]}
          />
        </div>
      )}
      {error && <Notice kind="err">{error}</Notice>}
      <div className="grid2">
        <label className="field">
          <span>{t('hw.extractGrapheme')}</span>
          <input
            className="input"
            value={grapheme}
            maxLength={200}
            onChange={(e) => {
              setGrapheme(e.currentTarget.value);
              setSeg(null);
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (isEnter(e) && !seg && !e.nativeEvent.isComposing) void save(false);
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
