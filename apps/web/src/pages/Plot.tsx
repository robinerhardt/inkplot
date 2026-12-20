// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Pause, Play, RotateCcw, Waypoints } from 'lucide-react';
import {
  alignPaper,type SheetPosition,
  buildJob,
  buildProgram,
  calibrationStatus,
  CalibrationRequiredError,
  checkProgramSafety,
  DEFAULT_CONTACT_PAPER_MM,
  documentSignatures,
  exportGcode,
  exportGcodeJob,
  exportPlotPdf,
  exportPlotSvg,
  pageFileName,
  paperAdjustment,
  plotPage,
  SafetyError,
  segmentAt,
  zipFiles,
  simulate,
  type GeometryWarning,
  type InkDocument,
  type JobSheet,
  type PagePlot,
  type PlotPath,
  type PlotProgram,
  type PrinterProfile,
  type SafetyReport,
  type Simulation,
} from '@inkplot/core';
import { api, downloadBlob, safeFilename } from '../api';
import { formatDuration, formatNumber, useLang, useT } from '../i18n';
import { navigate, useApp } from '../store';
import { calibrationTodo, safetyMessage } from '../messages';
import { Empty, errorMessage, Notice, NumField, Seg, useToast } from '../ui';
import { paperPresets } from '../components/paperPresets';
import {Bed,PaperGuide} from '../components/PaperGuide';
import { PrinterSend, type PreparedFile } from '../components/PrinterLink';

interface Computed {
  program: PlotProgram | null;
  sim: Simulation | null;
  warnings: GeometryWarning[];
  safety: SafetyReport | null;
  buildError: string | null;
  travelSaved: number;
  pathCount: number;
  paths: PagePlot['paths'];
  pens: PagePlot['pens'];
  /** Continuing an interrupted plot: the first stroke plotted, and the strokes already on paper. */
  startAt: number;
  done: PlotPath[];
}

type ExportKind = 'svg' | 'pdf' | 'dryrun' | 'gcode';

export function PlotPage({ id, initialPrinter }: { id?: string; initialPrinter?: string }) {
  const t = useT();
  const lang = useLang();
  const app = useApp();
  const toast = useToast();
  const docId = id;
  const [loadedDoc, setDoc] = useState<InkDocument | null>(null);
  const [pageIndex, setPageIndex] = useState(0);
  const [printerId, setPrinterId] = useState<string>(initialPrinter ?? app.settings.defaultPrinterId ?? '');
  const [loadedPrinter, setPrinter] = useState<PrinterProfile | null>(null);
  const [failedPrinter, setFailedPrinter] = useState('');
  // Never enable an export for the previous selection while the new one loads.
  const [alignment,setAlignment]=useState<SheetPosition>();
  const [alignOpen,setAlignOpen]=useState(false);
  const [boundary,setBoundary]=useState(false);
  const [mode,setMode]=useState('single');
  const [choices,setChoices]=useState(new Map<string,string>());
  const [excluded,setExcluded]=useState<string[]>([]);
  const doc = loadedDoc?.id === docId ? loadedDoc : null;
  const rawPrinter=loadedPrinter?.id===printerId?loadedPrinter:null;
  const printer=useMemo(()=>{
    if(!rawPrinter)return null;
    const p=alignment?{...rawPrinter,paper:alignPaper(rawPrinter,alignment).paper}:rawPrinter;
    // A boundary pass is always raised and must not run user motion blocks.
    return boundary?{...p,allowHoming:false,gcode:{...p.gcode,start:'',end:'',sheetChange:'',penChange:''}}:p;
  },[rawPrinter,alignment,boundary]);
  const pens=useMemo(()=>[...(doc?.pens??[]),...(app.settings.pens??[]).map((pen,i)=>({...pen,id:'physical_'+i+'_'+pen.id}))],[doc,app.settings.pens]);
  const map=useMemo(()=>new Map((doc?.pens??[]).map(p=>{
    const pick=mode==='original'?p: pens.find(a=>a.id===choices.get(mode==='single'?'':p.id))??(mode==='single'?pens[0]!:p);
    return [p.id,excluded.includes(p.id)?null:pick] as const;
  })),[doc,mode,choices,pens,excluded]);
  const [optimize, setOptimize] = useState(true);
  const [showTravel, setShowTravel] = useState(true);
  const [scope, setScope] = useState<'page' | 'all'>('page');
  const [sheetFile, setSheetFile] = useState<'one' | 'zip'>('one');
  const [resume, setResume] = useState(false);
  const [startAt, setStartAt] = useState(0);
  const [paperId, setPaperId] = useState('');
  const [loadError, setLoadError] = useState<string | null>(null);
  const papers = useMemo(() => {
    const saved = app.settings.papers ?? [];
    return [...paperPresets(t).filter(q => !saved.some(s => s.id === q.id)), ...saved];
  }, [app.settings.papers, t]);
  /** The paper type chosen (null: the paper the printer was calibrated on). */
  const paper = papers.find((p) => p.id === paperId) ?? null;

  useEffect(() => {
    if (!docId) return;
    let active = true;
    setLoadError(null);
    setDoc(null);
    setPageIndex(0);
    setStartAt(0);
    api.documents
      .get(docId)
      .then(d => { if (active) setDoc(d); })
      .catch((e) => { if (active) setLoadError(errorMessage(e)); });
    return () => { active = false; };
  }, [docId]);

  useEffect(() => {
    let active = true;
    setPrinter(null);
    setFailedPrinter('');
    if (!printerId) return;
    api.printers
      .get(printerId)
      .then(p => { if (active) setPrinter(p); })
      .catch(() => { if (active) setFailedPrinter(printerId); });
    return () => { active = false; };
  }, [printerId]);

  const calib = useMemo(() => (printer ? calibrationStatus(printer) : null), [printer]);

  const computed = useMemo<Computed | null>(() => {
    if (!doc || !doc.pages[pageIndex]) return null;
    const plot = plotPage(doc, pageIndex, app.resolver, { optimize,map,boundary });
    const paths = plot.paths;
    const page = doc.pages[pageIndex]!;
    const from = resume ? Math.min(startAt, paths.length) : 0;
    let program: PlotProgram | null = null;
    let buildError: string | null = null;
    let safety: SafetyReport | null = null;
    try {
      // With a printer that has placement data the program is in machine coordinates (exactly what is exported);
      // otherwise a page-coordinate preview program is used for the simulation only.
      const usable = printer && calib && !calib.missingValues.includes('paper.origin') && !calib.missingValues.includes('pen.offset') && !calib.missingValues.includes('pen.zUp');
      program = buildProgram(paths, plot.pens, usable ? printer : null, {
        preview: !usable,
        dryRun: boundary || !!usable && calib.missingValues.includes('pen.zDown'),
        startAt: from,
        paper,
      });
      if (usable && printer) safety = checkProgramSafety(program, printer, { page });
    } catch (e) {
      buildError = errorMessage(e);
    }
    return {
      program,
      sim: program ? simulate(program) : null,
      warnings: plot.warnings,
      safety,
      buildError,
      travelSaved: plot.travelSaved,
      pathCount: paths.length,
      paths,
      pens: plot.pens,
      startAt: from,
      done: paths.slice(0, from),
    };
  }, [doc, pageIndex, optimize, printer, calib, app.resolver, resume, startAt, paper,map,boundary]);

  const signatures = useMemo(() => (doc ? documentSignatures(doc) : []), [doc]);

  if (!docId) {
    return (
      <div className="page-scroll">
        <div className="page-inner">
          <Empty icon={<Waypoints size={40} />} title={t('plot.noDocuments')} hint={t('plot.noDocumentsHint')}>
            <a className="btn primary" href="#/">
              {t('nav.home')}
            </a>
          </Empty>
        </div>
      </div>
    );
  }
  if (loadError) return <div className="page-inner"><Notice kind="err">{loadError}</Notice></div>;
  if (!doc || !computed) return <div className="empty">{t('common.loading')}</div>;

  const page = doc.pages[pageIndex]!;
  const stats = computed.sim?.stats;
  const bounds=stats?.pageBounds;
  const choosePen=(id:string)=><select className="input" data-testid={'physical-'+id} aria-label={t('editor.pen')} value={choices.get(id)??(id||pens[0]?.id)} onChange={e=>{setChoices(new Map(choices).set(id,e.target.value));setStartAt(0);}}>
    {pens.map(p=><option key={p.id} value={p.id}>{p.name} · {p.color} · {p.width} mm</option>)}
  </select>;
  const pageLabel = page.name ?? t('editor.page', { n: pageIndex + 1 });
  const base = safeFilename(`${doc.name}-${pageIndex + 1}`);
  /** Exports and sending cover every page. */
  const all = scope === 'all' && doc.pages.length > 1;

  const failure = (e: unknown) =>
    e instanceof CalibrationRequiredError
      ? `${t('printers.incomplete')}: ${calibrationTodo({ missingSteps: [], missingValues: e.missing }, t).join(' · ')}`
      : e instanceof SafetyError
        ? t('plot.exportBlocked', { issues: e.report.issues.filter((i) => i.severity === 'error').map((i) => safetyMessage(t, lang, i)).join('; ') })
        : errorMessage(e);

  /** Where a page's G-code starts: the chosen stroke on the page being continued, else the first. */
  const startFor = (index: number) => (resume && index === pageIndex ? startAt : 0);
  const labelOf = (index: number) => doc.pages[index]!.name ?? t('editor.page', { n: index + 1 });

  /** G-code for one page; throws SafetyError / CalibrationRequiredError like the single export. */
  const gcodeFor = (plot: Pick<PagePlot, 'paths' | 'pens'>, index: number, dryRun: boolean) => {
    if(boundary&&!dryRun)throw new Error(t('sheet.dry'));
    const pg = doc.pages[index]!;
    const program = buildProgram(plot.paths, plot.pens, printer!, { dryRun, startAt: startFor(index),  paper });
    return exportGcode(program, printer!, { page: pg }, { documentName: doc.name, pageLabel: pg.name ?? t('editor.page', { n: index + 1 }) });
  };

  /**
   * The selection as one G-code file: this page, or every page as a job that parks and waits before
   * each new sheet. Throws like the exports; a failing page is named.
   */
  const gcodeFile = (dry: boolean): PreparedFile & { empty: string[] } => {
    const paperName = paper ? { paper: paper.name } : {};
    if (!all) return { file: `${base}${dry ? '-dryrun' : ''}.gcode`, text: gcodeFor(computed, pageIndex, dry), sheets: 1, pages: [pageIndex], empty: [], ...paperName };
    const plots = doc.pages.map((_, i) => plotPage(doc, i, app.resolver, { optimize,map,boundary }));
    // Continuing an interrupted plot: the pages before this one are done, and so is the start of this one.
    const wanted = resume ? plots.filter((p) => p.index >= pageIndex) : plots;
    const used = wanted.filter((p) => p.paths.length > startFor(p.index));
    if (!used.length) throw new Error(t('plot.nothingToExport'));
    let sheets: JobSheet[] = [];
    try {
      const programs = buildJob(
        used.map((p) => ({ paths: p.paths, pens: p.pens, pageIndex: p.index, startAt: startFor(p.index) })),
        printer!,
        { dryRun: dry,  paper },
      );
      sheets = programs.map((program, k) => ({ program, ctx: { page: doc.pages[used[k]!.index]! }, label: labelOf(used[k]!.index) }));
      return {
        file: `${safeFilename(doc.name)}${dry ? '-dryrun' : ''}.gcode`,
        text: exportGcodeJob(sheets, printer!, { documentName: doc.name }),
        sheets: sheets.length,
        pages: used.map((p) => p.index),
        empty: wanted.filter((p) => !used.includes(p)).map((p) => labelOf(p.index)),
        ...paperName,
      };
    } catch (e) {
      const page = e instanceof SafetyError ? sheets[e.sheet]?.label : undefined;
      throw page ? new Error(t('plot.pageFailed', { page, message: failure(e) })) : e;
    }
  };

  /** What the chosen paper changes on this printer. */
  const paperInfo = (p: PrinterProfile) => {
    if (!paper) {
      return (
        <p className="faint" style={{ fontSize: 12, margin: 0 }}>
          {t(papers.length ? 'plot.paperHint' : 'plot.paperNone')} <a href="#/settings">{t('nav.settings')} →</a>
        </p>
      );
    }
    const adj = paperAdjustment(paper, p);
    const calibrated = formatNumber(lang, p.pen.paperThickness ?? DEFAULT_CONTACT_PAPER_MM, 2);
    const notes = [
      adj.lift > 0 ? t('plot.paperLift', { mm: formatNumber(lang, adj.lift, 2), calibrated }) : !adj.thinner ? t('plot.paperSame') : '',
      adj.draw < p.feeds.draw ? t('plot.paperSpeed', { speed: formatNumber(lang, adj.draw, 1) }) : '',
    ].filter(Boolean);
    return (
      <>
        {adj.thinner && (
          <Notice kind="warn">
            {t('plot.paperThinner', { calibrated })}
          </Notice>
        )}
        {notes.length > 0 && (
          <p className="faint" style={{ fontSize: 12, margin: 0 }} data-testid="paper-info">
            {notes.join(' ')}
          </p>
        )}
      </>
    );
  };

  /** After an interrupted plot: continue from a stroke of a page (the printer reported where it was). */
  const continueFrom = (index: number, stroke: number) => {
    if(index!==pageIndex)setAlignment(undefined);
    setPageIndex(index);
    setResume(true);
    setStartAt(stroke);
  };

  const exportPage = (kind: ExportKind) => {
    try {
      if (kind === 'svg') {
        downloadBlob(exportPlotSvg(computed.paths, computed.pens, page, doc.name), `${base}.svg`, 'image/svg+xml');
        toast(t('plot.exported', { file: `${base}.svg` }));
      } else if (kind === 'pdf') {
        downloadBlob(exportPlotPdf([{ paths: computed.paths, pens: computed.pens, page }], { title: `${doc.name} – ${pageLabel}`, date: new Date() }), `${base}.pdf`, 'application/pdf');
        toast(t('plot.exported', { file: `${base}.pdf` }));
      } else {
        if (!printer) return;
        const file = `${base}${kind === 'dryrun' ? '-dryrun' : ''}.gcode`;
        downloadBlob(gcodeFor(computed, pageIndex, kind === 'dryrun'), file, 'text/x-gcode');
        toast(t('plot.exported', { file }));
      }
    } catch (e) {
      toast(failure(e), 'err');
    }
  };

  /**
   * Every page through the same pipeline: one PDF, or a ZIP with one SVG or G-code file per page.
   * Pages that draw nothing are left out of the ZIP; any page that fails stops the whole export.
   */
  const exportAll = (kind: ExportKind) => {
    const name = safeFilename(doc.name);
    const plots = doc.pages.map((_, i) => plotPage(doc, i, app.resolver, { optimize,map,boundary }));
    if (!plots.some((p) => p.paths.length)) {
      toast(t('plot.nothingToExport'), 'err');
      return;
    }
    if (kind === 'pdf') {
      const file = `${name}.pdf`;
      downloadBlob(exportPlotPdf(plots.map((p, i) => ({ paths: p.paths, pens: p.pens, page: doc.pages[i]! })), { title: doc.name, date: new Date() }), file, 'application/pdf');
      toast(t('plot.exportedPages', { file, n: plots.length }));
      return;
    }
    const gcode = kind === 'gcode' || kind === 'dryrun';
    if (gcode && !printer) return;
    const dry = kind === 'dryrun';
    if (gcode && sheetFile === 'one') {
      try {
        const f = gcodeFile(dry);
        downloadBlob(f.text, f.file, 'text/x-gcode');
        toast(t('plot.exportedSheets', { file: f.file, n: f.sheets }));
        if (f.empty.length) toast(t('plot.emptyLeftOut', { pages: f.empty.join(', ') }));
      } catch (e) {
        toast(failure(e), 'err');
      }
      return;
    }
    // Continuing an interrupted plot: the pages before this one are done, and so is the start of this one.
    const wanted = gcode && resume ? plots.filter((p) => p.index >= pageIndex) : plots;
    const used = wanted.filter((p) => p.paths.length > (gcode ? startFor(p.index) : 0));
    const empty = wanted.filter((p) => !used.includes(p)).map((p) => labelOf(p.index));
    if (!used.length) {
      toast(t('plot.nothingToExport'), 'err');
      return;
    }
    const files: { name: string; data: string }[] = [];
    for (const plot of used) {
      const label = labelOf(plot.index);
      try {
        files.push(
          kind === 'svg'
            ? { name: pageFileName(name, plot.index, doc.pages.length, 'svg'), data: exportPlotSvg(plot.paths, plot.pens, doc.pages[plot.index]!, `${doc.name} – ${label}`) }
            : { name: pageFileName(`${name}${dry ? '-dryrun' : ''}`, plot.index, doc.pages.length, 'gcode'), data: gcodeFor(plot, plot.index, dry) },
        );
      } catch (e) {
        toast(t('plot.pageFailed', { page: label, message: failure(e) }), 'err');
        return;
      }
    }
    const file = `${name}${dry ? '-dryrun' : ''}-${kind === 'svg' ? 'svg' : 'gcode'}.zip`;
    downloadBlob(zipFiles(files), file, 'application/zip');
    toast(t('plot.exportedPages', { file, n: files.length }));
    if (empty.length) toast(t('plot.emptyLeftOut', { pages: empty.join(', ') }));
  };

  const run = (kind: ExportKind) => (all ? exportAll(kind) : exportPage(kind));

  const errors = computed.safety?.issues.filter((i) => i.severity === 'error') ?? [];
  const canPlot = !!printer && !!calib?.ready && errors.length === 0 && !computed.buildError;
  const canDryRun = !!printer && !!calib?.dryRunReady && !computed.buildError && errors.every((e) => e.code !== 'machine-bounds' && e.code !== 'paper-bounds' && e.code !== 'park-bounds');
  /** Strokes the G-code of this page would draw (fewer when continuing an interrupted plot). */
  const remaining = computed.pathCount - computed.startAt;
  const warningSummary = summarizeWarnings(computed.warnings, t);

  return (
    <div className="page-scroll">
      <div className="page-inner">
        <header className="page-header">
          <div>
            <h1>{doc.name} · {t('plot.title')}</h1>
            <p className="muted">{t('plot.subtitle')}</p>
          </div>
          <div className="btn-row">
            <a className="btn" href={`#/editor/${encodeURIComponent(doc.id)}`}>
              {t('nav.editor')}
            </a>
          </div>
        </header>
        <div className="split" style={{ '--split-side': '300px' } as React.CSSProperties}>
          <div className="section">
            <div className="card section">
              <label className="field">
                <span>{t('plot.document')}</span>
                <select className="input" value={doc.id} onChange={(e) => navigate({ name: 'plot', id: e.currentTarget.value })}>
                  {app.documents.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>{t('plot.page')}</span>
                <select
                  className="input"
                  value={pageIndex}
                  onChange={(e) => {
                    setAlignment(undefined);setPageIndex(Number(e.currentTarget.value));
                    setStartAt(0);
                  }}
                >
                  {doc.pages.map((p, i) => (
                    <option key={p.id} value={i}>
                      {p.name ?? t('editor.page', { n: i + 1 })}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>{t('plot.printer')}</span>
                <select className="input" value={printerId} onChange={(e) => {setAlignment(undefined);setBoundary(false);setPrinterId(e.currentTarget.value);}}>
                  <option value="">{t('plot.previewOnly')}</option>
                  {app.printers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">{t('pen.title')}
                <select className="input" data-testid="pen-mode" value={mode} onChange={e=>{setMode(e.target.value);setStartAt(0);}}>
                  <option value="single">{t('pen.single')}</option>
                  <option value="original">{t('pen.original')}</option>
                  <option value="custom">{t('pen.custom')}</option>
                </select>
              </label>
              {mode==='single'&&choosePen('')}
              <details open={mode==='custom'||undefined}>
                <summary>{t('pen.original')} · {t('pen.exclude')} {excluded.length}</summary>
                <p>{t('pen.help')}</p>
                {doc.pens.map(p=><div key={p.id} className="section">
                  <label className="check"><input type="checkbox" checked={!excluded.includes(p.id)} onChange={()=>{setExcluded(excluded.includes(p.id)?excluded.filter(id=>id!==p.id):[...excluded,p.id]);setStartAt(0);}}/><span style={{color:p.color}}>●</span> {p.name} {p.color}</label>
                  {mode==='custom'&&choosePen(p.id)}
                </div>)}
              </details>
              <small>{computed.pens.map(p=>p.name+' '+p.color).join(', ')||'—'}</small>
              {excluded.length>0&&<Notice kind="warn">{t('pen.exclude')} · {doc.pens.filter(p=>excluded.includes(p.id)).map(p=>p.name).join(', ')}</Notice>}
              {printer&&rawPrinter&&<>
                <button className="btn" data-testid="align" onClick={()=>setAlignOpen(true)}>{t('sheet.title')}</button>
                {alignOpen&&<PaperGuide printer={rawPrinter} page={page} clearance={(printer.pen.zUp??0)+paperAdjustment(paper,printer).lift} onApply={pos=>{setAlignment(pos);setScope('page');}} onClose={()=>setAlignOpen(false)}/>}
                {alignment&&<button className="btn small" onClick={()=>setAlignment(undefined)}>{t('sheet.clear')}</button>}
                <Bed printer={printer} page={page} program={computed.safety?computed.program:null} bounds={bounds&&Number.isFinite(bounds.minX)?[[bounds.minX,bounds.minY],[bounds.maxX,bounds.minY],[bounds.maxX,bounds.maxY],[bounds.minX,bounds.maxY]]:undefined}/>
                <label className="check"><input data-testid="boundary" type="checkbox" checked={boundary} onChange={e=>{setBoundary(e.target.checked);setScope('page');setResume(false);setStartAt(0);}}/>{t('sheet.boundary')}</label>
                {boundary&&<Notice>{t('sheet.dry')}</Notice>}
                <a href={'#/printers/'+printer.id}>{t('pen.height')}</a>
              </>}
              {printer && (
                <>
                  <label className="field">
                    <span>{t('plot.paper')}</span>
                    <select className="input" value={paper?.id ?? ''} onChange={(e) => setPaperId(e.currentTarget.value)} data-testid="paper-type">
                      <option value="">{t('plot.paperCalibrated', { mm: formatNumber(lang, printer.pen.paperThickness ?? DEFAULT_CONTACT_PAPER_MM, 2) })}</option>
                      {papers.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} · {formatNumber(lang, p.thickness, 2)} mm
                        </option>
                      ))}
                    </select>
                  </label>
                  {paperInfo(printer)}
                </>
              )}
              {printer && calib && !calib.ready && (
                <Notice kind="warn">
                  {t('printers.incomplete')}: {calibrationTodo(calib, t).join(' · ')}{' '}
                  <a href={`#/printers/${encodeURIComponent(printer.id)}`}>{t('printers.calibration')} →</a>
                </Notice>
              )}
              <label className="check">
                <input type="checkbox" checked={optimize} onChange={(e) => setOptimize(e.currentTarget.checked)} />
                {t('plot.optimize')}
              </label>
              <label className="check">
                <input type="checkbox" checked={showTravel} onChange={(e) => setShowTravel(e.currentTarget.checked)} />
                {t('plot.showTravel')}
              </label>
              <label className="check">
                <input type="checkbox" disabled={boundary} checked={resume} onChange={(e) => setResume(e.currentTarget.checked)} data-testid="resume" />
                {t('plot.resume')}
              </label>
              {resume && computed.pathCount > 0 && (
                <>
                  <div className="field">
                    <span>
                      {t('plot.resumeFrom')} (1–{computed.pathCount})
                    </span>
                    <NumField
                      value={Math.min(startAt, computed.pathCount - 1) + 1}
                      min={1}
                      max={computed.pathCount}
                      step={1}
                      digits={0}
                      onChange={(v) => v !== null && setStartAt(Math.max(0, Math.min(Math.round(v) - 1, computed.pathCount - 1)))}
                    />
                  </div>
                  <p className="faint" style={{ fontSize: 12, margin: 0 }}>
                    {t('plot.resumeHint')} {t('plot.resumeOnlyGcode')}
                  </p>
                </>
              )}
            </div>

            {stats && (
              <div className="card">
                <div className="stat-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
                  <Stat k={t('plot.time')} v={formatDuration(stats.estimatedSeconds)} />
                  <Stat k={t('plot.strokes')} v={String(stats.strokes)} />
                  <Stat k={t('plot.drawDist')} v={`${formatNumber(lang, stats.drawDistance / 1000, 2)} m`} />
                  <Stat k={t('plot.travelDist')} v={`${formatNumber(lang, stats.travelDistance / 1000, 2)} m`} />
                  <Stat k={t('plot.penLifts')} v={String(stats.penLifts)} />
                  <Stat k={t('plot.penChanges')} v={String(stats.penChanges)} />
                </div>
                <p className="faint" style={{ fontSize: 12, marginTop: 8 }}>
                  {t('plot.timeNote')}
                  {computed.travelSaved > 1 ? ` ${t('plot.travelSaved', { m: formatNumber(lang, computed.travelSaved / 1000, 2) })}` : ''}
                </p>
              </div>
            )}

            <div className="card section">
              <h2>{t('plot.safety')}</h2>
              {computed.buildError && <Notice kind="err">{computed.buildError}</Notice>}
              {!printerId && <Notice>{t('plot.noPrinter')} <a href="#/printers">{t('nav.printers')}</a></Notice>}
              {printerId && !printer && (failedPrinter === printerId
                ? <Notice kind="err">{t('plot.printerError')}</Notice>
                : <Notice>{t('common.loading')}</Notice>)}
              {computed.safety?.ok && <Notice kind="ok">{t('plot.safetyOk')}</Notice>}
              {computed.safety?.issues.map((i, k) => (
                <Notice key={k} kind={i.severity === 'error' ? 'err' : 'warn'}>
                  {safetyMessage(t, lang, i)}
                  {i.count ? ` (×${i.count})` : ''}
                </Notice>
              ))}
              {warningSummary.length > 0 && (
                <>
                  <h2>{t('plot.warnings')}</h2>
                  {warningSummary.map((w) => (
                    <Notice key={w} kind="warn">
                      {w}
                    </Notice>
                  ))}
                </>
              )}
              {signatures.length > 0 && <Notice kind="warn">{t('sig.docContains', { list: signatures.map((s) => t('sig.onPage', { name: s.name, page: s.page })).join(', ') })}</Notice>}
              {!boundary&&!alignment&&doc.pages.length > 1 && (
                <Seg
                  label={t('plot.scope')}
                  value={scope}
                  onChange={setScope}
                  options={[
                    { value: 'page', label: t('plot.scopePage') },
                    { value: 'all', label: t('plot.scopeAll', { n: doc.pages.length }) },
                  ]}
                />
              )}
              <div className="btn-row">
                <button className="btn" onClick={() => run('svg')} disabled={!all && !computed.pathCount} data-testid="export-svg">
                  <Download size={15} /> {t('plot.exportSvg')}
                </button>
                <button className="btn" onClick={() => run('pdf')} disabled={!all && !computed.pathCount} data-testid="export-pdf">
                  <Download size={15} /> {t('plot.exportPdf')}
                </button>
                <button className="btn" disabled={!printer || !calib?.dryRunReady || (!all && (!canDryRun || !remaining))} onClick={() => run('dryrun')} title={t('plot.dryRunHint')} data-testid="export-dryrun">
                  <Download size={15} /> {t('plot.exportDryRun')}
                </button>
                <button className="btn primary" disabled={boundary||!printer || !calib?.ready || (!all && (!canPlot || !remaining))} onClick={() => run('gcode')} data-testid="export-gcode">
                  <Download size={15} /> {t('plot.exportGcode')}
                </button>
              </div>
              {all && (
                <Seg
                  label={t('plot.sheets')}
                  value={sheetFile}
                  onChange={setSheetFile}
                  options={[
                    { value: 'one', label: t('plot.sheetsOne') },
                    { value: 'zip', label: t('plot.sheetsZip') },
                  ]}
                />
              )}
              <p className="faint" style={{ fontSize: 12 }}>
                {all ? `${t('plot.batchHint')} ${t(sheetFile === 'one' ? 'plot.sheetsOneHint' : 'plot.sheetsZipHint')} ` : ''}
                {all && resume ? `${t('plot.resumePages')} ` : ''}
                {t('plot.pdfHint')} {t('plot.dryRunHint')}
              </p>
            </div>
            {printer && (
              <PrinterSend key={JSON.stringify([printer.id,alignment,boundary,mode,[...choices],excluded,pageIndex,scope,resume,startAt,paperId,optimize])}
                printer={printer}
                prepare={gcodeFile}
                canPlot={!boundary&&!!calib?.ready && (all || (canPlot && remaining > 0))}
                canDryRun={!!calib?.dryRunReady && (all || (canDryRun && remaining > 0))}
                describeError={failure}
                onContinue={continueFrom}
              />
            )}
          </div>
          <Simulator sim={computed.sim} page={page} showTravel={showTravel} pens={computed.pens} done={computed.done} onContinue={resume ? setStartAt : undefined} />
        </div>
      </div>
    </div>
  );
}

function summarizeWarnings(ws: GeometryWarning[], t: ReturnType<typeof useT>): string[] {
  const chars = { 'missing-glyphs': new Set<string>(), 'fallback-font': new Set<string>(), 'composed-glyphs': new Set<string>() };
  const out = new Set<string>();
  for (const w of ws) {
    if (w.code === 'missing-glyphs' || w.code === 'fallback-font' || w.code === 'composed-glyphs') {
      for (const ch of (w.detail ?? '').split(' ')) if (ch) chars[w.code].add(ch);
    }
    else if (w.code === 'missing-style') out.add(t('plot.w.missingStyle'));
    else if (w.code === 'image-not-plotted') out.add(t('plot.w.image'));
    else if (w.code === 'text-overflow') out.add(t('plot.w.overflow'));
    else if (w.code === 'invalid-path') out.add(t('plot.w.invalidPath', { detail: w.detail ?? '' }));
  }
  const list = (s: Set<string>) => [...s].join(' ');
  if (chars['missing-glyphs'].size) out.add(t('plot.w.missing', { chars: list(chars['missing-glyphs']) }));
  if (chars['fallback-font'].size) out.add(t('plot.w.fallback', { chars: list(chars['fallback-font']) }));
  if (chars['composed-glyphs'].size) out.add(t('plot.w.composed', { chars: list(chars['composed-glyphs']) }));
  return [...out];
}

function Stat({ k, v }: { k: string; v: string }) {
  return (
    <div className="stat">
      <div className="v">{v}</div>
      <div className="k">{k}</div>
    </div>
  );
}

const SPEEDS = [1, 4, 16, 64];

function Simulator({
  sim,
  page,
  showTravel,
  pens,
  done = [],
  onContinue,
}: {
  sim: Simulation | null;
  page: { width: number; height: number };
  showTravel: boolean;
  pens: InkDocument['pens'];
  /** Strokes already on paper (continuing an interrupted plot), drawn pale. */
  done?: readonly PlotPath[];
  /** Offers to continue from the first stroke the playhead has not finished. */
  onContinue?: (path: number) => void;
}) {
  const t = useT();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const total = sim?.stats.estimatedSeconds ?? 0;
  const [time, setTime] = useState(Infinity);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(16);
  const [size, setSize] = useState({ w: 600, h: 600 });
  const shown = Math.min(time, total);

  // Reset playback when the simulation changes (derived-state pattern, no effect needed).
  const [simSeen, setSimSeen] = useState(sim);
  if (sim !== simSeen) {
    setSimSeen(sim);
    setTime(Infinity);
    setPlaying(false);
  }

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    const step = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      setTime((x) => {
        const base = Number.isFinite(x) && x < total ? x : 0;
        const next = base + dt * speed;
        if (next >= total) {
          setPlaying(false);
          return total;
        }
        return next;
      });
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, speed, total]);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.round(size.w * dpr);
    c.height = Math.round(size.h * dpr);
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.w, size.h);
    const pad = 16;
    const k = Math.min((size.w - pad * 2) / page.width, (size.h - pad * 2) / page.height);
    const ox = (size.w - page.width * k) / 2;
    const oy = (size.h - page.height * k) / 2;
    ctx.fillStyle = getComputedStyle(c).getPropertyValue('--paper') || '#fff';
    ctx.shadowColor = 'rgba(0,0,0,0.15)';
    ctx.shadowBlur = 8;
    ctx.fillRect(ox, oy, page.width * k, page.height * k);
    ctx.shadowBlur = 0;
    if (!sim) return;
    const penColor = new Map(pens.map((p) => [p.id, p.color]));
    const penWidth = new Map(pens.map((p) => [p.id, p.width]));
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.globalAlpha = 0.25;
    for (const path of done) {
      if (path.points.length === 0) continue;
      ctx.strokeStyle = penColor.get(path.penId) ?? '#1f2937';
      ctx.lineWidth = Math.max(0.6, (penWidth.get(path.penId) ?? 0.4) * k);
      ctx.beginPath();
      path.points.forEach(([x, y], i) => (i ? ctx.lineTo(ox + x * k, oy + y * k) : ctx.moveTo(ox + x * k, oy + y * k)));
      if (path.points.length === 1) ctx.lineTo(ox + path.points[0]![0] * k + 0.01, oy + path.points[0]![1] * k);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    let cur: [number, number] | null = null;
    for (const s of sim.timeline) {
      if (s.t0 > shown) break;
      const frac = s.t1 > s.t0 ? Math.min(1, (shown - s.t0) / (s.t1 - s.t0)) : 1;
      const to: [number, number] = [s.from[0] + (s.to[0] - s.from[0]) * frac, s.from[1] + (s.to[1] - s.from[1]) * frac];
      if (s.kind === 'draw') {
        ctx.strokeStyle = penColor.get(s.penId) ?? '#1f2937';
        ctx.lineWidth = Math.max(0.6, (penWidth.get(s.penId) ?? 0.4) * k);
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.moveTo(ox + s.from[0] * k, oy + s.from[1] * k);
        ctx.lineTo(ox + to[0] * k, oy + to[1] * k);
        ctx.stroke();
      } else if (s.kind === 'travel' && showTravel) {
        ctx.strokeStyle = 'rgba(224, 86, 91, 0.55)';
        ctx.lineWidth = 0.8;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(ox + s.from[0] * k, oy + s.from[1] * k);
        ctx.lineTo(ox + to[0] * k, oy + to[1] * k);
        ctx.stroke();
      }
      cur = to;
    }
    ctx.setLineDash([]);
    if (cur && Number.isFinite(time) && shown < total) {
      ctx.fillStyle = '#2f6bff';
      ctx.beginPath();
      ctx.arc(ox + cur[0] * k, oy + cur[1] * k, 4, 0, Math.PI * 2);
      ctx.fill();
    }
  }, [sim, shown, size, page, showTravel, pens, time, total, done]);

  /** The first stroke not finished at the playhead: where a plot stopped there would continue. */
  const unfinished = useMemo(() => {
    if (!sim || !onContinue || !Number.isFinite(time) || shown >= total) return null;
    for (let i = Math.max(0, segmentAt(sim.timeline, shown)); i < sim.timeline.length; i++) {
      const s = sim.timeline[i]!;
      if (s.kind === 'draw' && s.t1 > shown) return s.path;
    }
    return null;
  }, [sim, onContinue, time, shown, total]);

  return (
    <div className="card section" style={{ padding: 12 }}>
      <div ref={wrapRef} className="plot-stage" style={{ height: 'min(72vh, 820px)' }}>
        <canvas ref={canvasRef} style={{ width: size.w, height: size.h }} role="img" aria-label={t('plot.simulation')} />
      </div>
      <div className="timeline">
        <button className="icon-btn" aria-label={playing ? t('plot.pause') : t('plot.play')} title={playing ? t('plot.pause') : t('plot.play')} disabled={!total} onClick={() => setPlaying((p) => !p)}>
          {playing ? <Pause size={17} /> : <Play size={17} />}
        </button>
        <button
          className="icon-btn"
          aria-label={t('plot.restart')}
          title={t('plot.restart')}
          disabled={!total}
          onClick={() => {
            setTime(0);
            setPlaying(true);
          }}
        >
          <RotateCcw size={16} />
        </button>
        <input
          type="range"
          min={0}
          max={total || 1}
          step={Math.max(total / 2000, 0.01)}
          value={shown}
          aria-label={t('plot.timeline')}
          onChange={(e) => {
            setPlaying(false);
            setTime(Number(e.currentTarget.value));
          }}
        />
        <span className="mono" style={{ minWidth: 96, textAlign: 'right' }}>
          {formatDuration(shown)} / {formatDuration(total)}
        </span>
        <select className="input small" style={{ width: 72 }} value={speed} onChange={(e) => setSpeed(Number(e.currentTarget.value))} aria-label={t('plot.speed')} title={t('plot.speed')}>
          {SPEEDS.map((s) => (
            <option key={s} value={s}>
              {s}×
            </option>
          ))}
        </select>
      </div>
      {onContinue && (
        <div className="btn-row" style={{ marginTop: 8 }}>
          <button className="btn" disabled={unfinished === null} onClick={() => unfinished !== null && onContinue(unfinished)} data-testid="continue-here">
            {t('plot.resumeHere', { n: unfinished === null ? '…' : unfinished + 1 })}
          </button>
        </div>
      )}
    </div>
  );
}
