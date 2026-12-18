// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useRef, useState } from 'react';
import { Copy, Download, FilePen, FilePlus2, FileUp, LayoutTemplate, Mail, MoreHorizontal, Plus, Printer, Signature, Trash2 } from 'lucide-react';
import { calibrationStatus, copyDocument, newId, type DocumentSummary, type InkDocument } from '@inkplot/core';
import { api, downloadBlob, safeFilename } from '../api';
import { formatDate, useLang, useT } from '../i18n';
import { navigate, useApp } from '../store';
import { ContextMenu, Empty, errorMessage, Notice, pickFile, useConfirm, useToast } from '../ui';
import { NewDocumentDialog } from '../components/NewDocument';
import { ImportDialog } from '../components/ImportDialog';
import { PageView } from '../components/render';

export function HomePage() {
  const t = useT();
  const lang = useLang();
  const app = useApp();
  const toast = useToast();
  const confirm = useConfirm();
  const [newOpen, setNewOpen] = useState(false);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; doc: DocumentSummary } | null>(null);
  const [tplMenu, setTplMenu] = useState<{ x: number; y: number; tpl: DocumentSummary } | null>(null);
  const [templates, setTemplates] = useState<DocumentSummary[]>([]);
  const [fromTemplate, setFromTemplate] = useState<string | null>(null);
  const docs = [...app.documents].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const loadTemplates = () =>
    api.templates
      .list()
      .then((l) => setTemplates([...l].sort((a, b) => a.name.localeCompare(b.name))))
      .catch(() => setTemplates([]));
  useEffect(() => {
    void loadTemplates();
  }, []);

  /** Store a copy of the document as a template; a template of the same name is replaced after asking. */
  const saveAsTemplate = async (d: InkDocument) => {
    const same = templates.find((x) => x.name === d.name);
    if (same && !(await confirm(t('tpl.replace', { name: d.name }), { confirmLabel: t('tpl.replaceLabel') }))) return;
    const id = same?.id ?? newId('tpl');
    await api.templates.put(id, copyDocument(d, id, d.name));
    await loadTemplates();
    toast(t('tpl.saved', { name: d.name }));
  };

  const deleteTemplate = async (s: DocumentSummary) => {
    if (!(await confirm(t('tpl.confirmDelete', { name: s.name }), { danger: true }))) return;
    try {
      await api.templates.remove(s.id);
      await loadTemplates();
    } catch (e) {
      toast(errorMessage(e), 'err');
    }
  };

  const docAction = async (action: 'duplicate' | 'export' | 'delete' | 'template', s: DocumentSummary) => {
    try {
      if (action === 'delete') {
        if (!(await confirm(t('common.confirmDelete', { name: s.name }), { danger: true }))) return;
        await api.documents.remove(s.id);
        if (app.lastDocumentId === s.id) app.setLastDocumentId(null);
        await app.refreshDocuments();
        return;
      }
      const d = await api.documents.get(s.id);
      if (action === 'export') {
        downloadBlob(JSON.stringify(d, null, 1), `${safeFilename(d.name)}.inkplot.json`, 'application/json');
        return;
      }
      if (action === 'template') {
        await saveAsTemplate(d);
        return;
      }
      const copy = copyDocument(d, newId('doc'), t('common.copyOf', { name: d.name }));
      await api.documents.put(copy.id, copy);
      await app.refreshDocuments();
    } catch (e) {
      toast(errorMessage(e), 'err');
    }
  };

  return (
    <div
      className="page-scroll"
      onDragOver={(e) => e.dataTransfer.types.includes('Files') && e.preventDefault()}
      onDrop={(e) => {
        const f = e.dataTransfer.files[0];
        if (f) {
          e.preventDefault();
          setImportFile(f);
        }
      }}
    >
      <div className="page-inner">
        <header className="page-header">
          <div>
            <h1>{t('home.title')}</h1>
            <p className="muted">{t('home.subtitle')}</p>
          </div>
          <div className="btn-row">
            <button
              className="btn"
              onClick={async () => {
                const f = await pickFile('.svg,.goodnotes,.json,.txt,.md,.png,.jpg,.jpeg,.gcode,.gco,.nc,.pdf');
                if (f) setImportFile(f);
              }}
            >
              <FileUp size={16} /> {t('home.import')}
            </button>
            <button className="btn" onClick={() => navigate({ name: 'letter' })} data-testid="write-letter">
              <Mail size={16} /> {t('letter.write')}
            </button>
            <button className="btn primary" onClick={() => setNewOpen(true)} data-testid="new-document">
              <Plus size={16} /> {t('home.newDocument')}
            </button>
          </div>
        </header>

        {!app.profiles.length&&<section className="welcome">
          <div><h2>{t('flow.profile')}</h2><p>{t('guide.why')}</p></div>
          <a className="btn primary" href="#/handwriting/guide">{t('guide.start')}</a>
          <a className="btn" href="#/handwriting/manual">{t('guide.manual')}</a>
        </section>}
        {app.online === false && (app.sync.enabled ? <Notice kind="warn">{t('home.offline')}</Notice> : <Notice kind="err">{t('home.serverUnavailable')}</Notice>)}

        <section className="section" aria-labelledby="docs-h">
          <h2 id="docs-h">{t('home.documents')}</h2>
          {docs.length === 0 ? (
            <div className="card">
              <Empty icon={<FilePen size={36} />} title={t('home.noDocuments')} hint={t('home.noDocumentsHint')}>
                <button className="btn primary" onClick={() => setNewOpen(true)}>
                  <Plus size={16} /> {t('home.newDocument')}
                </button>
              </Empty>
            </div>
          ) : (
            <div className="tiles">
              {docs.map((d) => {
                const w = d.firstPage?.width ?? 210;
                const h = d.firstPage?.height ?? 297;
                const k = 110 / Math.max(w, h);
                return (
                  <div
                    key={d.id}
                    className="tile"
                    role="link"
                    tabIndex={0}
                    onClick={() => navigate({ name: 'editor', id: d.id })}
                    onKeyDown={(e) => e.key === 'Enter' && navigate({ name: 'editor', id: d.id })}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setMenu({ x: e.clientX, y: e.clientY, doc: d });
                    }}
                  >
                    <div className="tile-thumb">
                      <DocThumb summary={d} width={w * k} height={h * k} />
                    </div>
                    <div className="tile-body">
                      <div style={{ minWidth: 0 }}>
                        <div className="tile-title">{d.name}</div>
                        <div className="faint" style={{ fontSize: 12 }}>
                          {d.pageCount === 1 ? t('common.page') : t('common.pages', { n: d.pageCount })} · {formatDate(lang, d.updatedAt)}
                        </div>
                      </div>
                      <button
                        className="icon-btn small"
                        aria-label={t('common.menuFor', { name: d.name })}
                        onClick={(e) => {
                          e.stopPropagation();
                          const r = e.currentTarget.getBoundingClientRect();
                          setMenu({ x: r.left, y: r.bottom + 4, doc: d });
                        }}
                      >
                        <MoreHorizontal size={16} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {templates.length > 0 && (
          <section className="section" aria-labelledby="tpl-h">
            <h2 id="tpl-h">{t('tpl.mine')}</h2>
            <p className="faint" style={{ marginTop: -6 }}>
              {t('tpl.hint')}
            </p>
            <div className="tiles">
              {templates.map((d) => {
                const w = d.firstPage?.width ?? 210;
                const h = d.firstPage?.height ?? 297;
                const k = 110 / Math.max(w, h);
                return (
                  <div
                    key={d.id}
                    className="tile"
                    role="button"
                    tabIndex={0}
                    data-testid="template-tile"
                    onClick={() => setFromTemplate(d.id)}
                    onKeyDown={(e) => e.key === 'Enter' && setFromTemplate(d.id)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setTplMenu({ x: e.clientX, y: e.clientY, tpl: d });
                    }}
                  >
                    <div className="tile-thumb">
                      <DocThumb summary={d} width={w * k} height={h * k} source="templates" />
                    </div>
                    <div className="tile-body">
                      <div style={{ minWidth: 0 }}>
                        <div className="tile-title">
                          <LayoutTemplate size={13} className="faint" /> {d.name}
                        </div>
                        <div className="faint" style={{ fontSize: 12 }}>
                          {d.pageCount === 1 ? t('common.page') : t('common.pages', { n: d.pageCount })} · {Math.round(w)} × {Math.round(h)} mm
                        </div>
                      </div>
                      <button
                        className="icon-btn small"
                        aria-label={t('common.menuFor', { name: d.name })}
                        onClick={(e) => {
                          e.stopPropagation();
                          const r = e.currentTarget.getBoundingClientRect();
                          setTplMenu({ x: r.left, y: r.bottom + 4, tpl: d });
                        }}
                      >
                        <MoreHorizontal size={16} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        <div className="cols2">
          <section className="card" aria-labelledby="prof-h">
            <div className="card-header">
              <h2 id="prof-h">{t('home.profiles')}</h2>
              <a className="btn small" href="#/handwriting">
                <Signature size={14} /> {t('nav.handwriting')}
              </a>
            </div>
            {app.profiles.length === 0 ? (
              <p className="muted">{t('home.noProfilesHint')}</p>
            ) : (
              <div className="list">
                {app.profiles.map((p) => (
                  <a key={p.id} className="list-item" href={`#/handwriting/${encodeURIComponent(p.id)}`} style={{ color: 'inherit', textDecoration: 'none' }}>
                    <Signature size={16} className="faint" />
                    <span style={{ flex: 1 }}>{p.name}</span>
                    <span className="badge">{t('home.samples', { n: p.styles.reduce((n, s) => n + s.samples.length, 0) })}</span>
                  </a>
                ))}
              </div>
            )}
          </section>
          <PrinterSummaryCard />
        </div>
      </div>
      {(newOpen || fromTemplate) && (
        <NewDocumentDialog
          templates={templates}
          initialTemplate={fromTemplate ?? undefined}
          onClose={() => {
            setNewOpen(false);
            setFromTemplate(null);
          }}
        />
      )}
      {tplMenu && (
        <ContextMenu
          x={tplMenu.x}
          y={tplMenu.y}
          onClose={() => setTplMenu(null)}
          items={[
            { label: t('tpl.newFrom'), icon: <FilePlus2 size={14} />, onSelect: () => setFromTemplate(tplMenu.tpl.id) },
            'separator',
            { label: t('common.delete'), icon: <Trash2 size={14} />, danger: true, onSelect: () => void deleteTemplate(tplMenu.tpl) },
          ]}
        />
      )}
      {importFile && <ImportDialog file={importFile} onClose={() => setImportFile(null)} />}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            { label: t('common.open'), icon: <FilePen size={14} />, onSelect: () => navigate({ name: 'editor', id: menu.doc.id }) },
            { label: t('common.duplicate'), icon: <Copy size={14} />, onSelect: () => void docAction('duplicate', menu.doc) },
            { label: t('common.export'), icon: <Download size={14} />, onSelect: () => void docAction('export', menu.doc) },
            { label: t('tpl.saveAs'), icon: <LayoutTemplate size={14} />, onSelect: () => void docAction('template', menu.doc) },
            'separator',
            { label: t('common.delete'), icon: <Trash2 size={14} />, danger: true, onSelect: () => void docAction('delete', menu.doc) },
          ]}
        />
      )}
    </div>
  );
}

function PrinterSummaryCard() {
  const t = useT();
  const app = useApp();
  const [status, setStatus] = useState<Record<string, boolean>>({});
  // Calibration status needs the full printer profile (small files).
  useEffect(() => {
    let cancelled = false;
    Promise.all(app.printers.map((p) => api.printers.get(p.id).then((full) => [p.id, calibrationStatus(full).ready] as const)))
      .then((entries) => !cancelled && setStatus(Object.fromEntries(entries)))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [app.printers]);
  return (
    <section className="card" aria-labelledby="pr-h">
      <div className="card-header">
        <h2 id="pr-h">{t('home.printers')}</h2>
        <a className="btn small" href="#/printers">
          <Printer size={14} /> {t('nav.printers')}
        </a>
      </div>
      {app.printers.length === 0 ? (
        <p className="muted">{t('home.noPrintersHint')}</p>
      ) : (
        <div className="list">
          {app.printers.map((p) => (
            <a key={p.id} className="list-item" href={`#/printers/${encodeURIComponent(p.id)}`} style={{ color: 'inherit', textDecoration: 'none' }}>
              <Printer size={16} className="faint" />
              <span style={{ flex: 1 }}>{p.name}</span>
              {p.id in status && <span className={`badge ${status[p.id] ? 'ok' : 'warn'}`}>{status[p.id] ? t('home.calibrated') : t('home.notCalibrated')}</span>}
            </a>
          ))}
        </div>
      )}
    </section>
  );
}

/** Documents loaded for thumbnails, keyed by id + updatedAt so edits refresh them. */
const thumbCache = new Map<string, Promise<InkDocument | null>>();

function DocThumb({ summary, width, height, source = 'documents' }: { summary: DocumentSummary; width: number; height: number; source?: 'documents' | 'templates' }) {
  const app = useApp();
  const ref = useRef<HTMLDivElement>(null);
  const [doc, setDoc] = useState<InkDocument | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let alive = true;
    // Only fetch when the tile scrolls into view: large notebooks must not slow down the dashboard.
    const io = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      io.disconnect();
      const key = `${source}/${summary.id}@${summary.updatedAt}`;
      let p = thumbCache.get(key);
      if (!p) {
        p = api[source].get(summary.id).catch(() => null);
        thumbCache.set(key, p);
      }
      void p.then((d) => alive && setDoc(d));
    });
    io.observe(el);
    return () => {
      alive = false;
      io.disconnect();
    };
  }, [summary.id, summary.updatedAt, source]);
  const page = doc?.pages[0];
  return (
    <div ref={ref} className="paper-mini" style={{ width, height, overflow: 'hidden' }}>
      {doc && page && <PageView doc={doc} page={page} resolver={app.resolver} style={{ width: '100%', height: '100%', display: 'block' }} />}
    </div>
  );
}
