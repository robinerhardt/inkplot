// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Download, FileText, Plus, Printer, Save, Trash2 } from 'lucide-react';
import {
  calibrationStatus,
  penTravel,
  resizeBed,
  createDocument,
  DEFAULT_FONT_ID,
  DEFAULT_MOTION,
  genericProfile,
  identityTransform,
  inspectGcode,
  newId,
  sheetChangeGcode,
  sidewinderX1Template,
  validatePrinterProfile,
  ValidationError,
  type CalibrationStepId,
  type DocObject,
  type Firmware,
  type PrinterProfile,
} from '@inkplot/core';
import { api, downloadBlob, safeFilename, type MoonView } from '../api';
import { useT, type MessageKey } from '../i18n';
import { navigate, useApp } from '../store';
import { calibrationTodo, defaultNamesFor, gcodeFindingName } from '../messages';
import { Empty, errorMessage, Notice, NumField, Seg, useConfirm, useToast } from '../ui';
import { firstHandwritingFont } from '../components/ImportDialog';
import { Bed, PaperGuide, TargetBed, usePosition } from '../components/PaperGuide';
import { HeightGuide } from '../components/HeightGuide';
import { CalibrationIllustration } from '../components/CalibrationIllustration';
import { LinkSettings, linkErrorMessage } from '../components/PrinterLink';

export function PrintersPage({ id }: { id?: string }) {
  const t = useT();
  const app = useApp();
  const toast = useToast();
  const selectedId = id ?? app.printers[0]?.id;

  const create = async (p: PrinterProfile) => {
    try {
      await api.printers.put(p.id, p);
      await app.refreshPrinters();
      if (!app.settings.defaultPrinterId) await app.updateSettings({ defaultPrinterId: p.id });
      navigate({ name: 'printers', id: p.id });
    } catch (e) {
      toast(errorMessage(e), 'err');
    }
  };

  return (
    <div className="page-scroll">
      <div className="page-inner">
        <header className="page-header">
          <div>
            <h1>{t('printers.title')}</h1>
            <p className="muted">{t('printers.subtitle')}</p>
          </div>
        </header>
        <div className="split">
          <div className="card section" style={{ padding: 10 }}>
            <div className="list">
              {app.printers.map((p) => (
                <a key={p.id} className="list-item" href={`#/printers/${encodeURIComponent(p.id)}`} aria-current={p.id === selectedId} style={{ color: 'inherit', textDecoration: 'none' }}>
                  <Printer size={16} className="faint" />
                  <span style={{ flex: 1 }}>{p.name}</span>
                  <span className="faint" style={{ fontSize: 11 }}>
                    {p.firmware}
                  </span>
                </a>
              ))}
            </div>
            <div className="divider" />
            <div className="field-label" style={{ padding: '0 4px' }}>
              {t('printers.new')}
            </div>
            <button className="btn small" onClick={() => create(sidewinderX1Template())} data-testid="new-sidewinder">
              <Plus size={14} /> {t('printers.fromSidewinder')}
            </button>
            {(['marlin', 'klipper', 'grbl'] as Firmware[]).map((fw) => (
              <button key={fw} className="btn small ghost" style={{ justifyContent: 'flex-start' }} onClick={() => create(genericProfile(fw))}>
                <Plus size={14} /> {t('printers.generic', { fw: fw[0]!.toUpperCase() + fw.slice(1) })}
              </button>
            ))}
          </div>
          {selectedId ? (
            <PrinterEditor key={selectedId} id={selectedId} />
          ) : (
            <div className="card">
              <Empty icon={<Printer size={36} />} title={t('printers.noPrinters')} hint={t('printers.noPrintersHint')}>
                <button className="btn primary" onClick={() => create(sidewinderX1Template())}>
                  <Plus size={16} /> {t('printers.fromSidewinder')}
                </button>
              </Empty>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

const setupStages = [
  { title: 'cal.stage.prepare', steps: ['home-without-pen', 'install-holder', 'insert-pen'] },
  { title: 'cal.stage.height', steps: ['pen-contact'] },
  { title: 'cal.stage.paper', steps: ['xy-offset', 'paper-origin', 'plot-area'] },
  { title: 'cal.stage.test', steps: ['test-lines'] },
] as const satisfies readonly { title: MessageKey; steps: readonly CalibrationStepId[] }[];

function checksFor(step: CalibrationStepId): readonly CalibrationStepId[] {
  switch (step) {
    case 'pen-contact': return ['pen-contact', 'pen-clearance'];
    case 'test-lines': return ['test-lines', 'test-squares', 'test-handwriting'];
    default: return [step];
  }
}

function PrinterEditor({ id }: { id: string }) {
  const t = useT();
  const app = useApp();
  const toast = useToast();
  const confirm = useConfirm();
  const [p, setP] = useState<PrinterProfile | null>(null);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issues, setIssues] = useState<string[]>([]);
  const latest = useRef<PrinterProfile | null>(null);
  useEffect(() => {
    latest.current = p;
  }, [p]);

  useEffect(() => {
    api.printers
      .get(id)
      .then(setP)
      .catch((e) => setError(errorMessage(e)));
  }, [id]);

  const [paperOpen,setPaperOpen]=useState(false);
  const [heightOpen,setHeightOpen]=useState(false);
  const [moonView, setMoonView] = useState<MoonView | null>();
  const [homing, setHoming] = useState(false);
  const [homeError, setHomeError] = useState('');
  const [creatingTest, setCreatingTest] = useState(false);
  const [chosenStage, chooseStage] = useState<number>();
  const [chosenStep, chooseStep] = useState<CalibrationStepId>();
  const [savingStep, setSavingStep] = useState(false);
  const [penMark, setPenMark] = useState<{ x: number; y: number }>();
  const live = moonView?.live;
  const positioning = usePosition(p, undefined, { linked: moonView !== undefined, live });
  const status = useMemo(() => (p ? calibrationStatus(p) : null), [p]);
  if (error) return <Notice kind="err">{error}</Notice>;
  if (!p || !status) return <div className="card">{t('common.loading')}</div>;
  const motion = p.motion ?? DEFAULT_MOTION;

  const upd = (fn: (x: PrinterProfile) => PrinterProfile) => {
    setP((x) => (x ? fn(x) : x));
    setDirty(true);
  };
  const save = async (next = p) => {
    setIssues([]);
    try {
      const valid = validatePrinterProfile({ ...next, updatedAt: new Date().toISOString() });
      await api.printers.put(valid.id, valid);
      // Only adopt the saved copy if nothing changed meanwhile; overlapping saves must not undo newer edits.
      if (latest.current === next) {
        latest.current = valid;
        setP(valid);
        setDirty(false);
      }
      await app.refreshPrinters();
      toast(t('editor.saved'));
      return true;
    } catch (e) {
      if (e instanceof ValidationError) setIssues(e.issues);
      else toast(errorMessage(e), 'err');
      return false;
    }
  };
  const bedFields = (
            <div className="grid2">
              <NumField label="X" value={p.bed.width} min={10} suffix="mm" onChange={(v) => v !== null && upd((x) => resizeBed(x, 'width', v))} />
              <NumField label="Y" value={p.bed.height} min={10} suffix="mm" onChange={(v) => v !== null && upd((x) => resizeBed(x, 'height', v))} />
            </div>
  );
  const completeStep = async (step: CalibrationStepId, done: boolean, profile = p) => {
    if (homing || savingStep) return;
    const checks = { ...p.calibration };
    if (step === 'xy-offset' && (profile.pen.offsetX !== p.pen.offsetX || profile.pen.offsetY !== p.pen.offsetY)) {
      checks['paper-origin'] = { done: false };
      checks['plot-area'] = { done: false };
    }
    for (const id of checksFor(step)) checks[id] = done ? { done, at: new Date().toISOString() } : { done };
    const next = { ...profile, calibration: checks };
    const wasDirty = dirty;
    latest.current = next;
    setDirty(true);
    setP(next);
    setSavingStep(true);
    try {
      if (await save(next)) {
        // Rechecking home can leave both later checks ticked from a previous session.
        const revisitPen = step === 'home-without-pen' && done && checks['install-holder']?.done && checks['insert-pen']?.done;
        chooseStage(revisitPen ? 0 : undefined);
        chooseStep(revisitPen ? 'insert-pen' : undefined);
      } else if (latest.current === next) {
        latest.current = p;
        setP(p);
        setDirty(wasDirty);
      }
    } finally {
      setSavingStep(false);
    }
  };

  const home = async () => {
    if (homing || dirty || !live?.canHome) return;
    const label = t('moon.home', { axis: 'XYZ' });
    setHoming(true);
    setHomeError('');
    try {
      if (!(await confirm(t('moon.remove'), { title: label, confirmLabel: label, danger: true }))) return;
      await api.links.motion(p.id, 'home', 'XYZ', 0, 0);
      toast(t('cal.homeDone'));
    } catch (error) {
      setHomeError(linkErrorMessage(t, error));
    } finally {
      setHoming(false);
    }
  };

  const createTestDoc = async () => {
    if (dirty || creatingTest) return;
    setCreatingTest(true);
    const doc = createDocument(t('printers.testTitle', { name: p.name }), 210, 297, defaultNamesFor(t));
    const page = doc.pages[0]!;
    const L = page.layers[0]!;
    const x0 = page.margins.left;
    const y0 = page.margins.top;
    const objs: DocObject[] = [
      { id: newId('line'), type: 'line', name: `100 mm · ${t('editor.horizontal')}`, transform: identityTransform(x0, y0 + 5), x2: 100, y2: 0 },
      { id: newId('line'), type: 'line', name: `100 mm · ${t('editor.vertical')}`, transform: identityTransform(x0, y0 + 10), x2: 0, y2: 100 },
      { id: newId('rect'), type: 'rect', name: t('printers.testSquare'), transform: identityTransform(x0 + 20, y0 + 20), width: 50, height: 50 },
      { id: newId('ell'), type: 'ellipse', name: t('printers.testCircle'), transform: identityTransform(x0 + 115, y0 + 45), rx: 20, ry: 20 },
      {
        id: newId('txt'),
        type: 'text',
        name: t('cal.test-handwriting'),
        text: t('printers.testText'),
        font: firstHandwritingFont(app.profiles) ?? { kind: 'single-line', fontId: DEFAULT_FONT_ID },
        xHeight: 3,
        width: 150,
        align: 'left',
        lineHeight: 1,
        variation: { preset: 'natural', intensity: 1, seed: 42 },
        transform: identityTransform(x0, y0 + 125),
      },
    ];
    for(let i=0;i<4;i++)objs.push({id:newId('line'),type:'line',transform:identityTransform(x0+10+i*22,y0+95),x2:12,y2:0});
    for (let i = 0; i <= 10; i++) objs.push({ id: newId('tick'), type: 'line', transform: identityTransform(x0 + i * 10, y0 + 5), x2: 0, y2: i % 5 === 0 ? -4 : -2 });
    L.objects.push(...objs);
    try {
      await api.documents.put(doc.id, doc);
      await app.refreshDocuments();
      toast(t('printers.testDocCreated'));
      navigate({ name: 'plot', id: doc.id, printerId: p.id });
    } catch (e) {
      toast(errorMessage(e), 'err');
    } finally {
      setCreatingTest(false);
    }
  };

  const limitFields = (
          <div className="grid3">
            {(['xMin', 'xMax', 'yMin', 'yMax', 'zMin', 'zMax'] as const).map((k) => (
              <NumField key={k} label={`${k[0]!.toUpperCase()} ${t(k.endsWith('Min') ? 'printers.min' : 'printers.max')}`} value={p.limits[k]} step={1} suffix="mm" onChange={(v) => v !== null && upd((x) => ({ ...x, limits: { ...x.limits, [k]: v },
                calibration: { ...x.calibration, 'plot-area': { done: false }, 'test-lines': { done: false }, 'test-squares': { done: false }, 'test-handwriting': { done: false } } }))} />
            ))}
          </div>
  );
  const stepFields: Partial<Record<CalibrationStepId, React.ReactNode>> = {
    'xy-offset': (
      <div className="grid2">
        <NumField label="X" value={p.pen.offsetX} allowEmpty step={0.1} suffix="mm" onChange={(v) => upd((x) => ({ ...x, pen: { ...x.pen, offsetX: v } }))} />
        <NumField label="Y" value={p.pen.offsetY} allowEmpty step={0.1} suffix="mm" onChange={(v) => upd((x) => ({ ...x, pen: { ...x.pen, offsetY: v } }))} />
      </div>
    ),
    'paper-origin': (
      <div className="grid2">
        <NumField label="X" value={p.paper.originX} allowEmpty step={0.5} suffix="mm" onChange={(v) => upd((x) => ({ ...x, paper: { ...x.paper, originX: v } }))} />
        <NumField label="Y" value={p.paper.originY} allowEmpty step={0.5} suffix="mm" onChange={(v) => upd((x) => ({ ...x, paper: { ...x.paper, originY: v } }))} />
      </div>
    ),
    'home-without-pen': p.firmware === 'klipper' && moonView !== undefined ? (
      <div className="section">
        {live?.homed === 'xyz' && <Notice kind="ok">{t('cal.alreadyHomed')}</Notice>}
        <button className="btn machine" data-testid="calibration-home" disabled={homing || !!homeError || dirty || !live?.canHome} onClick={home}>
          <Printer size={15} />{t('moon.home', { axis: 'XYZ' })}
        </button>
        <small>{live ? t('moon.homed') + ' ' + (live.homed.toUpperCase() || '—') : t('moon.stale')}</small>
        {dirty && <small>{t('link.saveFirst')}</small>}
        {live && !live.canHome && <Notice>{t('cal.homeUnavailable')}</Notice>}
        {homeError && <Notice kind="err">{homeError}</Notice>}
      </div>
    ) : null,
  };

  // An older checklist can contain a confirmation even when a value has since been cleared.
  const measured = (step: CalibrationStepId) => {
    if (step === 'pen-contact') return p.pen.zDown !== null && p.pen.zUp !== null && p.pen.zUp > p.pen.zDown;
    if (step === 'xy-offset') return p.pen.offsetX !== null && p.pen.offsetY !== null;
    if (step === 'paper-origin') return p.paper.originX !== null && p.paper.originY !== null &&
      (p.pen.offsetX === null || p.pen.offsetY === null || penTravel(p).contains(p.paper.originX - p.pen.offsetX, p.paper.originY - p.pen.offsetY));
    if (step === 'plot-area') return !!penTravel(p, live ?? undefined).tip;
    return true;
  };
  const complete = (step: CalibrationStepId) => checksFor(step).every(id => p.calibration[id]?.done) && measured(step);
  const doneStages = setupStages.map(stage => stage.steps.every(complete));
  const pendingStage = doneStages.indexOf(false);
  const stageIndex = chosenStage ?? (pendingStage === -1 ? 3 : pendingStage);
  const stage = setupStages[stageIndex]!;
  const steps: readonly CalibrationStepId[] = stage.steps;
  const step = chosenStep ?? steps.find(s => !complete(s)) ?? steps[0]!;
  const bedStep = step === 'paper-origin' || step === 'plot-area';
  const wizardDone = pendingStage === -1 && chosenStage === undefined;
  const homePending = step === 'home-without-pen' && !!live && !['x','y','z'].every(axis => live.homed.includes(axis));
  const canAdvance = !savingStep && !homing && !positioning.busy && !homePending && measured(step) && (step !== 'test-lines' || status.ready);
  const tip = live?.position.length === 3 && p.pen.offsetX !== null && p.pen.offsetY !== null
    ? [live.position[0]! + p.pen.offsetX, live.position[1]! + p.pen.offsetY]
    : undefined;
  const cornerReady = positioning.canCaptureCorner;
  const usePaperCorner = async () => {
    if (!tip || !cornerReady || dirty) return;
    await completeStep('paper-origin', true, {
      ...p, paper: { ...p.paper, originX: Number(tip[0]!.toFixed(3)), originY: Number(tip[1]!.toFixed(3)) },
    });
  };
  const head = positioning.canMeasure && live && live.position.length === 3 && live.position.every(Number.isFinite)
    ? { x: live.position[0]!, y: live.position[1]! }
    : undefined;
  const captureOffset = async () => {
    if (!head || dirty || savingStep) return;
    if (!penMark) {
      setPenMark(head);
      return;
    }
    const offsetX = Number((head.x - penMark.x).toFixed(3));
    const offsetY = Number((head.y - penMark.y).toFixed(3));
    await completeStep('xy-offset', true, { ...p, pen: { ...p.pen, offsetX, offsetY } });
    setPenMark(undefined);
  };
  const gcodeBlock = (key: 'start' | 'end' | 'penChange' | 'sheetChange', label: string) => {
    const value = key === 'sheetChange' ? sheetChangeGcode(p) : p.gcode[key];
    const insp = inspectGcode(value);
    const bad = insp.findings.filter((f) => f.severity !== 'info' && !(f.code === 'homing' && p.allowHoming));
    return (
      <label className="field">
        <span>{label}</span>
        <textarea className="input mono" rows={key === 'penChange' || key === 'sheetChange' ? 3 : 4} spellCheck={false} value={value} onChange={(e) => {
          const v = e.currentTarget.value;
          upd((x) => ({ ...x, gcode: { ...x.gcode, [key]: v } }));
        }} />
        {bad.map((f, i) => (
          <Notice key={i} kind={f.severity === 'danger' ? 'err' : 'warn'}>
            {t('link.issueLine', { line: f.line, text: gcodeFindingName(t, f.code) })} <span className="mono">{f.text}</span>
          </Notice>
        ))}
      </label>
    );
  };

  return (
    <div className="section">
      <div className="card section">
        <div className="card-header" style={{ marginBottom: 0 }}>
          <input className="input" style={{ maxWidth: 360, fontWeight: 600 }} value={p.name} aria-label={t('common.name')} onChange={(e) => {
            const v = e.currentTarget.value;
            upd((x) => ({ ...x, name: v }));
          }} />
          <div className="btn-row">
            <span className={`badge ${status.ready ? 'ok' : status.dryRunReady ? 'info' : 'warn'}`}>
              {status.ready ? t('printers.calibrated') : status.dryRunReady ? t('printers.dryRunOnly') : t('printers.incomplete')}
            </span>
            <button className="btn primary small" disabled={!dirty} onClick={() => save()}>
              <Save size={14} /> {t('common.save')}
            </button>
            <button className="icon-btn" title={t('common.export')} aria-label={t('common.export')} onClick={() => downloadBlob(JSON.stringify(p, null, 1), `${safeFilename(p.name)}.inkprinter.json`, 'application/json')}>
              <Download size={16} />
            </button>
            <button
              className="icon-btn"
              title={t('common.delete')}
              aria-label={t('common.delete')}
              onClick={async () => {
                if (!(await confirm(t('common.confirmDelete', { name: p.name }), { danger: true }))) return;
                await api.printers.remove(p.id);
                if (app.settings.defaultPrinterId === p.id) await app.updateSettings({ defaultPrinterId: null });
                await app.refreshPrinters();
                navigate({ name: 'printers' });
              }}
            >
              <Trash2 size={16} />
            </button>
          </div>
        </div>
        <label className="field">
          <span>{t('printers.firmware')}</span>
          <Seg
            label={t('printers.firmware')}
            value={p.firmware}
            onChange={(v) =>
              upd((x) =>
                x.firmware === v
                  ? x
                  : { ...x, firmware: v, allowHoming: false, calibration: { ...x.calibration, 'home-without-pen': { done: false }, 'plot-area': { done: false } } },
              )
            }
            options={(['marlin', 'klipper', 'grbl'] as Firmware[]).map((f) => ({ value: f, label: f }))}
          />
        </label>
        <Notice kind="info">{t('printers.safetyNote')}</Notice>
        {issues.length > 0 && (
          <Notice kind="err">
            {issues.slice(0, 8).map((i) => (
              <div key={i}>{i}</div>
            ))}
          </Notice>
        )}
      </div>

      <section className="card section setup-wizard" aria-labelledby="setup-heading">
        <div className="setup-heading">
          <h2 id="setup-heading">{t('printers.calibration')}</h2>
          <button type="button" className="btn small" onClick={() => document.getElementById('printer-link-settings')?.scrollIntoView({ block: 'start' })}>
            {t('link.title')}
          </button>
        </div>
        <ol className="setup-stages" aria-label={t('printers.calibration')}>
          {setupStages.map((stage, index) => (
            <li key={stage.title}>
              <button type="button" className="btn" aria-current={!wizardDone && index === stageIndex ? 'step' : undefined}
                onClick={() => { chooseStage(index); chooseStep(undefined); setPenMark(undefined); }}>
                <span className="setup-stage-number">{doneStages[index] ? <Check size={14} /> : index + 1}</span>
                {t(stage.title)}
              </button>
            </li>
          ))}
        </ol>
        {wizardDone ? (
          <Notice kind="ok">{t('cal.allDone')}</Notice>
        ) : (
          <div className={bedStep && live ? 'setup-task setup-map' : 'setup-task'} key={step} data-testid="setup-task">
            <div className="section">
              <h3>{t(`cal.${step}` as MessageKey)}</h3>
              {!(live && step === 'xy-offset') && <p>{t(step === 'install-holder' ? 'cal.mountGuide' : step === 'insert-pen' ? 'cal.insertGuide' : step === 'pen-contact' ? 'cal.bothHeights' : step === 'test-lines' ? 'cal.testTogether' : `cal.${step}.d` as MessageKey)}</p>}
              {bedStep && <details className="setup-fields">
                <summary>{t('printers.limits')} · X {p.limits.xMin}–{p.limits.xMax} · Y {p.limits.yMin}–{p.limits.yMax} mm</summary>
                <small>{t('cal.boundsHint')}</small>
                {limitFields}
                <button className="btn" disabled={!dirty || positioning.busy || savingStep} onClick={() => void save()}>{t('common.save')}</button>
              </details>}
              {stepFields[step] && (live && (step === 'xy-offset' || step === 'paper-origin') ? (
                <details className="setup-fields"><summary>{t('cal.typeCoordinates')}</summary>{stepFields[step]}</details>
              ) : <div className="setup-fields">{stepFields[step]}</div>)}
              {step === 'pen-contact' && live && <button className="btn" onClick={() => { chooseStage(0); chooseStep('insert-pen'); }}>
                {t('common.back')} · {t('cal.insert-pen')}
              </button>}
              {step === 'insert-pen' && live && <details className="setup-fields">
                <summary>{t('printers.bed')} · {p.bed.width} × {p.bed.height} mm · {t('cal.center')} X {p.bed.width / 2} Y {p.bed.height / 2}</summary>
                {bedFields}
                <button className="btn" disabled={!dirty || positioning.busy || savingStep} onClick={() => void save()}>{t('common.save')}</button>
              </details>}
              {step === 'insert-pen' && positioning.setupControls('insert', dirty || homing || savingStep)}
              {step === 'xy-offset' && !penMark && live && <>
                {p.pen.zUp !== null && live.position[2]! < p.pen.zUp && positioning.setupControls('lift', dirty || homing)}
                <details><summary>{t('moon.manual')}</summary>{positioning.setupControls('contact', dirty || homing)}</details>
              </>}
              {(bedStep || (step === 'xy-offset' && penMark)) && <>
                {live && p.pen.zUp !== null && live.position[2]! < p.pen.zUp && positioning.setupControls('lift', dirty || homing)}
                {positioning.setupControls('paper', dirty || homing)}
              </>}
              {(step === 'insert-pen' || bedStep || step === 'xy-offset') && positioning.error && <Notice kind="err">{positioning.error}</Notice>}
              {bedStep && live?.reason === 'axes' && <button className="btn" disabled={dirty || savingStep} onClick={() => { chooseStage(0); chooseStep('home-without-pen'); }}>{t('cal.stage.prepare')} →</button>}
              {step === 'paper-origin' && live?.canMeasure && !cornerReady && <small>{t('cal.cornerBlocked')}</small>}
              {step === 'xy-offset' && live && (
                <div className="section">
                  <p>{t(penMark ? 'cal.moveNozzle' : 'cal.markWithPen')}</p>
                  <strong>X {live.position[0]?.toFixed(2)} · Y {live.position[1]?.toFixed(2)} · Z {live.position[2]?.toFixed(2)} mm</strong>
                  {positioning.dipButton(!!penMark, dirty || homing || savingStep, () => setPenMark(head))}
                  <div className="btn-row">
                    {head && penMark && <small>{t('cal.offsetQuestion', { x: String(+(head.x-penMark.x).toFixed(3)), y: String(+(head.y-penMark.y).toFixed(3)) })}</small>}
                    <button className="btn primary" disabled={!head || dirty || savingStep} onClick={captureOffset}>
                      {t(penMark ? 'cal.recordNozzle' : 'cal.recordPen')}
                    </button>
                    {penMark && <button className="btn" onClick={() => setPenMark(undefined)}>{t('common.cancel')}</button>}
                  </div>
                </div>
              )}
              {step === 'paper-origin' && live && (
                <button className="btn primary" disabled={dirty || savingStep || !cornerReady} onClick={usePaperCorner}>
                  {t('cal.useCorner')}
                </button>
              )}
              {step === 'pen-contact' && <button className="btn primary" disabled={dirty || homing || positioning.busy} onClick={() => setHeightOpen(true)}>{t('pen.height')}</button>}
              {step === 'test-lines' && (
                <button className="btn primary" disabled={dirty || creatingTest || homing || !status.ready} onClick={createTestDoc}>
                  <FileText size={14} /> {t('printers.testDoc')}
                </button>
              )}
              {dirty && <small>{t('cal.savePending')}</small>}
              <div className="btn-row">
                {steps.indexOf(step) > 0 && <button className="btn" onClick={() => chooseStep(steps[steps.indexOf(step) - 1])}>{t('common.back')}</button>}
                {complete(step) ? (
                  <button className="btn" disabled={dirty || savingStep || homing || positioning.busy} onClick={() => void completeStep(step, false)}>{t('printers.markUndone')}</button>
                ) : !(live && (step === 'paper-origin' || step === 'xy-offset') && !measured(step)) && (
                  <button className={step === 'pen-contact' || step === 'test-lines' ? 'btn' : 'btn primary'} data-testid="setup-confirm"
                    disabled={!canAdvance} onClick={() => void completeStep(step, true)}>{t(dirty ? 'cal.saveChecked' : 'cal.checked')}</button>
                )}
                {step === 'insert-pen' && complete(step) && <button className="btn primary" disabled={dirty || positioning.busy || savingStep}
                  onClick={() => { chooseStage(1); chooseStep(undefined); }}>{t('common.next')}</button>}
                {complete(step) && steps.indexOf(step) < steps.length - 1 && <button className="btn primary" disabled={positioning.busy} onClick={() => chooseStep(steps[steps.indexOf(step) + 1])}>{t(step === 'xy-offset' ? 'cal.paper-origin' : 'common.next')} →</button>}
              </div>
            </div>
            {bedStep && live
              ? <TargetBed printer={p} position={positioning} locked={dirty || homing || savingStep} />
              : bedStep
                ? <Bed printer={p} live={live} tip={positioning.tip} />
                : <CalibrationIllustration step={step} />}
          </div>
        )}
        <details className="setup-extras">
          <summary>{t('cal.tools')}</summary>
          <div className="btn-row">
            <button className="btn" data-testid="height-guide" disabled={dirty || homing || positioning.busy} onClick={() => setHeightOpen(true)}>{t('pen.height')}</button>
            <button className="btn" data-testid="setup-paper" disabled={dirty || homing || positioning.busy} onClick={() => setPaperOpen(true)}>{t('sheet.title')}</button>
            <button className="btn" data-testid="calibration-page" disabled={dirty || creatingTest || homing} onClick={createTestDoc}>{t('printers.testDoc')}</button>
            <button className="btn" disabled={dirty} onClick={async () => {
              const copy = { ...p, id: newId('printer'), name: t('common.copyOf', { name: p.name }).slice(0, 200), calibration: {}, allowHoming: false, pen: { ...p.pen, zDown: null, zUp: null, compression: 0 } };
              try {
                await api.printers.put(copy.id, copy);
                await app.refreshPrinters();
                navigate({ name: 'printers', id: copy.id });
              } catch (e) {
                toast(errorMessage(e), 'err');
              }
            }}>{t('pen.clone')}</button>
          </div>
        </details>
        {paperOpen && <PaperGuide printer={p} onClose={() => setPaperOpen(false)} />}
        {heightOpen && <HeightGuide printer={p} onClose={() => setHeightOpen(false)} onSave={pen => {
          const done = { done: true, at: new Date().toISOString() };
          const next = { ...p, pen, calibration: { ...p.calibration, 'pen-contact': done, 'pen-clearance': done, 'test-lines': { done: false }, 'test-squares': { done: false }, 'test-handwriting': { done: false } } };
          latest.current = next;
          setP(next);
          setDirty(true);
          setHeightOpen(false);
          void save(next);
          chooseStage(undefined);
          chooseStep(undefined);
        }} />}
        {status.missingValues.length > 0 && <details>
          <summary>{t('printers.missingValues')}</summary>
          <p>{calibrationTodo({ missingSteps: [], missingValues: status.missingValues }, t).join(' · ')}</p>
        </details>}
      </section>

      <LinkSettings
        key={p.id}
        printer={p}
        dirtyProfile={dirty || homing || positioning.busy}
        onMoonView={setMoonView}
        measure={(field, z) => {
          const next = { ...p, pen: { ...p.pen, [field]: z, compression:field==='zDown'?0:p.pen.compression }, calibration: { ...p.calibration, 'pen-contact': { done: false }, 'pen-clearance': { done: false } } };
          latest.current = next;
          setP(next);
          setDirty(true);
          void save(next);
        }}
      />
      <div className="card section" id="plot-area-settings" tabIndex={-1}>
        <div className="cols2">
          <div className="field">
            <span>{t('printers.bed')}</span>
            {bedFields}
            <small>{t('cal.boundsHint')}</small>
          </div>
          <Bed printer={p} live={live} tip={positioning.tip} />
        </div>
        <div className="field">
          <span>{t('printers.limits')}</span>
          {limitFields}
        </div>
      </div>
      <details className="card">
        <summary>{t('flow.advanced')} · {t('printers.gcode')}</summary>
        <div className="section">
        <div className="cols2">
          <div className="field">
            <span>{t('printers.feeds')}</span>
            <div className="grid3">
              <NumField label="✎" title={t('printers.draw')} value={p.feeds.draw} min={1} max={p.maxFeeds.xy} suffix="mm/s" onChange={(v) => v !== null && upd((x) => ({ ...x, feeds: { ...x.feeds, draw: v } }))} />
              <NumField label="→" title={t('printers.travel')} value={p.feeds.travel} min={1} max={p.maxFeeds.xy} suffix="mm/s" onChange={(v) => v !== null && upd((x) => ({ ...x, feeds: { ...x.feeds, travel: v } }))} />
              <NumField label="Z" title={t('printers.zFeed')} value={p.feeds.z} min={0.5} max={p.maxFeeds.z} suffix="mm/s" onChange={(v) => v !== null && upd((x) => ({ ...x, feeds: { ...x.feeds, z: v } }))} />
            </div>
          </div>
          <div className="field">
            <span>{t('printers.maxFeeds')}</span>
            <div className="grid2">
              <NumField label="XY" value={p.maxFeeds.xy} min={1} suffix="mm/s" onChange={(v) => v !== null && upd((x) => ({ ...x, maxFeeds: { ...x.maxFeeds, xy: v } }))} />
              <NumField label="Z" value={p.maxFeeds.z} min={0.5} suffix="mm/s" onChange={(v) => v !== null && upd((x) => ({ ...x, maxFeeds: { ...x.maxFeeds, z: v } }))} />
            </div>
          </div>
        </div>
        <div className="field">
          <span>{t('printers.motion')}</span>
          <div className="grid3">
            <NumField label="XY" title={t('printers.accel')} value={motion.accel} min={1} max={100000} step={50} digits={0} suffix="mm/s²" onChange={(v) => v !== null && upd((x) => ({ ...x, motion: { ...(x.motion ?? DEFAULT_MOTION), accel: v } }))} />
            <NumField label="Z" title={t('printers.zAccel')} value={motion.zAccel} min={1} max={100000} step={10} digits={0} suffix="mm/s²" onChange={(v) => v !== null && upd((x) => ({ ...x, motion: { ...(x.motion ?? DEFAULT_MOTION), zAccel: v } }))} />
            <NumField label="JD" title={t('printers.junctionDeviation')} value={motion.junctionDeviation} min={0.001} max={1} step={0.001} digits={3} suffix="mm" onChange={(v) => v !== null && upd((x) => ({ ...x, motion: { ...(x.motion ?? DEFAULT_MOTION), junctionDeviation: v } }))} />
          </div>
          <p className="muted" style={{ fontSize: 13, margin: 0 }}>{t('printers.motionHint')}</p>
        </div>
        <div className="field">
          <span>{t('printers.paper')}</span>
          <div className="grid3">
            <label className="field">
              <span>{t('printers.xDir')}</span>
              <select className="input small" value={p.paper.xDir} onChange={(e) => upd((x) => ({ ...x, paper: { ...x.paper, xDir: Number(e.currentTarget.value) as 1 | -1 } }))}>
                <option value={1}>+X</option>
                <option value={-1}>−X</option>
              </select>
            </label>
            <label className="field">
              <span>{t('printers.yDir')}</span>
              <select className="input small" value={p.paper.yDir} onChange={(e) => upd((x) => ({ ...x, paper: { ...x.paper, yDir: Number(e.currentTarget.value) as 1 | -1 } }))}>
                <option value={1}>+Y</option>
                <option value={-1}>−Y</option>
              </select>
            </label>
            <label className="check" style={{ alignSelf: 'end' }}>
              <input type="checkbox" checked={p.paper.swapAxes} onChange={(e) => {
                const v = e.currentTarget.checked;
                upd((x) => ({ ...x, paper: { ...x.paper, swapAxes: v } }));
              }} />
              {t('printers.swap')}
            </label>
          </div>
        </div>
      </div>

      <div className="card section">
        <h2>{t('printers.gcode')}</h2>
        {p.firmware === 'klipper' ? (
          <Notice>{t('moon.dialect')}</Notice>
        ) : (
          <>
            {gcodeBlock('start', t('printers.start'))}
            {gcodeBlock('end', t('printers.end'))}
            {gcodeBlock('penChange', t('printers.penChange'))}
            {gcodeBlock('sheetChange', t('printers.sheetChange'))}
            <p className="muted" style={{ fontSize: 13, marginTop: -6 }}>
              {t('printers.sheetChangeHint')}
            </p>
          </>
        )}
        <div className="field" style={{ maxWidth: 320 }}>
          <span>{t('printers.park')}</span>
          <div className="grid2">
            <NumField label="X" value={p.gcode.parkX} suffix="mm" onChange={(v) => v !== null && upd((x) => ({ ...x, gcode: { ...x.gcode, parkX: v } }))} />
            <NumField label="Y" value={p.gcode.parkY} suffix="mm" onChange={(v) => v !== null && upd((x) => ({ ...x, gcode: { ...x.gcode, parkY: v } }))} />
          </div>
        </div>
        {(p.firmware !== 'klipper' || p.allowHoming) && <label className="check">
          <input
            type="checkbox"
            checked={p.allowHoming}
            onChange={(e) => {
              const v = e.currentTarget.checked;
              upd((x) => ({ ...x, allowHoming: v }));
            }}
          />
          {t('printers.allowHoming')}
        </label>
        }
        {p.allowHoming && <Notice kind="warn">{t('printers.allowHomingWarn')}</Notice>}
        <label className="field">
          <span>{t('printers.notes')}</span>
          <textarea
            className="input"
            rows={3}
            value={p.notes ?? ''}
            onChange={(e) => {
              const v = e.currentTarget.value;
              upd((x) => ({ ...x, notes: v }));
            }}
          />
        </label>
      </div>
      </details>
    </div>
  );
}
