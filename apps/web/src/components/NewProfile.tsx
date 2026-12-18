// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';
import { createProfile, type HandwritingProfile } from '@inkplot/core';
import { useT } from '../i18n';
import { useApp } from '../store';
import { Dialog, Notice, errorMessage } from '../ui';

export function NewProfileDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (p: HandwritingProfile) => void }) {
  const t = useT();
  const app = useApp();
  const [name, setName] = useState('');
  const [consent, setConsent] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const create = async () => {
    if (!consent) {
      setError(t('hw.consentRequired'));
      return;
    }
    const p = createProfile(name.trim() || t('common.untitled'), { confirmed: true, date: new Date().toISOString(), ...(note.trim() ? { note: note.trim() } : {}) });
    try {
      p.styles[0]!.name = t('hw.everyday');
      await app.saveProfile(p);
      onClose();
      onCreated(p);
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <Dialog
      title={t('hw.newProfile')}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button className="btn primary" disabled={!consent} onClick={create} data-testid="create-profile">
            {t('common.create')}
          </button>
        </>
      }
    >
      {error && <Notice kind="err">{error}</Notice>}
      <label className="field">
        <span>{t('common.name')}</span>
        <input className="input" value={name} maxLength={200} onChange={(e) => setName(e.currentTarget.value)} />
      </label>
      <label className="check" style={{ alignItems: 'flex-start' }}>
        <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.currentTarget.checked)} style={{ marginTop: 3 }} />
        <span>{t('hw.consent')}</span>
      </label>
      <label className="field">
        <span>{t('printers.notes')}</span>
        <input className="input" value={note} maxLength={500} onChange={(e) => setNote(e.currentTarget.value)} />
      </label>
    </Dialog>
  );
}
