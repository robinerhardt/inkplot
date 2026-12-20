// SPDX-License-Identifier: AGPL-3.0-only
import { useState } from 'react';
import { paperPresets } from './paperPresets';
import { DEFAULT_CONTACT_PAPER_MM, PAPER_THICKNESS, contactHeight, type PrinterProfile } from '@inkplot/core';
import { CalibrationIllustration } from './CalibrationIllustration';
import { usePosition } from './PaperGuide';
import { useT } from '../i18n';
import { NumField, Dialog, Notice, Seg } from '../ui';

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
  const [thickness, setThickness] = useState(p.pen.paperThickness ?? DEFAULT_CONTACT_PAPER_MM);
  const papers = paperPresets(t);
  const [holder, setHolder] = useState(p.pen.holder ?? 'rigid');
  const [contact, setContact] = useState(p.pen.zDown === null ? '' : String(p.pen.zDown + (p.pen.compression ?? 0)));
  const [lift, setLift] = useState(String(p.pen.zUp ?? ''));
  const [compression, setCompression] = useState(String(p.pen.compression ?? 0));
  const [confirmed, confirm] = useState(false);
  const [step, setStep] = useState(0);
  const { setupControls, live, linked, canMeasure, error, busy } = usePosition(p, Number(lift) || undefined);
  const spring = holder === 'spring';
  let pen: PrinterProfile['pen'] | undefined;
  try {
    if (contact && lift && compression) pen = contactHeight(p, +contact, +lift, spring, +compression);
  } catch {
    /* Show the limits below. */
  }
  const atContact = step === 1;
  const capture = atContact ? setContact : setLift;
  const currentZ = live?.position[2];
  const canContinue = step === 0 || (atContact
    ? contact.trim() !== '' && Number.isFinite(Number(contact)) && Number(contact) >= p.limits.zMin && Number(contact) <= p.limits.zMax
    : !!pen);
  return (
    <Dialog
      title={t('pen.height')}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>{t('common.cancel')}</button>
          {step > 0 && <button className="btn" disabled={busy} onClick={() => { confirm(false); setStep(step - 1); }}>{t('common.back')}</button>}
          {step < 3 ? (
            <button className="btn primary" disabled={busy || !canContinue} onClick={() => setStep(step + 1)}>{t('common.next')}</button>
          ) : (
            <button className="btn primary" disabled={!confirmed || !pen} onClick={() => {
              if (pen) onSave({ ...pen, paperThickness: thickness, holder, compression: +compression });
            }}>{t('common.save')}</button>
          )}
        </>
      }
    >
      <div className="section">
        <progress className="progress" value={step + 1} max={4} aria-label={t('pen.height')} />
        {step === 0 && (
          <>
            <h3>{t('cal.heightPrepare')}</h3>
            <p>{t('cal.heightPaper')}</p>
            <label className="field">{t('printers.contactPaperLabel')}
              <select className="input" value={papers.find(q => q.thickness === thickness)?.id ?? ''}
                onChange={e => setThickness(papers.find(q => q.id === e.target.value)?.thickness ?? thickness)}>
                <option value="" disabled>{t('sheet.custom')}</option>
                {papers.map(q => <option key={q.id} value={q.id}>{q.name} · ≈ {q.thickness} mm</option>)}
              </select>
            </label>
            <details><summary>{t('sheet.custom')} · {thickness} mm</summary>
              <NumField label={t('printers.contactPaperLabel')} value={thickness} suffix="mm" step={0.01}
                min={PAPER_THICKNESS.min} max={PAPER_THICKNESS.max} onChange={v => v !== null && setThickness(v)} />
            </details>
            <Seg
              value={holder}
              label={t('pen.height')}
              options={[{ value: 'rigid', label: t('pen.rigid') }, { value: 'spring', label: t('pen.spring') }]}
              onChange={(v) => { setHolder(v); setCompression('0'); }}
            />
            <CalibrationIllustration step="insert-pen" />
          </>
        )}
        {(step === 1 || step === 2) && (
          <>
            <h3>{t(atContact ? 'cal.pen-contact' : 'cal.pen-clearance')}</h3>
            <p>{t(atContact ? 'cal.heightTouch' : 'cal.heightLift')}</p>
            {!linked && <Notice>{t('cal.ownControls')}</Notice>}
            {linked && (
              <>
                <strong>Z {currentZ?.toFixed(3) ?? '—'} mm</strong>
                {setupControls(atContact ? 'contact' : 'lift')}
                <button className="btn" disabled={!canMeasure || !Number.isFinite(currentZ)} onClick={() => capture(currentZ!.toFixed(3))}>
                  {t(atContact ? 'moon.contact' : 'moon.lift')}
                </button>
                {!canMeasure && <small>{t('cal.readBlocked')}</small>}
                {error && <Notice kind="err">{error}</Notice>}
              </>
            )}
            <label className="field">
              {t(atContact ? 'printers.zDown' : 'printers.zUp')} · mm
              <input className="input" type="number" step=".05" value={atContact ? contact : lift} onChange={(e) => capture(e.target.value)} />
            </label>
            {!atContact && spring && (
              <label className="field">
                {t('pen.comp')}
                <input className="input" type="number" min={0} max={0.2} step=".05" value={compression} onChange={(e) => setCompression(e.target.value)} />
              </label>
            )}
            {!atContact && !pen && !!lift && <Notice>{t('pen.limit')}</Notice>}
            <CalibrationIllustration key={step} step={atContact ? 'pen-contact' : 'pen-clearance'} />
          </>
        )}
        {step === 3 && (
          <>
            <strong>{t('printers.zDown')} {pen?.zDown} mm · {t('printers.zUp')} {pen?.zUp} mm</strong>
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
