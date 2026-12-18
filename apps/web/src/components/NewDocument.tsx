// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useState } from 'react';
import { copyDocument, createDocument, findTemplate, newId, PAGE_TEMPLATES, PAPER_SIZES, pageFromTemplate, type DocumentSummary } from '@inkplot/core';
import { api } from '../api';
import { useT, type MessageKey } from '../i18n';
import { defaultNamesFor } from '../messages';
import { isEnter } from '../keys';
import { navigate, useApp } from '../store';
import { Dialog, errorMessage, NumField, Notice, Seg } from '../ui';

/**
 * New document: a paper size, built-in stationery, or one of the user's templates (`templates`,
 * `initialTemplate` preselects one), whose pages, pens and letter settings are copied.
 */
export function NewDocumentDialog({ onClose, templates: given, initialTemplate }: { onClose: () => void; templates?: DocumentSummary[]; initialTemplate?: string }) {
  const t = useT();
  const app = useApp();
  const [templates, setTemplates] = useState<DocumentSummary[]>(given ?? []);
  useEffect(() => {
    if (given) return;
    api.templates
      .list()
      .then((l) => setTemplates([...l].sort((a, b) => a.name.localeCompare(b.name))))
      .catch(() => setTemplates([]));
  }, [given]);
  const initial = templates.find((x) => x.id === initialTemplate);
  const [name, setName] = useState(initial?.name ?? t('home.newDocTitle'));
  const [size, setSize] = useState(initial ? `user:${initial.id}` : 'A4');
  const mine = size.startsWith('user:') ? templates.find((x) => x.id === size.slice(5)) : undefined;
  const [landscape, setLandscape] = useState(false);
  const [custom, setCustom] = useState({ w: 210, h: 297 });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const template = size.startsWith('tpl:') ? findTemplate(size.slice(4)) : undefined;
  const paper = template ? { width: template.width, height: template.height } : mine ? { width: mine.firstPage?.width ?? 210, height: mine.firstPage?.height ?? 297 } : PAPER_SIZES.find((p) => p.id === size);
  const w0 = paper ? paper.width : custom.w;
  const h0 = paper ? paper.height : custom.h;
  const fixed = !!template || !!mine;
  const [w, h] = landscape && !fixed ? [h0, w0] : [w0, h0];

  const create = async () => {
    setBusy(true);
    try {
      const title = name.trim() || t('common.untitled');
      const names = defaultNamesFor(t);
      let doc = createDocument(title, w, h, names);
      if (template) doc.pages = [pageFromTemplate(template, names.layer)];
      if (mine) doc = copyDocument(await api.templates.get(mine.id), newId('doc'), title);
      await api.documents.put(doc.id, doc);
      await app.refreshDocuments();
      onClose();
      navigate({ name: 'editor', id: doc.id });
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={t('home.newDocTitle')}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button className="btn primary" onClick={create} disabled={busy} data-testid="create-document">
            {t('common.create')}
          </button>
        </>
      }
    >
      {error && <Notice kind="err">{error}</Notice>}
      <label className="field">
        <span>{t('common.name')}</span>
        <input className="input" value={name} maxLength={200} onChange={(e) => setName(e.currentTarget.value)} onKeyDown={(e) => isEnter(e) && create()} />
      </label>
      <div className="grid2">
        <label className="field">
          <span>{t('home.paper')}</span>
          <select className="input" value={size} onChange={(e) => setSize(e.currentTarget.value)}>
            {PAPER_SIZES.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label} ({p.width} × {p.height} mm)
              </option>
            ))}
            <option value="custom">{t('home.custom')}</option>
            {templates.length > 0 && (
              <optgroup label={t('tpl.mine')}>
                {templates.map((x) => (
                  <option key={x.id} value={`user:${x.id}`}>
                    {x.name}
                  </option>
                ))}
              </optgroup>
            )}
            <optgroup label={t('home.stationery')}>
              {PAGE_TEMPLATES.map((x) => (
                <option key={x.id} value={`tpl:${x.id}`}>
                  {t(`tpl.${x.id}` as MessageKey)}
                </option>
              ))}
            </optgroup>
          </select>
        </label>
        <div className="field">
          <span>{t('home.orientation')}</span>
          <Seg
            label={t('home.orientation')}
            disabled={fixed}
            value={landscape ? 'l' : 'p'}
            onChange={(v) => setLandscape(v === 'l')}
            options={[
              { value: 'p', label: t('home.portrait') },
              { value: 'l', label: t('home.landscape') },
            ]}
          />
        </div>
      </div>
      {!paper && (
        <div className="grid2">
          <NumField label="W" value={custom.w} min={10} max={2000} suffix="mm" onChange={(v) => v !== null && setCustom((c) => ({ ...c, w: v }))} title={t('home.width')} />
          <NumField label="H" value={custom.h} min={10} max={2000} suffix="mm" onChange={(v) => v !== null && setCustom((c) => ({ ...c, h: v }))} title={t('home.height')} />
        </div>
      )}
      <p className="faint">
        {Math.round(w)} × {Math.round(h)} mm
      </p>
    </Dialog>
  );
}
