// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';
import { contactHeight, type PrinterProfile } from '@inkplot/core';
import { usePosition } from './PaperGuide';
import { useT } from '../i18n';
import { Dialog, Notice, Seg } from '../ui';

export function HeightGuide({
  printer: p,
  onSave,
  onClose,
}: {
  printer: PrinterProfile;
  onSave: (pen: PrinterProfile['pen']) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [holder, setHolder] = useState(p.pen.holder ?? 'rigid');
  const [contact, setContact] = useState(p.pen.zDown === null ? '' : String(p.pen.zDown + (p.pen.compression ?? 0)));
  const [lift, setLift] = useState(String(p.pen.zUp ?? ''));
  const [compression, setCompression] = useState(String(p.pen.compression ?? 0));
  const [confirmed, confirm] = useState(false);
  const [step, setStep] = useState(0);
  const { controls, live, linked, error, busy } = usePosition(p, Number(lift) || undefined);
  const spring = holder === 'spring';
  let pen: PrinterProfile['pen'] | undefined;
  try {
    if (contact && lift && compression) pen = contactHeight(p, +contact, +lift, spring, +compression);
  } catch {
    /* Show the limits below. */
  }
  return (
    <Dialog
      title={t('pen.height')}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          {step > 0 && (
            <button
              className="btn"
              onClick={() => {
                confirm(false);
                setStep(step - 1);
              }}
            >
              {t('common.back')}
            </button>
          )}
          {step < 2 ? (
            <button className="btn primary" disabled={busy || (step === 1 && !pen)} onClick={() => setStep(step + 1)}>
              {t('common.next')}
            </button>
          ) : (
            <button
              className="btn primary"
              disabled={!confirmed || !pen}
              onClick={() => {
                if (pen) onSave({ ...pen, holder, compression: +compression });
              }}
            >
              {t('common.save')}
            </button>
          )}
        </>
      }
    >
      <div className="section">
        <progress className="progress" value={step + 1} max={3} aria-label={t('pen.height')} />
        <Notice kind="warn">{t('pen.safety')}</Notice>
        {!step && (
          <>
            <Seg
              value={holder}
              label={t('pen.height')}
              options={[
                { value: 'rigid', label: t('pen.rigid') },
                { value: 'spring', label: t('pen.spring') },
              ]}
              onChange={(v) => {
                setHolder(v);
                setCompression('0');
              }}
            />
            <p>{t('cal.manualFirst')}</p>
          </>
        )}
        {step === 1 && (
          <>
            {linked && (
              <>
                <strong>{['X', 'Y', 'Z'].map((a, i) => a + ' ' + (live?.position[i]?.toFixed(3) ?? '—')).join(' · ')} mm</strong>
                {controls(['X', 'Y', 'Z'])}
                {error && <Notice kind="err">{error}</Notice>}
                <small>{t('pen.floor')}</small>
                <div className="btn-row">
                  {([['moon.contact', setContact], ['moon.lift', setLift]] as const).map(([label, setValue]) => (
                    <button key={label} className="btn small"
                      disabled={!live?.idle || !!live.reason || !Number.isFinite(live.position[2]) || busy || !!error}
                      onClick={() => setValue(live!.position[2]!.toFixed(3))}>
                      {t(label)}
                    </button>
                  ))}
                </div>
              </>
            )}
            <label className="field">
              {t('printers.zDown')} · mm
              <input className="input" type="number" step=".05" value={contact} onChange={(e) => setContact(e.target.value)} />
            </label>
            <label className="field">
              {t('printers.zUp')} · mm
              <input className="input" type="number" step=".05" value={lift} onChange={(e) => setLift(e.target.value)} />
            </label>
            {spring && (
              <label className="field">
                {t('pen.comp')}
                <input className="input" type="number" min={0} max={0.2} step=".05" value={compression} onChange={(e) => setCompression(e.target.value)} />
              </label>
            )}
            {!pen && <Notice>{t('pen.limit')}</Notice>}
          </>
        )}
        {step === 2 && (
          <>
            <strong>
              {t('printers.zDown')} {pen?.zDown} mm · {t('printers.zUp')} {pen?.zUp} mm
            </strong>
            <label className="check">
              <input type="checkbox" checked={confirmed} onChange={(e) => confirm(e.target.checked)} />
              {t('pen.touch')}
            </label>
          </>
        )}
      </div>
    </Dialog>
  );
}
