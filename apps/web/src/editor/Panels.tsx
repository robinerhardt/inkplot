// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';
import { ArrowDown, ArrowUp, Copy, Eye, EyeOff, Lock, LockOpen, Plus, Trash2 } from 'lucide-react';
import { createLayer, type DocObject, type ResourceResolver } from '@inkplot/core';
import { useT, type MessageKey } from '../i18n';
import { PageView } from '../components/render';
import { useConfirm } from '../ui';
import { isEnter, isEscape } from '../keys';
import type { EditorApi } from './history';
import { addPage, deleteLayer, deletePage, duplicatePage, mapObjects, moveLayer, movePage, updateLayer, updatePage } from './model';

export function PagesPanel({ ed, resolver }: { ed: EditorApi; resolver: ResourceResolver }) {
  const t = useT();
  const confirm = useConfirm();
  const { doc, pageIndex } = ed.state;
  return (
    <div className="panel-section">
      <div className="panel-title">
        <span>{t('editor.pages')}</span>
        <span className="btn-row" style={{ gap: 0 }}>
          <button className="icon-btn small" title={t('editor.addPage')} aria-label={t('editor.addPage')} disabled={doc.pages.length >= 500} onClick={() => ed.change((d, s) => addPage(d, s.pageIndex, t('editor.layerName', { n: 1 })), { pageIndex: pageIndex + 1 })}>
            <Plus size={15} />
          </button>
          <button className="icon-btn small" title={t('editor.duplicatePage')} aria-label={t('editor.duplicatePage')} disabled={doc.pages.length >= 500} onClick={() => ed.change((d, s) => duplicatePage(d, s.pageIndex), { pageIndex: pageIndex + 1 })}>
            <Copy size={14} />
          </button>
          <button className="icon-btn small" title={t('editor.moveUp')} aria-label={t('editor.moveUp')} disabled={pageIndex === 0} onClick={() => ed.change((d, s) => movePage(d, s.pageIndex, s.pageIndex - 1), { pageIndex: pageIndex - 1 })}>
            <ArrowUp size={14} />
          </button>
          <button
            className="icon-btn small"
            title={t('editor.moveDown')}
            aria-label={t('editor.moveDown')}
            disabled={pageIndex >= doc.pages.length - 1}
            onClick={() => ed.change((d, s) => movePage(d, s.pageIndex, s.pageIndex + 1), { pageIndex: pageIndex + 1 })}
          >
            <ArrowDown size={14} />
          </button>
          <button
            className="icon-btn small"
            title={t('editor.deletePage')}
            aria-label={t('editor.deletePage')}
            disabled={doc.pages.length <= 1}
            onClick={async () => {
              if (await confirm(`${t('editor.deletePage')}: ${t('editor.page', { n: pageIndex + 1 })}?`, { danger: true })) ed.change((d, s) => deletePage(d, s.pageIndex), { pageIndex: Math.max(0, pageIndex - 1) });
            }}
          >
            <Trash2 size={14} />
          </button>
        </span>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 260, overflow: 'auto' }} role="listbox" aria-label={t('editor.pages')}>
        {doc.pages.map((p, i) => {
          const w = 40;
          const h = (w * p.height) / p.width;
          return (
            <div key={p.id} className="page-thumb" role="option" aria-selected={i === pageIndex} aria-current={i === pageIndex} tabIndex={0} onClick={() => ed.setPage(i)} onKeyDown={(e) => e.key === 'Enter' && ed.setPage(i)}>
              <div className="mini" style={{ width: w, height: Math.min(h, 60) }}>
                <PageView doc={doc} page={p} resolver={resolver} style={{ width: '100%', height: '100%', display: 'block' }} />
              </div>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 13 }}>{p.name ?? t('editor.page', { n: i + 1 })}</div>
                <div className="faint" style={{ fontSize: 11.5 }}>
                  {Math.round(p.width)} × {Math.round(p.height)} mm
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function objLabel(o: DocObject, t: ReturnType<typeof useT>): string {
  if (o.type === 'ink' && o.signature) return t('sig.label', { name: o.signature.name });
  if (o.name) return o.name;
  if (o.type === 'text') return `“${o.text.slice(0, 24)}${o.text.length > 24 ? '…' : ''}”`;
  return t(`editor.object.${o.type}` as MessageKey);
}

export function LayersPanel({ ed }: { ed: EditorApi }) {
  const t = useT();
  const confirm = useConfirm();
  const { doc, pageIndex, layerId, selection } = ed.state;
  const page = doc.pages[pageIndex]!;
  const [renaming, setRenaming] = useState<string | null>(null);
  const setLayer = (id: string, fn: Parameters<typeof updateLayer>[2], key?: string) => ed.change((d, s) => updatePage(d, s.pageIndex, (p) => updateLayer(p, id, fn)), key ? { key } : {});
  const layersTopFirst = [...page.layers].reverse();
  const active = page.layers.find((l) => l.id === layerId);
  return (
    <div className="panel-section" style={{ flex: 1 }}>
      <div className="panel-title">
        <span>{t('editor.layers')}</span>
        <span className="btn-row" style={{ gap: 0 }}>
          <button
            className="icon-btn small"
            title={t('editor.addLayer')}
            aria-label={t('editor.addLayer')}
            disabled={page.layers.length >= 100}
            onClick={() => {
              const l = createLayer(t('editor.layerName', { n: page.layers.length + 1 }));
              ed.change((d, s) => updatePage(d, s.pageIndex, (p) => ({ ...p, layers: [...p.layers, l] })), { layerId: l.id });
            }}
          >
            <Plus size={15} />
          </button>
          <button className="icon-btn small" title={t('editor.moveUp')} aria-label={t('editor.moveUp')} onClick={() => ed.change((d, s) => updatePage(d, s.pageIndex, (p) => moveLayer(p, s.layerId, 1)))}>
            <ArrowUp size={14} />
          </button>
          <button className="icon-btn small" title={t('editor.moveDown')} aria-label={t('editor.moveDown')} onClick={() => ed.change((d, s) => updatePage(d, s.pageIndex, (p) => moveLayer(p, s.layerId, -1)))}>
            <ArrowDown size={14} />
          </button>
          <button
            className="icon-btn small"
            title={t('editor.deleteLayer')}
            aria-label={t('editor.deleteLayer')}
            disabled={page.layers.length <= 1}
            onClick={async () => {
              if (!active) return;
              if (active.objects.length && !(await confirm(t('common.confirmDelete', { name: active.name }), { danger: true }))) return;
              ed.change((d, s) => updatePage(d, s.pageIndex, (p) => deleteLayer(p, s.layerId)));
            }}
          >
            <Trash2 size={14} />
          </button>
        </span>
      </div>
      <div role="group" aria-label={t('editor.layers')}>
        {layersTopFirst.map((l) => (
          <div key={l.id} role="group" aria-label={l.name}>
            <div className="layer-row" data-selected={l.id === layerId} onClick={() => ed.setLayer(l.id)} onDoubleClick={() => setRenaming(l.id)}>
              {renaming === l.id ? (
                <input
                  className="input small rename"
                  aria-label={t('common.rename')}
                  autoFocus
                  defaultValue={l.name}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (isEnter(e)) e.currentTarget.blur();
                    if (isEscape(e)) setRenaming(null);
                  }}
                  onBlur={(e) => {
                    const v = e.currentTarget.value.trim().slice(0, 200);
                    if (v && v !== l.name) setLayer(l.id, (x) => ({ ...x, name: v }));
                    setRenaming(null);
                  }}
                />
              ) : (
                <button className="name" aria-pressed={l.id === layerId} onKeyDown={(e) => {
                  if (e.key === 'F2') {
                    e.preventDefault();
                    setRenaming(l.id);
                  }
                }}>{l.name}</button>
              )}
              <span className="faint" style={{ fontSize: 11 }}>
                {l.objects.length}
              </span>
              <button
                className="icon-btn small"
                title={t('editor.toggleVisible')}
                aria-label={`${t('editor.toggleVisible')}: ${l.name}`}
                aria-pressed={!l.visible}
                onClick={(e) => {
                  e.stopPropagation();
                  setLayer(l.id, (x) => ({ ...x, visible: !x.visible }));
                }}
              >
                {l.visible ? <Eye size={14} /> : <EyeOff size={14} />}
              </button>
              <button
                className="icon-btn small"
                title={t('editor.toggleLock')}
                aria-label={`${t('editor.toggleLock')}: ${l.name}`}
                aria-pressed={l.locked}
                onClick={(e) => {
                  e.stopPropagation();
                  setLayer(l.id, (x) => ({ ...x, locked: !x.locked }));
                }}
              >
                {l.locked ? <Lock size={14} /> : <LockOpen size={14} />}
              </button>
            </div>
            {l.id === layerId &&
              [...l.objects].reverse().slice(0, 300).map((o) => (
                <div
                  key={o.id}
                  className="layer-row obj-row"
                  data-selected={selection.includes(o.id)}
                  onClick={(e) => {
                    if (e.shiftKey || e.metaKey || e.ctrlKey) ed.select(selection.includes(o.id) ? selection.filter((x) => x !== o.id) : [...selection, o.id]);
                    else ed.select([o.id]);
                  }}
                >
                  <button className="name" aria-pressed={selection.includes(o.id)} style={{ textDecoration: o.hidden ? 'line-through' : undefined }}>
                    {objLabel(o, t)}
                  </button>
                  <button
                    className="icon-btn small"
                    aria-label={`${t('editor.toggleVisible')}: ${objLabel(o, t)}`}
                    title={t('editor.toggleVisible')}
                    onClick={(e) => {
                      e.stopPropagation();
                      ed.change((d, s) => updatePage(d, s.pageIndex, (p) => mapObjects(p, new Set([o.id]), (x) => ({ ...x, hidden: !x.hidden }))));
                    }}
                  >
                    {o.hidden ? <EyeOff size={13} /> : <Eye size={13} />}
                  </button>
                  <button
                    className="icon-btn small"
                    aria-label={`${t('editor.toggleLock')}: ${objLabel(o, t)}`}
                    title={t('editor.toggleLock')}
                    onClick={(e) => {
                      e.stopPropagation();
                      ed.change((d, s) => updatePage(d, s.pageIndex, (p) => mapObjects(p, new Set([o.id]), (x) => ({ ...x, locked: !x.locked }))));
                    }}
                  >
                    {o.locked ? <Lock size={13} /> : <LockOpen size={13} />}
                  </button>
                </div>
              ))}
          </div>
        ))}
      </div>
    </div>
  );
}
