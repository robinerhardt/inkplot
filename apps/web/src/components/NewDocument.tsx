// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';
import { createDocument, PAPER_SIZES } from '@inkplot/core';
import { api } from '../api';
import { useT } from '../i18n';
import { navigate, useApp } from '../store';
import { Dialog, errorMessage, NumField, Notice, Seg } from '../ui';

export function NewDocumentDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const app = useApp();
  const [name, setName] = useState(t('home.newDocTitle'));
  const [size, setSize] = useState('A4');
  const [landscape, setLandscape] = useState(false);
  const [custom, setCustom] = useState({ w: 210, h: 297 });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const paper = PAPER_SIZES.find((p) => p.id === size);
  const w0 = paper ? paper.width : custom.w;
  const h0 = paper ? paper.height : custom.h;
  const [w, h] = landscape ? [h0, w0] : [w0, h0];

  const create = async () => {
    setBusy(true);
    try {
      const doc = createDocument(name.trim() || t('common.untitled'), w, h);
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
        <input className="input" value={name} maxLength={200} onChange={(e) => setName(e.currentTarget.value)} onKeyDown={(e) => e.key === 'Enter' && create()} />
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
          </select>
        </label>
        <div className="field">
          <span>{t('home.orientation')}</span>
          <Seg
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
