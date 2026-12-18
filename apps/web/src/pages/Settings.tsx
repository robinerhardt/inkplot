// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useState } from 'react';
import { Download, LogOut, Plus, Trash2, Upload } from 'lucide-react';
import { KanjiVgLimitError, kanjiVgFont, MAX_PAPER_TYPES, newId, PAPER_THICKNESS, readKanjiVgFile, type PaperType } from '@inkplot/core';
import { api, forgetDevice, offline, setOfflineCopies, type AuthStatus } from '../api';
import { Logo, Wordmark } from '../components/Brand';
import { formatDay, formatNumber, LANGUAGES, useLang, useT, type MessageKey } from '../i18n';
import { getTouchMode, setTouchMode, type TouchMode } from '../pen';
import { useApp } from '../store';
import { errorMessage, Notice, NumField, pickFile, Seg, useConfirm, useToast } from '../ui';

/** Keys (a translated description, or key caps that read the same everywhere) and what they do. */
const SHORTCUTS: [keys: MessageKey | { caps: string }, action: MessageKey][] = [
  [{ caps: 'V / H / P / L / R / O / T' }, 'kb.tools'],
  ['kb.pan.keys', 'kb.pan'],
  ['kb.zoom.keys', 'kb.zoom'],
  [{ caps: '⌘Z / ⇧⌘Z' }, 'kb.undo'],
  [{ caps: '⌘C / ⌘X / ⌘V / ⌘D' }, 'kb.clipboard'],
  [{ caps: '⌘G / ⇧⌘G' }, 'kb.group'],
  [{ caps: '⌘A' }, 'kb.selectAll'],
  ['kb.nudge.keys', 'kb.nudge'],
  ['kb.order.keys', 'kb.order'],
  [{ caps: '⌫' }, 'kb.delete'],
  [{ caps: '⌘0 / ⌘+ / ⌘−' }, 'kb.view'],
  ['kb.pages.keys', 'kb.pages'],
  ['kb.constrain.keys', 'kb.constrain'],
  ['kb.noSnap.keys', 'kb.noSnap'],
];

export function SettingsPage() {
  const t = useT();
  const lang = useLang();
  const app = useApp();
  const toast = useToast();
  const confirm = useConfirm();
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  useEffect(() => {
    // Unknown without the server: the card is left out.
    api.auth.status().then(setAuth, () => setAuth(null));
  }, []);
  const logout = async (everywhere: boolean) => {
    const waiting = offline.state.pending > 0;
    const label = t(everywhere ? 'settings.logoutAll' : 'settings.logout');
    const message = `${t(everywhere ? 'settings.logoutAllConfirm' : 'settings.logoutConfirm')}${waiting ? ` ${t('settings.logoutPending')}` : ''}`;
    if (!(await confirm(message, { danger: waiting, title: label, confirmLabel: label }))) return;
    try {
      await (everywhere ? api.auth.logoutAll() : api.auth.logout());
    } catch (e) {
      // Without the server the login cannot end: nothing is removed either.
      toast(errorMessage(e), 'err');
      return;
    }
    await forgetDevice();
    location.reload();
  };
  const papers = app.settings.papers ?? [];
  const setPapers = (next: PaperType[]) => {
    app.updateSettings({ papers: next }).catch((e: unknown) => toast(errorMessage(e), 'err'));
  };
  const [about, setAbout] = useState<{ version: string; license?: string; sourceUrl?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [touchMode, setTouchState] = useState<TouchMode>(getTouchMode);
  const [kept, setKept] = useState<number | null>(null);
  const { sync, refreshDocuments, refreshPrinters, refreshProfiles, documents, printers, profiles } = app;
  // Counted again whenever what the app has loaded changes (loading is what fills the copies).
  useEffect(() => {
    let live = true;
    void offline.count().then((n) => live && setKept(n));
    return () => {
      live = false;
    };
  }, [sync, documents, printers, profiles]);

  const switchOffline = async (on: boolean) => {
    if (!on) {
      if (sync.pending) return toast(t('settings.offlinePendingFirst'), 'err');
      if (!(await confirm(t('settings.offlineRemoveConfirm'), { confirmLabel: t('settings.offlineRemove'), danger: true }))) return;
    }
    try {
      await setOfflineCopies(on);
      if (on) await Promise.allSettled([refreshDocuments(), refreshPrinters(), refreshProfiles()]);
      else toast(t('settings.offlineRemoved'));
    } catch (e) {
      toast(errorMessage(e), 'err');
    }
  };
  const s = app.settings;

  useEffect(() => {
    api
      .health()
      .then((h) => setAbout(h as { version: string; license?: string; sourceUrl?: string }))
      .catch(() => setAbout(null));
  }, []);

  const update = (patch: Partial<typeof s>) => app.updateSettings(patch).catch((e) => toast(errorMessage(e), 'err'));

  /** Read the user's KanjiVG file here in the browser and store only the stroke paths on the server. */
  const importKanjiVg = async () => {
    const f = await pickFile('.xml,.gz,.zip,.svg');
    if (!f) return;
    setBusy(true);
    try {
      const read = readKanjiVgFile(new Uint8Array(await f.arrayBuffer()));
      if (!read.glyphs.size) {
        toast(t('settings.kanjivgEmpty'), 'err');
        return;
      }
      const r = await api.kanjiVg.put(kanjiVgFont(read, f.name));
      await app.refreshKanjiVg();
      const skipped = read.rejected.length ? ` · ${t('settings.kanjivgRejected', { n: read.rejected.length })}` : '';
      toast(t('settings.kanjivgImported', { n: r.characters }) + skipped);
    } catch (e) {
      toast(e instanceof KanjiVgLimitError ? t(`settings.kanjivg.${e.code}`, { n: e.limit }) : errorMessage(e), 'err');
    } finally {
      setBusy(false);
    }
  };
  const removeKanjiVg = async () => {
    if (!(await confirm(t('settings.kanjivgRemoveConfirm'), { confirmLabel: t('common.delete'), danger: true }))) return;
    setBusy(true);
    try {
      await api.kanjiVg.remove();
      await app.refreshKanjiVg();
      toast(t('settings.kanjivgRemoved'));
    } catch (e) {
      toast(errorMessage(e), 'err');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page-scroll">
      <div className="page-inner" style={{ maxWidth: 760 }}>
        <header className="page-header">
          <h1>{t('settings.title')}</h1>
        </header>

        <section className="card section" aria-labelledby="ap-h">
          <h2 id="ap-h">{t('settings.appearance')}</h2>
          <div className="field">
            <span>{t('settings.theme')}</span>
            <Seg
              value={s.theme}
              onChange={(v) => update({ theme: v })}
              options={[
                { value: 'system', label: t('settings.theme.system') },
                { value: 'light', label: t('settings.theme.light') },
                { value: 'dark', label: t('settings.theme.dark') },
              ]}
            />
          </div>
          <div className="field">
            <span>{t('settings.language')}</span>
            <Seg
              value={s.language}
              onChange={(v) => update({ language: v })}
              label={t('settings.language')}
              options={LANGUAGES.map((l) => ({ value: l.value, label: l.label, lang: l.value }))}
            />
          </div>
          <label className="field" style={{ maxWidth: 360 }}>
            <span>{t('settings.defaultPrinter')}</span>
            <select className="input" value={s.defaultPrinterId ?? ''} onChange={(e) => update({ defaultPrinterId: e.currentTarget.value || null })}>
              <option value="">{t('common.none')}</option>
              {app.printers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        </section>

        <section className="card section" aria-labelledby="touch-h">
          <h2 id="touch-h">{t('settings.touch')}</h2>
          <div className="field">
            <span>{t('settings.touchMode')}</span>
            <Seg
              value={touchMode}
              label={t('settings.touchMode')}
              onChange={(v) => {
                setTouchMode(v);
                setTouchState(v);
              }}
              options={[
                { value: 'auto', label: t('settings.touch.auto') },
                { value: 'pen', label: t('settings.touch.pen') },
                { value: 'any', label: t('settings.touch.any') },
              ]}
            />
          </div>
          <p className="muted">{t('settings.touchHint')}</p>
        </section>

        <section className="card section" aria-labelledby="pens-h" data-testid="saved-pens">
          <h2 id="pens-h">{t('settings.savedPens')}</h2>
          <p className="muted">{t('settings.savedPensHint')}</p>
          {(app.settings.pens ?? []).length === 0 ? (
            <p className="faint" style={{ margin: 0 }}>{t('settings.noSavedPens')}</p>
          ) : (
            <ul className="plain-list" style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 6 }}>
              {(app.settings.pens ?? []).map((pen) => (
                <li key={pen.id} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span aria-hidden="true" style={{ width: 16, height: 16, borderRadius: 4, background: pen.color, border: '1px solid var(--border)', flex: 'none' }} />
                  <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{pen.name}</span>
                  <span className="faint mono" style={{ fontSize: 12 }}>
                    {pen.color} · {formatNumber(lang, pen.width, 2)} mm
                  </span>
                  <button
                    className="icon-btn small"
                    aria-label={t('settings.removeSavedPen', { name: pen.name })}
                    title={t('settings.removeSavedPen', { name: pen.name })}
                    onClick={() => {
                      app
                        .updateSettings({ pens: (app.settings.pens ?? []).filter((p) => p.id !== pen.id) })
                        .catch((e: unknown) => toast(errorMessage(e), 'err'));
                    }}
                  >
                    <Trash2 size={14} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="card section" aria-labelledby="papers-h" data-testid="paper-types">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <h2 id="papers-h" style={{ margin: 0 }}>{t('settings.papers')}</h2>
            <button
              className="btn small"
              disabled={papers.length >= MAX_PAPER_TYPES}
              onClick={() => setPapers([...papers, { id: newId('paper'), name: t('names.newPaper', { n: papers.length + 1 }), thickness: 0.1 }])}
              data-testid="add-paper"
            >
              <Plus size={14} /> {t('settings.addPaper')}
            </button>
          </div>
          <p className="muted">{t('settings.papersHint')}</p>
          {papers.length === 0 ? (
            <p className="faint" style={{ margin: 0 }}>{t('settings.noPapers')}</p>
          ) : (
            <div className="paper-list">
              <div className="faint paper-grid paper-head" style={{ fontSize: 12 }} aria-hidden="true">
                <span>{t('common.name')}</span>
                <span>{t('settings.paperThickness')}</span>
                <span title={t('settings.paperSpeedHint')}>{t('settings.paperSpeed')}</span>
                <span />
              </div>
              {papers.map((paper) => (
                <PaperRow
                  key={paper.id}
                  paper={paper}
                  onChange={(next) => setPapers(papers.map((p) => (p.id === paper.id ? next : p)))}
                  onRemove={() => setPapers(papers.filter((p) => p.id !== paper.id))}
                />
              ))}
            </div>
          )}
        </section>

        <section className="card section" aria-labelledby="offline-h">
          <h2 id="offline-h">{t('settings.offline')}</h2>
          <p className="muted">{t('settings.offlineText')}</p>
          <div className="field">
            <span>{t('settings.offlineCopies')}</span>
            <Seg
              value={sync.enabled ? 'on' : 'off'}
              label={t('settings.offlineCopies')}
              onChange={(v) => void switchOffline(v === 'on')}
              options={[
                { value: 'on', label: t('settings.offlineOn') },
                { value: 'off', label: t('settings.offlineOff') },
              ]}
            />
          </div>
          <p className="muted" data-testid="offline-status">
            {sync.enabled ? (kept === null ? '' : t('settings.offlineStatus', { n: kept })) : t('settings.offlineOffStatus')}
          </p>
          {sync.pending > 0 && <p className="muted">{t('settings.offlinePending', { n: sync.pending })}</p>}
        </section>

        {auth && (
          <section className="card section" aria-labelledby="login-h" data-testid="login-settings">
            <h2 id="login-h">{t('settings.login')}</h2>
            {auth.enabled ? (
              <>
                <p className="muted">{t('settings.loginOn')}</p>
                <div className="btn-row">
                  <button className="btn" onClick={() => void logout(false)} data-testid="logout">
                    <LogOut size={15} /> {t('settings.logout')}
                  </button>
                  <button className="btn" onClick={() => void logout(true)} data-testid="logout-all">
                    {t('settings.logoutAll')}
                  </button>
                </div>
              </>
            ) : (
              <p className="muted">{t('settings.loginOff')}</p>
            )}
          </section>
        )}

        <section className="card section" aria-labelledby="data-h">
          <h2 id="data-h">{t('settings.data')}</h2>
          <div>
            <a className="btn" href={api.backupUrl} download>
              <Download size={16} /> {t('settings.backup')}
            </a>
            <p className="muted" style={{ marginTop: 6 }}>
              {t('settings.backupHint')}
            </p>
          </div>
          <div>
            <button
              className="btn"
              disabled={busy}
              onClick={async () => {
                const f = await pickFile('.zip,application/zip');
                if (!f) return;
                if (!(await confirm(t('settings.restoreHint'), { confirmLabel: t('settings.restore') }))) return;
                setBusy(true);
                try {
                  const r = await api.restore(f);
                  await Promise.all([app.refreshDocuments(), app.refreshPrinters(), app.refreshProfiles()]);
                  toast(t('settings.restored', { n: r.restored }));
                } catch (e) {
                  toast(errorMessage(e), 'err');
                } finally {
                  setBusy(false);
                }
              }}
            >
              <Upload size={16} /> {t('settings.restore')}
            </button>
            <p className="muted" style={{ marginTop: 6 }}>
              {t('settings.restoreHint')}
            </p>
          </div>
        </section>

        <section className="card section" aria-labelledby="kvg-h">
          <h2 id="kvg-h">{t('settings.kanjivg')}</h2>
          <p>{t('settings.kanjivgText')}</p>
          <p className="muted">{t('settings.kanjivgLicence')}</p>
          <p role="status">
            {app.kanjiVg
              ? t('settings.kanjivgStatus', { n: formatNumber(lang, Object.keys(app.kanjiVg.glyphs).length), file: app.kanjiVg.source, date: formatDay(lang, app.kanjiVg.importedAt) })
              : t('settings.kanjivgNone')}
          </p>
          <div className="btn-row">
            <button className="btn" disabled={busy} onClick={importKanjiVg}>
              <Upload size={16} /> {t('settings.kanjivgImport')}
            </button>
            {app.kanjiVg && (
              <button className="btn" disabled={busy} onClick={removeKanjiVg}>
                <Trash2 size={16} /> {t('common.delete')}
              </button>
            )}
          </div>
        </section>

        <section className="card section" aria-labelledby="priv-h">
          <h2 id="priv-h">{t('settings.privacy')}</h2>
          <p>{t('settings.privacyText')}</p>
        </section>

        <section className="card section" aria-labelledby="kb-h">
          <h2 id="kb-h">{t('settings.shortcuts')}</h2>
          <table className="simple">
            <tbody>
              {SHORTCUTS.map(([k, v]) => (
                <tr key={v}>
                  <td style={{ width: '45%' }}>
                    <span className="kbd">{typeof k === 'string' ? t(k) : k.caps}</span>
                  </td>
                  <td>{t(v)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="hint">{t('kb.ime')}</p>
        </section>

        <section className="card section about" aria-labelledby="about-h">
          <h2 id="about-h">{t('settings.about')}</h2>
          <div className="about-brand">
            <Logo size={48} />
            <div>
              <Wordmark height={20} />
              <p className="about-tagline">{t('brand.tagline')}</p>
            </div>
          </div>
          <p>{t('settings.aboutDescription')}</p>
          <p className="muted">
            {about?.version ? `${t('settings.aboutVersion', { version: about.version })} · ` : ''}Copyright © 2026 Robin Erhardt and InkPlot contributors
          </p>
          <p className="muted">{t('settings.aboutLicense')}</p>
          {about?.sourceUrl ? (
            <p>
              {t('settings.aboutSource')}: <a href={about.sourceUrl} rel="noreferrer noopener" target="_blank">{about.sourceUrl}</a>
            </p>
          ) : (
            app.online === false && <Notice kind="warn">{t('home.serverUnavailable')}</Notice>
          )}
          <p className="faint" style={{ fontSize: 12.5 }}>
            {t('settings.aboutNotices')}
          </p>
        </section>
      </div>
    </div>
  );
}

/** One paper type: name, thickness and highest drawing speed, each saved when the field is left. */
function PaperRow({ paper, onChange, onRemove }: { paper: PaperType; onChange: (p: PaperType) => void; onRemove: () => void }) {
  const t = useT();
  const [name, setName] = useState(paper.name);
  const [seen, setSeen] = useState(paper.name);
  if (seen !== paper.name) {
    setSeen(paper.name);
    setName(paper.name);
  }
  const commitName = () => {
    const v = name.trim().slice(0, 100);
    if (v && v !== paper.name) onChange({ ...paper, name: v });
    else setName(paper.name);
  };
  return (
    <div className="paper-grid" data-testid="paper-row">
      <input
        className="input small"
        value={name}
        maxLength={100}
        aria-label={t('common.name')}
        onChange={(e) => setName(e.currentTarget.value)}
        onBlur={commitName}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      />
      <NumField
        title={t('settings.paperThickness')}
        value={paper.thickness}
        min={PAPER_THICKNESS.min}
        max={PAPER_THICKNESS.max}
        step={0.01}
        digits={2}
        suffix="mm"
        onChange={(v) => v !== null && v !== paper.thickness && onChange({ ...paper, thickness: v })}
      />
      <NumField
        title={t('settings.paperSpeedHint')}
        value={paper.drawSpeed ?? null}
        allowEmpty
        min={0.1}
        max={1000}
        step={1}
        digits={1}
        suffix="mm/s"
        onChange={(v) => {
          if ((v ?? undefined) === paper.drawSpeed) return;
          const { drawSpeed: _old, ...rest } = paper;
          onChange(v === null ? rest : { ...rest, drawSpeed: v });
        }}
      />
      <button className="icon-btn small" aria-label={t('settings.removePaper', { name: paper.name })} title={t('settings.removePaper', { name: paper.name })} onClick={onRemove}>
        <Trash2 size={14} />
      </button>
    </div>
  );
}
