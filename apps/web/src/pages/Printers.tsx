// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Download, FileText, Plus, Printer, Save, Trash2 } from 'lucide-react';
import {
  CALIBRATION_STEPS,
  calibrationStatus,
  createDocument,
  DEFAULT_CONTACT_PAPER_MM,
  PAPER_THICKNESS,
  DEFAULT_FONT_ID,
  DEFAULT_MOTION,
  genericProfile,
  identityTransform,
  inspectGcode,
  newId,
  REQUIRED_FOR_PLOT,
  sheetChangeGcode,
  sidewinderX1Template,
  validatePrinterProfile,
  ValidationError,
  type CalibrationStepId,
  type DocObject,
  type Firmware,
  type PrinterProfile,
} from '@inkplot/core';
import { api, downloadBlob, safeFilename } from '../api';
import { useT, type MessageKey } from '../i18n';
import { navigate, useApp } from '../store';
import { calibrationTodo, defaultNamesFor, gcodeFindingName } from '../messages';
import { Empty, errorMessage, Notice, NumField, Seg, useConfirm, useToast } from '../ui';
import { firstHandwritingFont } from '../components/ImportDialog';
import { PaperGuide } from '../components/PaperGuide';
import { HeightGuide } from '../components/HeightGuide';
import { LinkSettings } from '../components/PrinterLink';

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
    } catch (e) {
      if (e instanceof ValidationError) setIssues(e.issues);
      else toast(errorMessage(e), 'err');
    }
  };
  const setStep = (step: CalibrationStepId, done: boolean) => {
    const next = { ...p, calibration: { ...p.calibration, [step]: done ? { done: true, at: new Date().toISOString() } : { done: false } } };
    latest.current = next;
    setDirty(true);
    setP(next);
    void save(next);
  };

  const createTestDoc = async () => {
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
    }
  };

  const stepFields: Partial<Record<CalibrationStepId, React.ReactNode>> = {
    'pen-contact': (
      <div style={{ display: 'grid', gap: 4 }}>
        <NumField label="Z" title={t('printers.zDown')} value={p.pen.zDown} allowEmpty step={0.1} suffix="mm" onChange={(v) => upd((x) => ({ ...x, pen: { ...x.pen, compression:0, zDown: v } }))} />
        <span className="faint" style={{ fontSize: 12, marginTop: 4 }}>{t('printers.contactPaperLabel')}</span>
        <NumField
          title={t('printers.contactPaper')}
          value={p.pen.paperThickness ?? DEFAULT_CONTACT_PAPER_MM}
          min={PAPER_THICKNESS.min}
          max={PAPER_THICKNESS.max}
          step={0.01}
          suffix="mm"
          onChange={(v) => v !== null && upd((x) => ({ ...x, pen: { ...x.pen, paperThickness: v } }))}
        />
      </div>
    ),
    'pen-clearance': <NumField label="Z" title={t('printers.zUp')} value={p.pen.zUp} allowEmpty step={0.1} suffix="mm" onChange={(v) => upd((x) => ({ ...x, pen: { ...x.pen, zUp: v } }))} />,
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
    'test-lines': (
      <div className="section">
        {dirty && <span className="hint">{t('printers.saveFirst')}</span>}
        <button className="btn small" disabled={dirty} onClick={createTestDoc} data-testid="calibration-page">
          <FileText size={14} /> {t('printers.testDoc')}
        </button>
      </div>
    ),
  };

  const firstOpen = CALIBRATION_STEPS.find((s) => !p.calibration[s]?.done);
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

      <LinkSettings
        key={p.id}
        printer={p}
        dirtyProfile={dirty}
        measure={(field, z) => {
          const next = { ...p, pen: { ...p.pen, [field]: z, compression:field==='zDown'?0:p.pen.compression }, calibration: { ...p.calibration, 'pen-contact': { done: false }, 'pen-clearance': { done: false } } };
          latest.current = next;
          setP(next);
          setDirty(true);
          void save(next);
        }}
      />
      <div className="card section">
        <h2>{t('printers.calibration')}</h2>
        <progress className="progress" aria-label={t('printers.calibration')} max={CALIBRATION_STEPS.length} value={CALIBRATION_STEPS.filter(s=>p.calibration[s]?.done).length}/>
        {firstOpen&&<strong>{t('common.next')} · {t(('cal.'+firstOpen) as MessageKey)}</strong>}
        <div className="btn-row">
          <button className="btn" data-testid="height-guide" disabled={dirty} onClick={()=>setHeightOpen(true)}>{t('pen.height')}</button>
          <button className="btn" data-testid="setup-paper" disabled={dirty} onClick={()=>setPaperOpen(true)}>{t('sheet.title')}</button>
          <button className="btn" disabled={dirty} onClick={async()=>{
            const copy={...p,id:newId('printer'),name:t('common.copyOf',{name:p.name}).slice(0,200),calibration:{},allowHoming:false,pen:{...p.pen,zDown:null,zUp:null,compression:0}};
            try{await api.printers.put(copy.id,copy);await app.refreshPrinters();navigate({name:'printers',id:copy.id});}catch(e){toast(errorMessage(e),'err');}
          }}>{t('pen.clone')}</button>
        </div>
        {paperOpen&&<PaperGuide printer={p} onClose={()=>setPaperOpen(false)}/>}
        {heightOpen&&<HeightGuide printer={p} onClose={()=>setHeightOpen(false)} onSave={pen=>{
          const done={done:true,at:new Date().toISOString()};
          const next={...p,pen,calibration:{...p.calibration,'pen-contact':done,'pen-clearance':done,'test-lines':{done:false},'test-squares':{done:false},'test-handwriting':{done:false}}};
          latest.current=next;setP(next);setDirty(true);setHeightOpen(false);void save(next);
        }}/>}
        <div className="steps">
          {CALIBRATION_STEPS.map((step, i) => {
            const done = !!p.calibration[step]?.done;
            const required = REQUIRED_FOR_PLOT.includes(step);
            return (
              <div key={step} className={`step ${done ? 'done' : ''} ${step === firstOpen ? 'active' : ''}`}>
                <div className="num">{done ? <Check size={14} /> : i + 1}</div>
                <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
                  <div className="btn-row" style={{ justifyContent: 'space-between' }}>
                    <strong>{t(`cal.${step}` as MessageKey)}</strong>
                    {required && !done && <span className="badge warn">{t('printers.required')}</span>}
                  </div>
                  <p className="muted" style={{ fontSize: 13 }}>
                    {t(`cal.${step}.d` as MessageKey)}
                  </p>
                  {stepFields[step] && <div style={{ maxWidth: 320 }}>{stepFields[step]}</div>}
                </div>
                <button className={`btn small ${done ? 'ghost' : ''}`} onClick={() => setStep(step, !done)}>
                  {done ? t('printers.markUndone') : t('printers.markDone')}
                </button>
              </div>
            );
          })}
        </div>
        {status.missingValues.length > 0 && <Notice kind="warn">{t('printers.missingValues')}: {calibrationTodo({ missingSteps: [], missingValues: status.missingValues }, t).join(' · ')}</Notice>}
      </div>

      <div className="card section">
        <div className="cols2">
          <div className="field">
            <span>{t('printers.bed')}</span>
            <div className="grid2">
              <NumField label="X" value={p.bed.width} min={10} suffix="mm" onChange={(v) => v !== null && upd((x) => ({ ...x, bed: { ...x.bed, width: v } }))} />
              <NumField label="Y" value={p.bed.height} min={10} suffix="mm" onChange={(v) => v !== null && upd((x) => ({ ...x, bed: { ...x.bed, height: v } }))} />
            </div>
          </div>
        </div>
        <div className="field">
          <span>{t('printers.limits')}</span>
          <div className="grid3">
            {(['xMin', 'xMax', 'yMin', 'yMax', 'zMin', 'zMax'] as const).map((k) => (
              <NumField key={k} label={`${k[0]!.toUpperCase()} ${t(k.endsWith('Min') ? 'printers.min' : 'printers.max')}`} value={p.limits[k]} step={1} suffix="mm" onChange={(v) => v !== null && upd((x) => ({ ...x, limits: { ...x.limits, [k]: v } }))} />
            ))}
          </div>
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
        <label className="check">
          <input
            type="checkbox"
            checked={p.allowHoming}
            onChange={(e) => {
              const v = e.currentTarget.checked;
              upd((x) => ({ ...x, allowHoming: v }));
            }}
          />
          {t(p.firmware === 'klipper' ? 'moon.enableHome' : 'printers.allowHoming')}
        </label>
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
