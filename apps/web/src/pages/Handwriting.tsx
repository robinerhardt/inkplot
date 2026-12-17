// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useMemo, useRef, useState } from 'react';
import { Ban, CheckCircle2, Copy, Dices, Download, Eraser, FilePlus2, Plus, RotateCcw, Signature, SkipForward, Trash2, Undo2 } from 'lucide-react';
import {
  BUILTIN_FONTS,
  CHARACTER_SETS,
  createDocument,
  createProfile,
  createStyle,
  DEFAULT_FONT_ID,
  duplicateStyle,
  exportProfile,
  exportStyle,
  handwritingProvider,
  identityTransform,
  layoutText,
  newId,
  normalizeCapture,
  qualityReport,
  segmentGraphemes,
  singleLineProvider,
  type CharacterSetId,
  type HandwritingProfile,
  type HandwritingSample,
  type HandwritingStyle,
  type StyleMetrics,
  type VariationPreset,
} from '@inkplot/core';
import { api, downloadBlob, safeFilename } from '../api';
import { useT, type MessageKey } from '../i18n';
import { navigate, useApp } from '../store';
import { Dialog, Empty, errorMessage, Notice, NumField, Seg, useConfirm, useToast } from '../ui';
import { polylinesToD } from '../components/render';
import { PRESETS } from '../editor/Inspector';

const EXTRA_SETS = {
  combos: ['th', 'he', 'in', 'er', 'an', 'en', 'ch', 'sch', 'ie', 'ei', 'st', 'nd', 'ck', 'll', 'ss', 'tt'],
  words: ['und', 'der', 'die', 'das', 'ist', 'the', 'and', 'of', 'to', 'is'],
};
type SetId = CharacterSetId | keyof typeof EXTRA_SETS;
const SET_IDS: SetId[] = ['lowercase', 'uppercase', 'digits', 'german', 'punctuation', 'symbols', 'combos', 'words'];
const setChars = (id: SetId): readonly string[] => (id in EXTRA_SETS ? EXTRA_SETS[id as keyof typeof EXTRA_SETS] : CHARACTER_SETS[id as CharacterSetId]);

export function HandwritingPage({ id }: { id?: string }) {
  const t = useT();
  const app = useApp();
  const [creating, setCreating] = useState(false);
  const profile = app.profiles.find((p) => p.id === id) ?? (id ? undefined : app.profiles[0]);

  return (
    <div className="page-scroll">
      <div className="page-inner">
        <header className="page-header">
          <div>
            <h1>{t('hw.title')}</h1>
            <p className="muted">{t('hw.subtitle')}</p>
          </div>
          <button className="btn primary" onClick={() => setCreating(true)} data-testid="new-profile">
            <Plus size={16} /> {t('hw.newProfile')}
          </button>
        </header>
        {app.profiles.length === 0 ? (
          <div className="card">
            <Empty icon={<Signature size={40} />} title={t('hw.noProfiles')} hint={t('hw.noProfilesHint')}>
              <button className="btn primary" onClick={() => setCreating(true)}>
                <Plus size={16} /> {t('hw.newProfile')}
              </button>
            </Empty>
          </div>
        ) : (
          <div className="split" style={{ '--split-side': '220px' } as React.CSSProperties}>
            <div className="card" style={{ padding: 8 }}>
              <div className="list">
                {app.profiles.map((p) => (
                  <a key={p.id} className="list-item" aria-current={p.id === profile?.id} href={`#/handwriting/${encodeURIComponent(p.id)}`} style={{ color: 'inherit', textDecoration: 'none' }}>
                    <Signature size={16} className="faint" />
                    <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{p.name}</span>
                  </a>
                ))}
              </div>
            </div>
            {profile ? <ProfileView key={profile.id} profile={profile} /> : <Notice kind="err">404</Notice>}
          </div>
        )}
      </div>
      {creating && <NewProfileDialog onClose={() => setCreating(false)} />}
    </div>
  );
}

function NewProfileDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const app = useApp();
  const [name, setName] = useState('');
  const [consent, setConsent] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const create = async () => {
    if (!consent) {
      setError(t('hw.consentRequired'));
      return;
    }
    const p = createProfile(name.trim() || t('common.untitled'), { confirmed: true, date: new Date().toISOString(), ...(note.trim() ? { note: note.trim() } : {}) });
    try {
      await app.saveProfile(p);
      onClose();
      navigate({ name: 'handwriting', id: p.id });
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <Dialog
      title={t('hw.newProfile')}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button className="btn primary" disabled={!consent} onClick={create} data-testid="create-profile">
            {t('common.create')}
          </button>
        </>
      }
    >
      {error && <Notice kind="err">{error}</Notice>}
      <label className="field">
        <span>{t('common.name')}</span>
        <input className="input" value={name} maxLength={200} onChange={(e) => setName(e.currentTarget.value)} />
      </label>
      <label className="check" style={{ alignItems: 'flex-start' }}>
        <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.currentTarget.checked)} style={{ marginTop: 3 }} />
        <span>{t('hw.consent')}</span>
      </label>
      <label className="field">
        <span>{t('printers.notes')}</span>
        <input className="input" value={note} maxLength={500} onChange={(e) => setNote(e.currentTarget.value)} />
      </label>
    </Dialog>
  );
}

type Tab = 'capture' | 'samples' | 'quality' | 'test' | 'metrics';

function ProfileView({ profile }: { profile: HandwritingProfile }) {
  const t = useT();
  const app = useApp();
  const toast = useToast();
  const confirm = useConfirm();
  const [styleId, setStyleId] = useState(profile.styles[0]?.id ?? '');
  const [tab, setTab] = useState<Tab>('capture');
  const style = profile.styles.find((s) => s.id === styleId) ?? profile.styles[0];

  const save = (p: HandwritingProfile) => app.saveProfile(p).catch((e) => toast(errorMessage(e), 'err'));
  const saveStyle = (s: HandwritingStyle) => save({ ...profile, styles: profile.styles.map((x) => (x.id === s.id ? s : x)) });

  return (
    <div className="section">
      <div className="card section">
        <div className="card-header" style={{ marginBottom: 0 }}>
          <input
            className="input"
            style={{ maxWidth: 320, fontWeight: 600 }}
            defaultValue={profile.name}
            aria-label={t('common.name')}
            onBlur={(e) => {
              const v = e.currentTarget.value.trim();
              if (v && v !== profile.name) void save({ ...profile, name: v });
            }}
          />
          <div className="btn-row">
            <span className="badge ok" title={profile.consent.date}>
              <CheckCircle2 size={12} /> {t('hw.consentGiven', { date: profile.consent.date ? profile.consent.date.slice(0, 10) : '' })}
            </span>
            <button className="btn small" onClick={() => downloadBlob(exportProfile(profile), `${safeFilename(profile.name)}.inkprofile.json`, 'application/json')}>
              <Download size={14} /> {t('hw.exportProfile')}
            </button>
            <button
              className="icon-btn"
              title={t('hw.deleteProfile')}
              aria-label={t('hw.deleteProfile')}
              onClick={async () => {
                if (!(await confirm(t('common.confirmDelete', { name: profile.name }), { danger: true }))) return;
                await app.deleteProfile(profile.id);
                navigate({ name: 'handwriting' });
              }}
            >
              <Trash2 size={16} />
            </button>
          </div>
        </div>
        <div className="btn-row">
          <span className="field-label">{t('hw.styles')}</span>
          {profile.styles.map((s) => (
            <button key={s.id} className={`btn small ${s.id === style?.id ? 'primary' : ''}`} onClick={() => setStyleId(s.id)}>
              {s.name} <span style={{ opacity: 0.7 }}>({s.samples.length})</span>
            </button>
          ))}
          <button
            className="btn small ghost"
            onClick={() => {
              const s = createStyle(`${t('hw.newStyle')} ${profile.styles.length + 1}`);
              void save({ ...profile, styles: [...profile.styles, s] });
              setStyleId(s.id);
            }}
          >
            <Plus size={14} /> {t('hw.newStyle')}
          </button>
        </div>
        {style && (
          <div className="btn-row">
            <input
              key={style.id}
              className="input small"
              style={{ maxWidth: 220 }}
              defaultValue={style.name}
              aria-label={t('common.rename')}
              onBlur={(e) => {
                const v = e.currentTarget.value.trim();
                if (v && v !== style.name) void saveStyle({ ...style, name: v });
              }}
            />
            <button
              className="btn small ghost"
              onClick={() => {
                const d = duplicateStyle(style);
                void save({ ...profile, styles: [...profile.styles, d] });
                setStyleId(d.id);
              }}
            >
              <Copy size={14} /> {t('common.duplicate')}
            </button>
            <button className="btn small ghost" onClick={() => downloadBlob(exportStyle(style, profile.name), `${safeFilename(`${profile.name}-${style.name}`)}.inkfont.json`, 'application/json')}>
              <Download size={14} /> {t('hw.exportStyle')}
            </button>
            <button
              className="btn small ghost danger"
              disabled={profile.styles.length <= 1}
              onClick={async () => {
                if (!(await confirm(t('common.confirmDelete', { name: style.name }), { danger: true }))) return;
                const rest = profile.styles.filter((s) => s.id !== style.id);
                void save({ ...profile, styles: rest });
                setStyleId(rest[0]?.id ?? '');
              }}
            >
              <Trash2 size={14} /> {t('hw.deleteStyle')}
            </button>
          </div>
        )}
        <Seg
          value={tab}
          onChange={setTab}
          options={(['capture', 'samples', 'quality', 'test', 'metrics'] as Tab[]).map((x) => ({ value: x, label: t(`hw.${x}` as MessageKey) }))}
        />
      </div>
      {style && tab === 'capture' && <CaptureView style={style} onSave={saveStyle} />}
      {style && tab === 'samples' && <SamplesView style={style} onSave={saveStyle} />}
      {style && tab === 'quality' && <QualityView style={style} />}
      {style && tab === 'test' && <TestView profile={profile} style={style} />}
      {style && tab === 'metrics' && <MetricsView style={style} onSave={saveStyle} />}
    </div>
  );
}

/* ---------------- Capture ---------------- */

function CaptureView({ style, onSave }: { style: HandwritingStyle; onSave: (s: HandwritingStyle) => Promise<unknown> }) {
  const t = useT();
  const toast = useToast();
  const [setId, setSetId] = useState<SetId>('lowercase');
  const chars = setChars(setId);
  const [target, setTarget] = useState(chars[0] ?? 'a');
  const [custom, setCustom] = useState('');
  const [autoAdvance, setAutoAdvance] = useState(true);
  const [strokes, setStrokes] = useState<number[][][]>([]);
  const [hasPressure, setHasPressure] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const drawing = useRef<{ id: number; t0: number } | null>(null);
  const captureStart = useRef(0);
  const [size, setSize] = useState({ w: 800, h: 360 });
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const s of style.samples) m.set(s.grapheme, (m.get(s.grapheme) ?? 0) + 1);
    return m;
  }, [style.samples]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const m = style.metrics;
  const baselineY = size.h * 0.64;
  const xHeightPx = size.h * 0.2;
  const unit = xHeightPx / m.xHeight;

  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.round(size.w * dpr);
    c.height = Math.round(size.h * dpr);
    const ctx = c.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.w, size.h);
    const line = (y: number, color: string, dash: number[] = []) => {
      ctx.strokeStyle = color;
      ctx.setLineDash(dash);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(size.w, y);
      ctx.stroke();
    };
    line(baselineY - m.ascender * unit, '#d8dee8', [4, 4]);
    line(baselineY - m.capHeight * unit, '#c9d3e2', [2, 4]);
    line(baselineY - xHeightPx, '#8fb0e6', [6, 4]);
    line(baselineY, '#2f5bd3');
    line(baselineY + m.descender * unit, '#d8dee8', [4, 4]);
    ctx.setLineDash([]);
    ctx.strokeStyle = '#1b1f27';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const s of strokes) {
      for (let i = 1; i < s.length; i++) {
        const p = s[i]!;
        ctx.lineWidth = p.length > 3 ? 1 + 3 * p[3]! : 2.2;
        ctx.beginPath();
        ctx.moveTo(s[i - 1]![0]!, s[i - 1]![1]!);
        ctx.lineTo(p[0]!, p[1]!);
        ctx.stroke();
      }
      if (s.length === 1) {
        ctx.beginPath();
        ctx.arc(s[0]![0]!, s[0]![1]!, 1.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }, [strokes, size, baselineY, xHeightPx, unit, m]);

  const point = (e: PointerEvent): number[] => {
    const r = canvasRef.current!.getBoundingClientRect();
    const p = [e.clientX - r.left, e.clientY - r.top, Math.round(e.timeStamp - (drawing.current?.t0 ?? e.timeStamp))];
    if (e.pointerType === 'pen') p.push(Math.round(e.pressure * 1000) / 1000);
    return p;
  };

  const save = async () => {
    const g = (custom.trim() || target).normalize('NFC');
    try {
      const sample = normalizeCapture(strokes, { baselineY, xHeightPx }, style.metrics, g);
      await onSave({ ...style, samples: [...style.samples, sample] });
      setStrokes([]);
      toast(`${t('hw.saved')}: ${g}`);
      if (autoAdvance && !custom.trim()) advance();
    } catch (e) {
      toast(errorMessage(e), 'err');
    }
  };
  const advance = () => {
    const i = chars.indexOf(target);
    setTarget(chars[(i + 1) % chars.length] ?? target);
    setStrokes([]);
  };
  const current = custom.trim() || target;

  return (
    <div className="section">
      <div className="card section">
        <div className="btn-row">
          <select className="input small" style={{ width: 180 }} value={setId} onChange={(e) => {
            const id = e.currentTarget.value as SetId;
            setSetId(id);
            setTarget(setChars(id)[0] ?? 'a');
          }} aria-label={t('hw.charSet')}>
            {SET_IDS.map((id) => (
              <option key={id} value={id}>
                {t(`hw.set.${id}` as MessageKey)}
              </option>
            ))}
          </select>
          <input className="input small" style={{ width: 220 }} placeholder={t('hw.custom')} value={custom} maxLength={64} onChange={(e) => setCustom(e.currentTarget.value)} />
          <label className="check" style={{ fontSize: 13 }}>
            <input type="checkbox" checked={autoAdvance} onChange={(e) => setAutoAdvance(e.currentTarget.checked)} />
            {t('hw.autoAdvance')}
          </label>
        </div>
        <div className="char-grid" role="listbox" aria-label="Characters">
          {chars.map((ch) => {
            const n = counts.get(ch) ?? 0;
            const goal = /[enisratdhulcgmobwfkzvpy]/i.test(ch) && ch.length === 1 ? 12 : 5;
            return (
              <button key={ch} role="option" aria-selected={ch === target && !custom} aria-pressed={ch === target && !custom} className={`char-cell ${n === 0 ? 'missing' : n >= goal ? 'good' : ''}`} onClick={() => {
                setCustom('');
                setTarget(ch);
                setStrokes([]);
              }} style={ch.length > 1 ? { fontSize: 13 } : undefined}>
                {ch}
                <span className="count">{n}</span>
              </button>
            );
          })}
        </div>
      </div>
      <div className="card section">
        <div className="btn-row" style={{ justifyContent: 'space-between' }}>
          <div className="btn-row">
            <span className="target-glyph" aria-live="polite">
              {current}
            </span>
            <div>
              <div>{t('hw.writeHere', { g: current })}</div>
              <div className="faint" style={{ fontSize: 12 }}>
                {t('hw.variants', { n: counts.get(current) ?? 0 })} · {hasPressure ? t('hw.pressure') : t('hw.noPressure')}
              </div>
            </div>
          </div>
          <div className="btn-row">
            <button className="btn small" disabled={!strokes.length} onClick={() => setStrokes((s) => s.slice(0, -1))}>
              <Undo2 size={14} /> {t('hw.undoStroke')}
            </button>
            <button className="btn small" disabled={!strokes.length} onClick={() => setStrokes([])}>
              <Eraser size={14} /> {t('hw.clear')}
            </button>
            <button className="btn small" onClick={advance}>
              <SkipForward size={14} /> {t('hw.skip')}
            </button>
            <button className="btn small primary" disabled={!strokes.length} onClick={save} data-testid="save-sample">
              {t('hw.saveSample')}
            </button>
          </div>
        </div>
        <div ref={wrapRef} className="capture-pad" data-testid="capture-pad">
          <canvas
            ref={canvasRef}
            style={{ width: size.w, height: size.h }}
            onPointerDown={(e) => {
              if (e.button !== 0 && e.pointerType === 'mouse') return;
              if (drawing.current) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              // Times are relative to the first stroke of the sample, so pauses between strokes are kept.
              if (!strokes.length) captureStart.current = e.timeStamp;
              drawing.current = { id: e.pointerId, t0: captureStart.current };
              if (e.pointerType === 'pen') setHasPressure(true);
              setStrokes((s) => [...s, [point(e.nativeEvent)]]);
            }}
            onPointerMove={(e) => {
              if (drawing.current?.id !== e.pointerId) return;
              const evs = e.nativeEvent.getCoalescedEvents?.() ?? [e.nativeEvent];
              const pts = (evs.length ? evs : [e.nativeEvent]).map(point);
              setStrokes((s) => {
                const copy = s.slice();
                copy[copy.length - 1] = [...copy[copy.length - 1]!, ...pts];
                return copy;
              });
            }}
            onPointerUp={(e) => {
              if (drawing.current?.id === e.pointerId) drawing.current = null;
            }}
            onPointerCancel={(e) => {
              if (drawing.current?.id === e.pointerId) drawing.current = null;
            }}
          />
        </div>
      </div>
    </div>
  );
}

/* ---------------- Samples ---------------- */

function SampleThumb({ s, metrics }: { s: HandwritingSample; metrics: StyleMetrics }) {
  const top = -metrics.ascender;
  const h = metrics.ascender + metrics.descender;
  const w = Math.max(s.advance, h * 0.6);
  return (
    <svg viewBox={`${-h * 0.15} ${top - h * 0.1} ${w + h * 0.3} ${h * 1.2}`} style={{ width: '100%', height: '100%' }} aria-label={s.grapheme}>
      <line x1={-h} x2={w + h} y1={0} y2={0} stroke="#9fc3e8" strokeWidth={h * 0.008} />
      <line x1={-h} x2={w + h} y1={-metrics.xHeight} y2={-metrics.xHeight} stroke="#d0dcef" strokeWidth={h * 0.008} strokeDasharray={`${h * 0.03} ${h * 0.02}`} />
      <path d={polylinesToD(s.strokes.map((st) => st.points.map((p) => [p[0], p[1]] as const)))} fill="none" stroke="#1b1f27" strokeWidth={h * 0.025} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function SamplesView({ style, onSave }: { style: HandwritingStyle; onSave: (s: HandwritingStyle) => Promise<unknown> }) {
  const t = useT();
  const graphemes = useMemo(() => [...new Set(style.samples.map((s) => s.grapheme))].sort((a, b) => a.localeCompare(b)), [style.samples]);
  const [filter, setFilter] = useState<string>('');
  const list = style.samples.filter((s) => !filter || s.grapheme === filter);
  const update = (id: string, fn: (s: HandwritingSample) => HandwritingSample | null) =>
    onSave({ ...style, samples: style.samples.flatMap((s) => (s.id === id ? (fn(s) ?? []) : [s])) });
  return (
    <div className="card section">
      <div className="btn-row">
        <select className="input small" style={{ width: 160 }} value={filter} onChange={(e) => setFilter(e.currentTarget.value)} aria-label="Filter">
          <option value="">{t('hw.all', { n: style.samples.length })}</option>
          {graphemes.map((g) => (
            <option key={g} value={g}>
              {g} ({style.samples.filter((s) => s.grapheme === g).length})
            </option>
          ))}
        </select>
      </div>
      {list.length === 0 ? (
        <p className="muted">{t('hw.noSamples', { g: filter || '…' })}</p>
      ) : (
        <div className="sample-grid">
          {list.slice(0, 600).map((s) => (
            <div key={s.id} className={`sample-cell ${s.weight === 0 ? 'disabled' : ''}`} tabIndex={0}>
              <SampleThumb s={s} metrics={style.metrics} />
              <span className="tag badge">
                {s.grapheme}
                {!s.source.exact && ` · ${t('hw.approx')}`}
              </span>
              <div className="actions">
                <button className="icon-btn small" title={s.weight === 0 ? t('hw.enable') : t('hw.disable')} aria-label={s.weight === 0 ? t('hw.enable') : t('hw.disable')} onClick={() => update(s.id, (x) => ({ ...x, weight: x.weight === 0 ? 1 : 0 }))}>
                  {s.weight === 0 ? <RotateCcw size={13} /> : <Ban size={13} />}
                </button>
                <button className="icon-btn small" title={t('common.delete')} aria-label={t('common.delete')} onClick={() => update(s.id, () => null)}>
                  <Trash2 size={13} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ---------------- Quality ---------------- */

function QualityView({ style }: { style: HandwritingStyle }) {
  const t = useT();
  const q = useMemo(() => qualityReport(style), [style]);
  return (
    <div className="card section">
      <div className="stat-grid">
        <div className="stat">
          <div className="v">{q.totalSamples}</div>
          <div className="k">{t('hw.samples')}</div>
        </div>
        <div className="stat">
          <div className="v">{q.graphemes.length}</div>
          <div className="k">{t('hw.graphemes')}</div>
        </div>
        <div className="stat">
          <div className="v">{Math.round(q.approximateShare * 100)}%</div>
          <div className="k">{t('hw.approx')}</div>
        </div>
        <div className="stat">
          <div className="v">{q.duplicates.length}</div>
          <div className="k">{t('hw.duplicates', { n: '' }).trim()}</div>
        </div>
      </div>
      <h3>{t('hw.coverage')}</h3>
      {(Object.keys(q.coverage) as CharacterSetId[]).map((id) => (
        <div key={id} style={{ display: 'grid', gridTemplateColumns: '140px 1fr 48px', gap: 10, alignItems: 'center' }}>
          <span>{t(`hw.set.${id}` as MessageKey)}</span>
          <div className="coverage-bar">
            <div style={{ width: `${q.coverage[id] * 100}%` }} />
          </div>
          <span className="mono">{Math.round(q.coverage[id] * 100)}%</span>
          {q.missing[id].length > 0 && (
            <span className="faint" style={{ gridColumn: '2 / 4', fontSize: 12 }}>
              {t('hw.missing')}: {q.missing[id].join(' ')}
            </span>
          )}
        </div>
      ))}
      {q.warnings.length === 0 ? (
        <Notice kind="ok">{t('hw.allGood')}</Notice>
      ) : (
        <>
          {q.duplicates.length > 0 && <Notice kind="warn">{t('hw.duplicates', { n: q.duplicates.length })}</Notice>}
          {q.approximateShare > 0.5 && <Notice kind="warn">{t('hw.approxShare', { p: Math.round(q.approximateShare * 100) })}</Notice>}
        </>
      )}
      <h3>{t('hw.variants', { n: '' }).trim()}</h3>
      <div className="char-grid">
        {q.graphemes.map((g) => (
          <div key={g.grapheme} className={`char-cell ${g.count >= g.target ? 'good' : ''}`} title={`${g.count}/${g.target}`}>
            {g.grapheme}
            <span className="count">
              {g.count}/{g.target}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ---------------- Test ---------------- */

function TestView({ profile, style }: { profile: HandwritingProfile; style: HandwritingStyle }) {
  const t = useT();
  const app = useApp();
  const toast = useToast();
  const [text, setText] = useState(t('hw.testDefault'));
  const [preset, setPreset] = useState<VariationPreset>('natural');
  const [intensity, setIntensity] = useState(1);
  const [seed, setSeed] = useState(1);
  const [xHeight, setXHeight] = useState(3);
  const width = 170;
  const layout = useMemo(
    () =>
      layoutText(text, handwritingProvider(style), {
        xHeight,
        width,
        preset,
        intensity,
        seed,
        fallback: singleLineProvider(BUILTIN_FONTS[DEFAULT_FONT_ID]!),
      }),
    [text, style, preset, intensity, seed, xHeight],
  );
  const missing = [...new Set(layout.missing.concat(layout.fallbackUsed))];
  const h = Math.max(20, layout.height + xHeight * 3);
  const fallbackSet = new Set(layout.glyphs.map((g, i) => (g.fallback ? i : -1)).filter((i) => i >= 0));
  const own = layout.strokes.filter((_, i) => !fallbackSet.has(layout.strokeGlyph[i]!));
  const fb = layout.strokes.filter((_, i) => fallbackSet.has(layout.strokeGlyph[i]!));
  return (
    <div className="card section">
      <label className="field">
        <span>{t('hw.testText')}</span>
        <textarea className="input" rows={3} value={text} maxLength={4000} onChange={(e) => setText(e.currentTarget.value)} />
      </label>
      <div className="btn-row">
        <select className="input small" style={{ width: 160 }} value={preset} onChange={(e) => setPreset(e.currentTarget.value as VariationPreset)} aria-label={t('hw.preset')}>
          {PRESETS.map((p) => (
            <option key={p} value={p}>
              {t(`hw.preset.${p}` as MessageKey)}
            </option>
          ))}
        </select>
        <label className="field" style={{ width: 160 }}>
          <span>
            {t('editor.intensity')} {intensity.toFixed(2)}
          </span>
          <input type="range" min={0} max={2} step={0.05} value={intensity} onChange={(e) => setIntensity(Number(e.currentTarget.value))} />
        </label>
        <div style={{ width: 130 }}>
          <NumField label="x" title={t('editor.xHeight')} value={xHeight} min={1} max={20} step={0.5} suffix="mm" onChange={(v) => v !== null && setXHeight(v)} />
        </div>
        <button className="btn small" onClick={() => setSeed(Math.floor(Math.random() * 1e9))}>
          <Dices size={14} /> {t('editor.newSeed')}
        </button>
        <button
          className="btn small"
          onClick={async () => {
            const doc = createDocument(`${profile.name} — ${style.name}`);
            const pg = doc.pages[0]!;
            pg.layers[0]!.objects.push({
              id: newId('txt'),
              type: 'text',
              text,
              font: { kind: 'handwriting', profileId: profile.id, styleId: style.id },
              xHeight,
              width: pg.width - pg.margins.left - pg.margins.right,
              align: 'left',
              lineHeight: 1,
              variation: { preset, intensity, seed },
              transform: identityTransform(pg.margins.left, pg.margins.top),
            });
            try {
              await api.documents.put(doc.id, doc);
              await app.refreshDocuments();
              navigate({ name: 'editor', id: doc.id });
            } catch (e) {
              toast(errorMessage(e), 'err');
            }
          }}
        >
          <FilePlus2 size={14} /> {t('home.newDocument')}
        </button>
      </div>
      {missing.length > 0 && <Notice kind="warn">{t('editor.missingGlyphs', { chars: missing.join(' ') })}</Notice>}
      <div className="preview-paper" style={{ padding: 8 }}>
        <svg viewBox={`-4 -4 ${width + 8} ${h + 8}`} style={{ width: '100%', display: 'block' }} aria-label={text}>
          <path d={polylinesToD(own)} fill="none" stroke="#1b1f27" strokeWidth={0.35} strokeLinecap="round" strokeLinejoin="round" />
          <path d={polylinesToD(fb)} fill="none" stroke="#c43d3d" strokeWidth={0.35} strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </div>
      <p className="faint" style={{ fontSize: 12 }}>
        {t('hw.testStats', { g: segmentGraphemes(text).length, l: layout.lineCount, s: seed })}
        {fb.length > 0 ? ` · ${t('hw.fallbackRed')}` : ''}
      </p>
    </div>
  );
}

/* ---------------- Metrics ---------------- */

function MetricsView({ style, onSave }: { style: HandwritingStyle; onSave: (s: HandwritingStyle) => Promise<unknown> }) {
  const t = useT();
  const m = style.metrics;
  const set = (k: keyof StyleMetrics, v: number | null) => v !== null && onSave({ ...style, metrics: { ...m, [k]: v } });
  return (
    <div className="card section" style={{ maxWidth: 520 }}>
      <p className="muted">{t('hw.metricsHelp')}</p>
      <div className="grid2">
        {(['xHeight', 'capHeight', 'ascender', 'descender', 'wordSpacing', 'letterSpacing', 'lineHeight'] as (keyof StyleMetrics)[]).map((k) => (
          <label key={k} className="field">
            <span>{k}</span>
            <NumField value={m[k]} min={k === 'letterSpacing' ? -10 : 0.1} max={200} step={0.1} onChange={(v) => set(k, v)} />
          </label>
        ))}
      </div>
    </div>
  );
}
