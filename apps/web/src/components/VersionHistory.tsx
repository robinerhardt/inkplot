// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Version history: the earlier versions the server keeps of a document or handwriting profile
 * (store.ts on the server). Choosing one shows it; restoring hands it to the page, which saves
 * it like any change, after the server has kept the current version for good.
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Bookmark, ChevronLeft, ChevronRight, History, Trash2 } from 'lucide-react';
import type { HandwritingProfile, InkDocument, ResourceResolver } from '@inkplot/core';
import { api, type RevisionInfo } from '../api';
import type { Collection } from '../offline';
import { formatDate, useLang, useT } from '../i18n';
import { Dialog, Empty, errorMessage, Notice, useConfirm, useToast } from '../ui';
import { PageView } from './render';

export function VersionHistoryDialog<T>({
  collection,
  id,
  name,
  renderVersion,
  beforeChange,
  onRestore,
  onClose,
}: {
  collection: Collection;
  id: string;
  /** The item's name, for the confirmation before deleting the history. */
  name: string;
  renderVersion: (item: T, revision: RevisionInfo) => ReactNode;
  /** Save what the page shows, so the server keeps the version the user sees. */
  beforeChange?: () => Promise<void>;
  onRestore: (item: T) => void | Promise<void>;
  onClose: () => void;
}) {
  const t = useT();
  const lang = useLang();
  const toast = useToast();
  const confirm = useConfirm();
  const [list, setList] = useState<RevisionInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<RevisionInfo | null>(null);
  const [shown, setShown] = useState<{ rev: string; item: T } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    () =>
      api.revisions.list(collection, id).then(
        (l) => {
          setList(l);
          setError(null);
        },
        (e: unknown) => setError(errorMessage(e)),
      ),
    [collection, id],
  );
  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!chosen) return;
    let live = true;
    api.revisions.get<T>(collection, id, chosen.id).then(
      (item) => live && setShown({ rev: chosen.id, item }),
      (e: unknown) => live && setError(errorMessage(e)),
    );
    return () => {
      live = false;
    };
  }, [chosen, collection, id]);

  const item = shown && chosen && shown.rev === chosen.id ? shown.item : null;

  const run = async (task: () => Promise<void>) => {
    setBusy(true);
    try {
      await task();
    } catch (e) {
      toast(errorMessage(e), 'err');
    } finally {
      setBusy(false);
    }
  };

  const keepNow = () =>
    run(async () => {
      await beforeChange?.();
      const kept = await api.revisions.keep(collection, id);
      await load();
      setChosen(kept);
      toast(t('history.keptNow'));
    });

  const restore = () =>
    run(async () => {
      if (!item) return;
      await beforeChange?.();
      // The version shown until now stays in the history.
      await api.revisions.keep(collection, id);
      await onRestore(item);
      toast(t('history.restored'));
      onClose();
    });

  const clear = async () => {
    if (!(await confirm(t('history.clearConfirm', { name }), { danger: true, title: t('history.clear'), confirmLabel: t('history.clear') }))) return;
    await run(async () => {
      await api.revisions.clear(collection, id);
      setList([]);
      setChosen(null);
      toast(t('history.cleared'));
    });
  };

  return (
    <Dialog
      title={t('history.title')}
      onClose={onClose}
      wide
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {t('common.close')}
          </button>
          <button className="btn primary" disabled={!item || busy} onClick={() => void restore()} data-testid="restore-version">
            {t('history.restore')}
          </button>
        </>
      }
    >
      <p className="muted" style={{ marginTop: 0 }}>
        {t('history.intro')}
      </p>
      {error && <Notice kind="err">{error}</Notice>}
      {!list && !error && <p className="muted">{t('common.loading')}</p>}
      {list && !list.length && <Empty icon={<History size={32} />} title={t('history.none')} hint={t('history.noneHint')} />}
      {list && list.length > 0 && (
        <div className="history-grid">
          <div className="list history-list" role="listbox" aria-label={t('history.versions')}>
            {list.map((r) => (
              <button key={r.id} className="list-item" role="option" aria-selected={chosen?.id === r.id} onClick={() => setChosen(r)} data-testid="version">
                <span style={{ flex: 1 }}>{formatDate(lang, r.savedAt)}</span>
                {r.kept && (
                  <span className="badge" title={t('history.keptHint')}>
                    <Bookmark size={11} /> {t('history.kept')}
                  </span>
                )}
              </button>
            ))}
          </div>
          <div className="history-preview" aria-live="polite">
            {!chosen && <p className="muted">{t('history.choose')}</p>}
            {chosen && !item && !error && <p className="muted">{t('common.loading')}</p>}
            {chosen && item && renderVersion(item, chosen)}
          </div>
        </div>
      )}
      {list && (
        <div className="btn-row">
          <button className="btn small" onClick={() => void keepNow()} disabled={busy} data-testid="keep-version">
            <Bookmark size={14} /> {t('history.keepNow')}
          </button>
          {list.length > 0 && (
            <button className="btn small" onClick={() => void clear()} disabled={busy} data-testid="clear-history">
              <Trash2 size={14} /> {t('history.clear')}
            </button>
          )}
        </div>
      )}
    </Dialog>
  );
}

/** A document version: its pages, one at a time. */
export function DocumentVersion({ doc, resolver, pageIndex }: { doc: InkDocument; resolver: ResourceResolver; pageIndex: number }) {
  const t = useT();
  const [index, setIndex] = useState(() => Math.max(0, Math.min(pageIndex, doc.pages.length - 1)));
  const page = doc.pages[index] ?? doc.pages[0];
  if (!page) return null;
  return (
    <div className="history-doc">
      <div className="history-page" style={{ aspectRatio: `${page.width} / ${page.height}` }}>
        <PageView doc={doc} page={page} resolver={resolver} style={{ width: '100%', height: '100%', display: 'block' }} />
      </div>
      <div className="history-caption">
        <strong>{doc.name}</strong>
        {doc.pages.length > 1 && (
          <span className="history-pager">
            <button className="icon-btn" aria-label={t('history.prevPage')} title={t('history.prevPage')} disabled={index === 0} onClick={() => setIndex(index - 1)}>
              <ChevronLeft size={16} />
            </button>
            <span>{t('history.page', { n: index + 1, total: doc.pages.length })}</span>
            <button className="icon-btn" aria-label={t('history.nextPage')} title={t('history.nextPage')} disabled={index >= doc.pages.length - 1} onClick={() => setIndex(index + 1)}>
              <ChevronRight size={16} />
            </button>
          </span>
        )}
      </div>
    </div>
  );
}

/** A handwriting profile version: its styles and what they hold. */
export function ProfileVersion({ profile }: { profile: HandwritingProfile }) {
  const t = useT();
  return (
    <div className="history-doc">
      <strong>{profile.name}</strong>
      <ul className="history-styles">
        {profile.styles.map((s) => {
          const chars = [...new Set(s.samples.map((x) => x.grapheme))];
          return (
            <li key={s.id}>
              <span>{s.name}</span>{' '}
              <span className="muted">{t('history.styleCounts', { chars: t('history.chars', { n: chars.length }), samples: t('history.samples', { n: s.samples.length }) })}</span>
              {chars.length > 0 && <span className="history-chars">{chars.slice(0, 80).join(' ')}{chars.length > 80 ? ' …' : ''}</span>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
