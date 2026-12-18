// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Backups in Settings: the server's backup folder and its schedule, and restoring a backup
 * (uploaded, or from the folder) after showing what it holds and what it would change.
 */
import { useCallback, useEffect, useState } from 'react';
import { Archive, Download, RotateCcw, Trash2 } from 'lucide-react';
import { api, DEFAULT_BACKUP_SCHEDULE, type BackupInfo, type BackupSchedule, type BackupStatus, type RestoreResult } from '../api';
import { formatDate, formatNumber, useLang, useT, type Lang, type MessageKey, type TFunc } from '../i18n';
import { useApp } from '../store';
import { errorMessage, Notice, NumField, useConfirm, useToast } from '../ui';

const ITEM_KEYS: [collection: keyof RestoreResult['items'], key: MessageKey][] = [
  ['documents', 'restore.documents'],
  ['templates', 'restore.templates'],
  ['profiles', 'restore.profiles'],
  ['signatures', 'restore.signatures'],
  ['printers', 'restore.printers'],
];

/** A size for people: 830 KB, 12.4 MB. */
export function formatSize(lang: Lang, bytes: number): string {
  if (bytes < 1024 * 1024) return `${formatNumber(lang, Math.max(1, Math.round(bytes / 1024)), 0)} KB`;
  return `${formatNumber(lang, bytes / (1024 * 1024), 1)} MB`;
}

function listOf(lang: Lang, parts: string[]): string {
  try {
    return new Intl.ListFormat(lang, { style: 'long', type: 'conjunction' }).format(parts);
  } catch {
    return parts.join(', ');
  }
}

/** What a backup holds and what restoring it would change, one statement per line. */
export function describeRestore(t: TFunc, lang: Lang, r: RestoreResult): string {
  const parts = ITEM_KEYS.flatMap(([c, key]) => (r.items[c] ? [t(key, { n: r.items[c] })] : []));
  if (r.settings) parts.push(t('restore.settingsPart'));
  if (r.kanjiVg) parts.push(t('restore.kanjiVgPart'));
  const items = parts.length ? listOf(lang, parts) : t('restore.empty');
  const lines = [r.createdAt ? t('restore.summary', { date: formatDate(lang, r.createdAt), items }) : t('restore.summaryUndated', { items })];
  if (r.restored) lines.push(r.replaced ? `${t('restore.writes', { n: r.restored })} ${t('restore.replaces', { n: r.replaced })}` : t('restore.writes', { n: r.restored }));
  if (r.settingsChanged) lines.push(t('restore.settingsReplaced'));
  if (r.kanjiVgChanged) lines.push(t('restore.kanjiVgReplaced'));
  if (r.skipped.length) lines.push(t('restore.skipped', { n: r.skipped.length }));
  return lines.join('\n');
}

export type BackupSource = { file: Blob } | { name: string };

/** Restore a backup: the server checks it first, and the user sees what would change. */
export function useRestore(): (source: BackupSource) => Promise<void> {
  const t = useT();
  const lang = useLang();
  const app = useApp();
  const toast = useToast();
  const confirm = useConfirm();
  const { refreshSettings, refreshDocuments, refreshPrinters, refreshProfiles, refreshKanjiVg } = app;
  return useCallback(
    async (source: BackupSource) => {
      const send = (check: boolean) => ('file' in source ? api.restore(source.file, check) : api.backups.restore(source.name, check));
      try {
        const check = await send(true);
        if (!check.restored && !check.settingsChanged && !check.kanjiVgChanged) {
          toast(t('restore.nothing'));
          return;
        }
        const label = t('settings.restore');
        if (!(await confirm(describeRestore(t, lang, check), { title: label, confirmLabel: label, danger: check.replaced > 0 || check.settingsChanged }))) return;
        const done = await send(false);
        await Promise.allSettled([refreshSettings(), refreshDocuments(), refreshPrinters(), refreshProfiles(), refreshKanjiVg()]);
        toast(done.restored ? t('settings.restored', { n: done.restored }) : t('restore.done'));
      } catch (e) {
        toast(errorMessage(e), 'err');
      }
    },
    [t, lang, toast, confirm, refreshSettings, refreshDocuments, refreshPrinters, refreshProfiles, refreshKanjiVg],
  );
}

/** Settings card: the schedule, and the backups in the server's folder. */
export function BackupsCard() {
  const t = useT();
  const lang = useLang();
  const app = useApp();
  const toast = useToast();
  const confirm = useConfirm();
  const restore = useRestore();
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const schedule = app.settings.backups ?? DEFAULT_BACKUP_SCHEDULE;

  const load = useCallback(
    () =>
      api.backups.status().then(
        (s) => {
          setStatus(s);
          setError(null);
        },
        (e: unknown) => setError(errorMessage(e)),
      ),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const setSchedule = (next: BackupSchedule) => {
    app.updateSettings({ backups: next }).then(load, (e: unknown) => toast(errorMessage(e), 'err'));
  };

  const act = async (task: () => Promise<void>) => {
    setBusy(true);
    try {
      await task();
    } catch (e) {
      toast(errorMessage(e), 'err');
    } finally {
      setBusy(false);
      await load();
    }
  };

  const remove = async (b: BackupInfo) => {
    if (!(await confirm(t('backups.deleteConfirm', { date: formatDate(lang, b.createdAt) }), { danger: true }))) return;
    await act(() => api.backups.remove(b.name).then(() => undefined));
  };

  return (
    <section className="card section" aria-labelledby="backups-h" data-testid="backup-settings">
      <h2 id="backups-h">{t('backups.title')}</h2>
      <p className="muted">{t('backups.intro')}</p>
      <div className="backup-schedule">
        <label className="field">
          <span>{t('backups.every')}</span>
          <select className="input" value={schedule.every} onChange={(e) => setSchedule({ ...schedule, every: e.currentTarget.value as BackupSchedule['every'] })} data-testid="backup-every">
            <option value="off">{t('backups.off')}</option>
            <option value="day">{t('backups.daily')}</option>
            <option value="week">{t('backups.weekly')}</option>
          </select>
        </label>
        <div className="field">
          <span>{t('backups.keep')}</span>
          <NumField title={t('backups.keep')} value={schedule.keep} min={1} max={100} step={1} digits={0} onChange={(v) => v !== null && setSchedule({ ...schedule, keep: Math.round(v) })} />
        </div>
      </div>
      {error && <Notice kind="err">{error}</Notice>}
      {status && (
        <>
          <p className="muted backup-folder">
            {t('backups.folder', { dir: status.dir })}
            {status.next && (
              <>
                <br />
                {t('backups.next', { date: formatDate(lang, status.next) })}
              </>
            )}
          </p>
          {status.lastError && <Notice kind="err">{t('backups.failed', { date: formatDate(lang, status.lastError.at), message: status.lastError.message })}</Notice>}
          {status.backups.length ? (
            <ul className="backup-list" aria-label={t('backups.list')}>
              {status.backups.map((b) => {
                const date = formatDate(lang, b.createdAt);
                return (
                  <li key={b.name} className="backup-row" data-testid="backup-row">
                    <span>{date}</span>
                    <span className="muted">{formatSize(lang, b.size)}</span>
                    <span className="backup-actions">
                      <a className="icon-btn" href={api.backups.url(b.name)} download={b.name} title={t('backups.download')} aria-label={`${t('backups.download')}: ${date}`}>
                        <Download size={15} />
                      </a>
                      <button className="icon-btn" disabled={busy} title={t('backups.restoreThis')} aria-label={`${t('backups.restoreThis')}: ${date}`} onClick={() => void act(() => restore({ name: b.name }))} data-testid="restore-backup">
                        <RotateCcw size={15} />
                      </button>
                      <button className="icon-btn" disabled={busy} title={t('backups.delete')} aria-label={`${t('backups.delete')}: ${date}`} onClick={() => void remove(b)}>
                        <Trash2 size={15} />
                      </button>
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="muted">{t('backups.none')}</p>
          )}
        </>
      )}
      <div>
        <button
          className="btn"
          disabled={busy || !status}
          onClick={() =>
            void act(async () => {
              const b = await api.backups.create();
              toast(t('backups.made', { date: formatDate(lang, b.createdAt) }));
            })
          }
          data-testid="backup-now"
        >
          <Archive size={16} /> {t('backups.now')}
        </button>
      </div>
    </section>
  );
}
