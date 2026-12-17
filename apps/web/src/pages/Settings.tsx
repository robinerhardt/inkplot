// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useState } from 'react';
import { Download, Upload } from 'lucide-react';
import { api } from '../api';
import { useT } from '../i18n';
import { useApp } from '../store';
import { errorMessage, Notice, pickFile, Seg, useConfirm, useToast } from '../ui';

const SHORTCUTS: [string, string][] = [
  ['V / H / P / L / R / O / T', 'Select · Pan · Pen · Line · Rectangle · Ellipse · Text'],
  ['Space + drag', 'Pan'],
  ['⌘/Ctrl + scroll, pinch', 'Zoom'],
  ['⌘Z / ⇧⌘Z', 'Undo / Redo'],
  ['⌘C / ⌘X / ⌘V / ⌘D', 'Copy / Cut / Paste / Duplicate'],
  ['⌘G / ⇧⌘G', 'Group / Ungroup'],
  ['⌘A', 'Select all'],
  ['Arrows (⇧ ×10, ⌥ ×0.1)', 'Nudge 1 mm'],
  ['[ / ] (⇧ = to back/front)', 'Stacking order'],
  ['⌫', 'Delete'],
  ['⌘0 / ⌘+ / ⌘−', 'Fit / Zoom in / Zoom out'],
  ['PageUp / PageDown', 'Previous / next page'],
  ['⇧ while dragging', 'Constrain'],
  ['⌥ while dragging', 'Disable snapping'],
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
              options={[
                { value: 'en', label: 'English' },
                { value: 'de', label: 'Deutsch' },
              ]}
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
                <tr key={k}>
                  <td style={{ width: '45%' }}>
                    <span className="kbd">{k}</span>
                  </td>
                  <td>{v}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section className="card section" aria-labelledby="about-h">
          <h2 id="about-h">{t('settings.about')}</h2>
          <p>
            InkPlot {about?.version ?? ''} · Copyright © 2026 Robin Erhardt and InkPlot contributors
          </p>
          <p className="muted">
            Free software under the GNU Affero General Public License v3.0 only (AGPL-3.0-only), without any warranty. Your documents, handwriting profiles and generated output are yours
            and are not covered by this license.
          </p>
          {about?.sourceUrl ? (
            <p>
              Source code: <a href={about.sourceUrl} rel="noreferrer noopener" target="_blank">{about.sourceUrl}</a>
            </p>
          ) : (
            app.online === false && <Notice kind="warn">{t('home.serverUnavailable')}</Notice>
          )}
          <p className="faint" style={{ fontSize: 12.5 }}>
            Third-party components and their licenses are listed in THIRD_PARTY_NOTICES.md in the source distribution. Hershey fonts: originally created by Dr. A. V. Hershey at the U. S. National
            Bureau of Standards; data format by James Hurt, Cognition, Inc.
          </p>
        </section>
      </div>
    </div>
  );
}
