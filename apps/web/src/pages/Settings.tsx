// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useState } from 'react';
import { Download, Upload } from 'lucide-react';
import { api } from '../api';
import { Logo, Wordmark } from '../components/Brand';
import { LANGUAGES, useT, type MessageKey } from '../i18n';
import { useApp } from '../store';
import { errorMessage, Notice, pickFile, Seg, useConfirm, useToast } from '../ui';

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
  const app = useApp();
  const toast = useToast();
  const confirm = useConfirm();
  const [about, setAbout] = useState<{ version: string; license?: string; sourceUrl?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const s = app.settings;

  useEffect(() => {
    api
      .health()
      .then((h) => setAbout(h as { version: string; license?: string; sourceUrl?: string }))
      .catch(() => setAbout(null));
  }, []);

  const update = (patch: Partial<typeof s>) => app.updateSettings(patch).catch((e) => toast(errorMessage(e), 'err'));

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
