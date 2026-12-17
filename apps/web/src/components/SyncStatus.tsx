// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect } from 'react';
import { AlertTriangle, CloudOff, CloudUpload, RefreshCw } from 'lucide-react';
import { offline } from '../api';
import { formatDate, useLang, useT } from '../i18n';
import { useApp } from '../store';
import { useToast } from '../ui';

/**
 * Sidebar entry for the connection and changes waiting for the server; nothing while all is in
 * sync. Selecting it sends waiting changes now.
 */
export function SyncStatus() {
  const { sync } = useApp();
  const t = useT();
  let icon: React.ReactNode;
  let label: string;
  let hint: string;
  let kind: 'offline' | 'busy' | 'failed' | 'pending';
  if (sync.reachable === false) {
    [icon, label, hint, kind] = [<CloudOff size={18} />, t('sync.offline'), sync.enabled ? t('sync.offlineHint') : t('error.unreachable'), 'offline'];
  } else if (sync.syncing) {
    [icon, label, hint, kind] = [<RefreshCw size={18} className="spin" />, t('sync.syncing'), t('sync.pendingHint'), 'busy'];
  } else if (sync.failed) {
    [icon, label, hint, kind] = [<AlertTriangle size={18} />, t('sync.failed', { n: sync.failed }), t('sync.failedHint'), 'failed'];
  } else if (sync.pending) {
    [icon, label, hint, kind] = [<CloudUpload size={18} />, t('sync.pending', { n: sync.pending }), t('sync.pendingHint'), 'pending'];
  } else return null;
  return (
    <button type="button" className="nav-item sync-status" data-kind={kind} data-testid="sync-status" title={hint} aria-label={`${label}. ${hint}`} onClick={() => void offline.sync()}>
      {icon}
      <span className="label">{label}</span>
    </button>
  );
}

/** Tells the user how changes made apart were settled, and reloads what changed. */
export function SyncReports() {
  const t = useT();
  const lang = useLang();
  const toast = useToast();
  const { refreshDocuments, refreshPrinters, refreshProfiles } = useApp();
  useEffect(() => {
    offline.copyName = (name) => t('sync.copyName', { name, date: formatDate(lang, new Date().toISOString()) });
  }, [t, lang]);
  useEffect(
    () =>
      offline.onReport((r) => {
        if (r.kind === 'copied') toast(t('sync.copied', { name: r.name, copy: r.copyName }), 'warn');
        else if (r.kind === 'merged') toast(t('sync.merged', { name: r.name }), 'warn');
        else if (r.kind === 'kept') toast(t('sync.kept', { name: r.name }), 'warn');
        else toast(t('sync.refused', { name: r.name, message: r.message }), 'err');
        if (r.collection === 'documents') void refreshDocuments().catch(() => undefined);
        else if (r.collection === 'printers') void refreshPrinters().catch(() => undefined);
        else if (r.collection === 'profiles') void refreshProfiles().catch(() => undefined);
      }),
    [t, toast, refreshDocuments, refreshPrinters, refreshProfiles],
  );
  return null;
}
