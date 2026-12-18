// SPDX-License-Identifier: AGPL-3.0-only
import { useMemo, useState } from 'react';
import { Ban, CheckCircle2, Copy, CornerRightUp, CornerUpRight, Download, FileSignature, History, Plus, RotateCcw, Signature, Trash2 } from 'lucide-react';
import {
  BUILTIN_COLLECTIONS,
  createProfile,
  createStyle,
  detectJoins,
  duplicateStyle,
  exportProfile,
  exportStyle,
  qualityReport,
  type CharacterSetId,
  type HandwritingProfile,
  type HandwritingSample,
  type HandwritingStyle,
  type StyleMetrics,
} from '@inkplot/core';
import { downloadBlob, safeFilename } from '../api';
import { textLang, useT, type MessageKey } from '../i18n';
import { navigate, useApp } from '../store';
import { SignatureLibrary } from '../components/Signatures';
import { ProfileVersion, VersionHistoryDialog } from '../components/VersionHistory';
import { Dialog, Empty, errorMessage, Notice, NumField, Seg, useConfirm, useToast } from '../ui';
import { polylinesToD } from '../components/render';
import { TestView } from './HandwritingTest';
import { CaptureView } from './HandwritingCapture';

export function HandwritingPage({ id }: { id?: string }) {
  const t = useT();
  const app = useApp();
  const [creating, setCreating] = useState(false);
  const signatures = id === 'signatures';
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
          <>
            <div className="card">
              <Empty icon={<Signature size={40} />} title={t('hw.noProfiles')} hint={t('hw.noProfilesHint')}>
                <button className="btn primary" onClick={() => setCreating(true)}>
                  <Plus size={16} /> {t('hw.newProfile')}
                </button>
                <a className="btn" href="#/handwriting/signatures">
                  <FileSignature size={16} /> {t('sig.title')}
                </a>
              </Empty>
            </div>
            {signatures && <SignatureLibrary />}
          </>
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
                <div className="divider" role="separator" />
                <a className="list-item" aria-current={signatures} href="#/handwriting/signatures" style={{ color: 'inherit', textDecoration: 'none' }} data-testid="signature-library">
                  <FileSignature size={16} className="faint" />
                  <span style={{ flex: 1 }}>{t('sig.title')}</span>
                </a>
              </div>
            </div>
            {signatures ? <SignatureLibrary /> : profile ? <ProfileView key={profile.id} profile={profile} /> : <Notice kind="err">{t('hw.notFound')}</Notice>}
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
      p.styles[0]!.name = t('hw.everyday');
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
  const [captureRequest, setCaptureRequest] = useState<{ g: string; n: number } | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const style = profile.styles.find((s) => s.id === styleId) ?? profile.styles[0];

  const save = (p: HandwritingProfile) => app.saveProfile(p).catch((e) => toast(errorMessage(e), 'err'));
  const saveStyle = (s: HandwritingStyle) => save({ ...profile, styles: profile.styles.map((x) => (x.id === s.id ? s : x)) });

  return (
    <div className="section">
      <div className="card section">
        <div className="card-header" style={{ marginBottom: 0 }}>
          <input
            // A restored version can bring another name.
            key={profile.name}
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
            <button className="btn small" onClick={() => setHistoryOpen(true)} data-testid="open-history">
              <History size={14} /> {t('history.title')}
            </button>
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
              {s.name} <span>({s.samples.length})</span>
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
          label={t('hw.title')}
          value={tab}
          onChange={setTab}
          options={(['capture', 'samples', 'quality', 'test', 'metrics'] as Tab[]).map((x) => ({ value: x, label: t(`hw.${x}` as MessageKey) }))}
        />
      </div>
      {style && tab === 'capture' && (
        <CaptureView key={`${style.id}:${captureRequest?.n ?? 0}`} initialCustom={captureRequest?.g} profile={profile} style={style} onSave={saveStyle} onSaveProfile={save} />
      )}
      {style && tab === 'samples' && <SamplesView style={style} onSave={saveStyle} />}
      {style && tab === 'quality' && <QualityView profile={profile} style={style} />}
      {style && tab === 'test' && (
        <TestView
          profile={profile}
          style={style}
          onCapture={(g) => {
            setCaptureRequest((r) => ({ g, n: (r?.n ?? 0) + 1 }));
            setTab('capture');
          }}
        />
      )}
      {style && tab === 'metrics' && <MetricsView style={style} onSave={saveStyle} />}
      {historyOpen && (
        <VersionHistoryDialog<HandwritingProfile>
          collection="profiles"
          id={profile.id}
          name={profile.name}
          onRestore={(p) => app.saveProfile(p)}
          renderVersion={(p) => <ProfileVersion profile={p} />}
          onClose={() => setHistoryOpen(false)}
        />
      )}
    </div>
  );
}

/* ---------------- Capture ---------------- */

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

/** Lead-in / lead-out switches: show the detected join state and let the user override it. */
function JoinToggles({ s, xHeight, onChange }: { s: HandwritingSample; xHeight: number; onChange: (joins: HandwritingSample['joins']) => void }) {
  const t = useT();
  const auto = useMemo(() => detectJoins(s.strokes.map((st) => st.points.map((p) => [p[0], p[1]] as const)), s.advance, xHeight), [s.strokes, s.advance, xHeight]);
  if (s.kind !== 'glyph' && s.kind !== 'ligature') return null;
  const state = { entry: s.joins?.entry ?? auto.entry, exit: s.joins?.exit ?? auto.exit };
  const toggle = (k: 'entry' | 'exit') => onChange({ ...s.joins, [k]: !state[k] });
  return (
    <>
      {(['entry', 'exit'] as const).map((k) => {
        const label = `${t(k === 'entry' ? 'hw.joinIn' : 'hw.joinOut')}${s.joins?.[k] === undefined ? ` ${t('hw.joinAuto')}` : ''}`;
        return (
          <button key={k} className={`icon-btn small join-toggle${state[k] ? ' on' : ''}`} aria-pressed={state[k]} title={label} aria-label={label} onClick={() => toggle(k)}>
            {k === 'entry' ? <CornerRightUp size={13} /> : <CornerUpRight size={13} />}
          </button>
        );
      })}
    </>
  );
}

function SamplesView({ style, onSave }: { style: HandwritingStyle; onSave: (s: HandwritingStyle) => Promise<unknown> }) {
  const t = useT();
  const confirm = useConfirm();
  const graphemes = useMemo(() => [...new Set(style.samples.map((s) => s.grapheme))].sort((a, b) => a.localeCompare(b)), [style.samples]);
  const [filter, setFilter] = useState<string>('');
  const list = style.samples.filter((s) => !filter || s.grapheme === filter);
  const update = (id: string, fn: (s: HandwritingSample) => HandwritingSample | null) =>
    onSave({ ...style, samples: style.samples.flatMap((s) => (s.id === id ? (fn(s) ?? []) : [s])) });
  return (
    <div className="card section">
      <div className="btn-row">
        <select className="input small" style={{ width: 160 }} value={filter} onChange={(e) => setFilter(e.currentTarget.value)} aria-label={t('hw.filter')}>
          <option value="">{t('hw.all', { n: style.samples.length })}</option>
          {graphemes.map((g) => (
            <option key={g} value={g}>
              {g} ({style.samples.filter((s) => s.grapheme === g).length})
            </option>
          ))}
        </select>
      </div>
      {list.length === 0 ? (
        <p className="muted">{filter ? t('hw.noSamples', { g: filter }) : t('hw.firstSample')}</p>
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
                <JoinToggles s={s} xHeight={style.metrics.xHeight} onChange={(joins) => update(s.id, (x) => ({ ...x, joins }))} />
                <button className="icon-btn small" title={s.weight === 0 ? t('hw.enable') : t('hw.disable')} aria-label={s.weight === 0 ? t('hw.enable') : t('hw.disable')} onClick={() => update(s.id, (x) => ({ ...x, weight: x.weight === 0 ? 1 : 0 }))}>
                  {s.weight === 0 ? <RotateCcw size={13} /> : <Ban size={13} />}
                </button>
                <button className="icon-btn small" title={t('common.delete')} aria-label={t('common.delete')} onClick={async () => {
                  if (await confirm(t('hw.removeSample', { g: s.grapheme }), { danger: true, confirmLabel: t('common.delete') })) await update(s.id, () => null);
                }}>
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

function QualityView({ profile, style }: { profile: HandwritingProfile; style: HandwritingStyle }) {
  const t = useT();
  const q = useMemo(() => qualityReport(style), [style]);
  // Kana and kanji collections the style has begun, and the writer's own collections.
  const more = useMemo(() => {
    const have = new Set(style.samples.map((s) => s.grapheme));
    const rows: { id: string; label: string; chars: readonly string[] }[] = [];
    for (const c of BUILTIN_COLLECTIONS) if (c.group !== 'latin' && c.chars.some((ch) => have.has(ch))) rows.push({ id: c.id, label: t(`hw.set.${c.id}` as MessageKey), chars: c.chars });
    for (const c of profile.collections ?? []) rows.push({ id: c.id, label: c.name, chars: c.chars });
    return rows.map((r) => {
      const missing = r.chars.filter((ch) => !have.has(ch));
      return { ...r, missing, coverage: r.chars.length ? (r.chars.length - missing.length) / r.chars.length : 1 };
    });
  }, [style.samples, profile.collections, t]);
  const outliers = useMemo(() => {
    const by = new Map<string, number>();
    for (const o of q.outliers) by.set(o.grapheme, (by.get(o.grapheme) ?? 0) + 1);
    return [...by].map(([g, n]) => (n > 1 ? `${g} ×${n}` : g)).join(', ');
  }, [q.outliers]);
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
      {more.map((r) => (
        <div key={r.id} style={{ display: 'grid', gridTemplateColumns: '140px 1fr 48px', gap: 10, alignItems: 'center' }}>
          <span>{r.label}</span>
          <div className="coverage-bar">
            <div style={{ width: `${r.coverage * 100}%` }} />
          </div>
          <span className="mono">{Math.round(r.coverage * 100)}%</span>
          {r.missing.length > 0 && (
            <span className="faint" style={{ gridColumn: '2 / 4', fontSize: 12 }}>
              {t('hw.missing')}: {r.missing.slice(0, 80).join(' ')}
              {r.missing.length > 80 && ` … (+${r.missing.length - 80})`}
            </span>
          )}
        </div>
      ))}
      {q.warnings.length === 0 ? (
        <Notice kind="ok">{t('hw.allGood')}</Notice>
      ) : (
        <>
          {q.duplicates.length > 0 && <Notice kind="warn">{t('hw.duplicates', { n: q.duplicates.length })}</Notice>}
          {q.outliers.length > 0 && <Notice kind="warn">{t('hw.outliers', { list: outliers })}</Notice>}
          {q.approximateShare > 0.5 && <Notice kind="warn">{t('hw.approxShare', { p: Math.round(q.approximateShare * 100) })}</Notice>}
        </>
      )}
      <h3>{t('hw.variants', { n: '' }).trim()}</h3>
      <div className="char-grid">
        {q.graphemes.map((g) => (
          <div key={g.grapheme} className={`char-cell ${g.count >= g.target ? 'good' : ''}`} title={`${g.count}/${g.target}`} lang={textLang(g.grapheme)}>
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

/* ---------------- Metrics ---------------- */

function MetricsView({ style, onSave }: { style: HandwritingStyle; onSave: (s: HandwritingStyle) => Promise<unknown> }) {
  const t = useT();
  const m = style.metrics;
  const set = (k: keyof StyleMetrics, v: number | null) => v !== null && onSave({ ...style, metrics: { ...m, [k]: v } });
  return (
    <div className="card section" style={{ maxWidth: 520 }}>
      <p className="muted">{t('hw.metricsHelp')}</p>
      <div className="grid2">
        {(['xHeight', 'capHeight', 'ascender', 'descender', 'wordSpacing', 'letterSpacing', 'lineHeight', 'cellSize'] as const).map((k) => (
          <label key={k} className="field">
            <span>{t(`hw.m.${k}`)}</span>
            <NumField value={m[k] ?? m.xHeight * 2.1} min={k === 'letterSpacing' ? -10 : 0.1} max={200} step={0.1} onChange={(v) => set(k, v)} />
          </label>
        ))}
      </div>
    </div>
  );
}
