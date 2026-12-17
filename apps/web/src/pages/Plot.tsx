// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Pause, Play, RotateCcw, Waypoints } from 'lucide-react';
import {
  buildProgram,
  calibrationStatus,
  CalibrationRequiredError,
  checkProgramSafety,
  documentSignatures,
  exportGcode,
  exportPlotPdf,
  exportPlotSvg,
  pageFileName,
  plotPage,
  SafetyError,
  zipFiles,
  simulate,
  type GeometryWarning,
  type InkDocument,
  type PagePlot,
  type PlotProgram,
  type PrinterProfile,
  type SafetyReport,
  type Simulation,
} from '@inkplot/core';
import { api, downloadBlob, safeFilename } from '../api';
import { formatDuration, formatNumber, useLang, useT } from '../i18n';
import { navigate, useApp } from '../store';
import { calibrationTodo, safetyMessage } from '../messages';
import { Empty, errorMessage, Notice, Seg, useToast } from '../ui';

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
}

type ExportKind = 'svg' | 'pdf' | 'dryrun' | 'gcode';

export function PlotPage({ id }: { id?: string }) {
  const t = useT();
  const lang = useLang();
  const app = useApp();
  const toast = useToast();
  const docId = id ?? app.lastDocumentId ?? app.documents[0]?.id;
  const [doc, setDoc] = useState<InkDocument | null>(null);
  const [pageIndex, setPageIndex] = useState(0);
  const [printerId, setPrinterId] = useState<string>(app.settings.defaultPrinterId ?? '');
  const [printer, setPrinter] = useState<PrinterProfile | null>(null);
  const [optimize, setOptimize] = useState(true);
  const [showTravel, setShowTravel] = useState(true);
  const [scope, setScope] = useState<'page' | 'all'>('page');
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (!docId) return;
    setDoc(null);
    setPageIndex(0);
    api.documents
      .get(docId)
      .then(setDoc)
      .catch((e) => setLoadError(errorMessage(e)));
  }, [docId]);

  useEffect(() => {
    if (!printerId) {
      setPrinter(null);
      return;
    }
    api.printers
      .get(printerId)
      .then(setPrinter)
      .catch(() => setPrinter(null));
  }, [printerId]);

  const calib = useMemo(() => (printer ? calibrationStatus(printer) : null), [printer]);

  const computed = useMemo<Computed | null>(() => {
    if (!doc || !doc.pages[pageIndex]) return null;
    const plot = plotPage(doc, pageIndex, app.resolver, { optimize });
    const paths = plot.paths;
    const page = doc.pages[pageIndex]!;
    let program: PlotProgram | null = null;
    let buildError: string | null = null;
    let safety: SafetyReport | null = null;
    try {
      // With a printer that has placement data the program is in machine coordinates (exactly what is exported);
      // otherwise a page-coordinate preview program is used for the simulation only.
      const usable = printer && calib && !calib.missingValues.includes('paper.origin') && !calib.missingValues.includes('pen.offset') && !calib.missingValues.includes('pen.zUp');
      program = buildProgram(paths, plot.pens, usable ? printer : null, { preview: !usable, dryRun: !!usable && calib.missingValues.includes('pen.zDown') });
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
    };
  }, [doc, pageIndex, optimize, printer, calib, app.resolver]);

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
  const pageLabel = page.name ?? t('editor.page', { n: pageIndex + 1 });
  const base = safeFilename(`${doc.name}-${pageIndex + 1}`);

  const failure = (e: unknown) =>
    e instanceof CalibrationRequiredError
      ? `${t('printers.incomplete')}: ${calibrationTodo({ missingSteps: [], missingValues: e.missing }, t).join(' · ')}`
      : e instanceof SafetyError
        ? t('plot.exportBlocked', { issues: e.report.issues.filter((i) => i.severity === 'error').map((i) => safetyMessage(t, lang, i)).join('; ') })
        : errorMessage(e);

  /** G-code for one page; throws SafetyError / CalibrationRequiredError like the single export. */
  const gcodeFor = (plot: Pick<PagePlot, 'paths' | 'pens'>, index: number, dryRun: boolean) => {
    const pg = doc.pages[index]!;
    const program = buildProgram(plot.paths, plot.pens, printer!, { dryRun });
    return exportGcode(program, printer!, { page: pg }, { documentName: doc.name, pageLabel: pg.name ?? t('editor.page', { n: index + 1 }) });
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
    const plots = doc.pages.map((_, i) => plotPage(doc, i, app.resolver, { optimize }));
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
    if (kind !== 'svg' && !printer) return;
    const used = plots.filter((p) => p.paths.length);
    const files: { name: string; data: string }[] = [];
    for (const plot of used) {
      const label = doc.pages[plot.index]!.name ?? t('editor.page', { n: plot.index + 1 });
      try {
        files.push(
          kind === 'svg'
            ? { name: pageFileName(name, plot.index, doc.pages.length, 'svg'), data: exportPlotSvg(plot.paths, plot.pens, doc.pages[plot.index]!, `${doc.name} – ${label}`) }
            : { name: pageFileName(`${name}${kind === 'dryrun' ? '-dryrun' : ''}`, plot.index, doc.pages.length, 'gcode'), data: gcodeFor(plot, plot.index, kind === 'dryrun') },
        );
      } catch (e) {
        toast(t('plot.pageFailed', { page: label, message: failure(e) }), 'err');
        return;
      }
    }
    const file = `${name}${kind === 'dryrun' ? '-dryrun' : ''}-${kind === 'svg' ? 'svg' : 'gcode'}.zip`;
    downloadBlob(zipFiles(files), file, 'application/zip');
    toast(t('plot.exportedPages', { file, n: files.length }));
    const empty = plots.filter((p) => !p.paths.length).map((p) => doc.pages[p.index]!.name ?? t('editor.page', { n: p.index + 1 }));
    if (empty.length) toast(t('plot.emptyLeftOut', { pages: empty.join(', ') }));
  };

  const run = (kind: ExportKind) => (scope === 'all' && doc.pages.length > 1 ? exportAll(kind) : exportPage(kind));
  const all = scope === 'all' && doc.pages.length > 1;

  const errors = computed.safety?.issues.filter((i) => i.severity === 'error') ?? [];
  const canPlot = !!printer && !!calib?.ready && errors.length === 0 && !computed.buildError;
  const canDryRun = !!printer && !!calib?.dryRunReady && !computed.buildError && errors.every((e) => e.code !== 'machine-bounds' && e.code !== 'paper-bounds' && e.code !== 'park-bounds');
  const warningSummary = summarizeWarnings(computed.warnings, t);

  return (
    <div className="page-scroll">
      <div className="page-inner">
        <header className="page-header">
          <div>
            <h1>{t('plot.title')}</h1>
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
                <select className="input" value={pageIndex} onChange={(e) => setPageIndex(Number(e.currentTarget.value))}>
                  {doc.pages.map((p, i) => (
                    <option key={p.id} value={i}>
                      {p.name ?? t('editor.page', { n: i + 1 })}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>{t('plot.printer')}</span>
                <select className="input" value={printerId} onChange={(e) => setPrinterId(e.currentTarget.value)}>
                  <option value="">{t('plot.previewOnly')}</option>
                  {app.printers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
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
              <h3>{t('plot.safety')}</h3>
              {computed.buildError && <Notice kind="err">{computed.buildError}</Notice>}
              {!printer && <Notice>{t('plot.noPrinter')}</Notice>}
              {computed.safety?.ok && <Notice kind="ok">{t('plot.safetyOk')}</Notice>}
              {computed.safety?.issues.map((i, k) => (
                <Notice key={k} kind={i.severity === 'error' ? 'err' : 'warn'}>
                  {safetyMessage(t, lang, i)}
                  {i.count ? ` (×${i.count})` : ''}
                </Notice>
              ))}
              {warningSummary.length > 0 && (
                <>
                  <h3>{t('plot.warnings')}</h3>
                  {warningSummary.map((w) => (
                    <Notice key={w} kind="warn">
                      {w}
                    </Notice>
                  ))}
                </>
              )}
              {signatures.length > 0 && <Notice kind="warn">{t('sig.docContains', { list: signatures.map((s) => t('sig.onPage', { name: s.name, page: s.page })).join(', ') })}</Notice>}
              {doc.pages.length > 1 && (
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
                <button className="btn" disabled={!printer || !calib?.dryRunReady || (!all && (!canDryRun || !computed.pathCount))} onClick={() => run('dryrun')} title={t('plot.dryRunHint')} data-testid="export-dryrun">
                  <Download size={15} /> {t('plot.exportDryRun')}
                </button>
                <button className="btn primary" disabled={!printer || !calib?.ready || (!all && (!canPlot || !computed.pathCount))} onClick={() => run('gcode')} data-testid="export-gcode">
                  <Download size={15} /> {t('plot.exportGcode')}
                </button>
              </div>
              <p className="faint" style={{ fontSize: 12 }}>
                {all ? `${t('plot.batchHint')} ` : ''}
                {t('plot.pdfHint')} {t('plot.dryRunHint')}
              </p>
            </div>
          </div>
          <Simulator sim={computed.sim} page={page} showTravel={showTravel} pens={doc.pens} />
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

function Simulator({ sim, page, showTravel, pens }: { sim: Simulation | null; page: { width: number; height: number }; showTravel: boolean; pens: InkDocument['pens'] }) {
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
  }, [sim, shown, size, page, showTravel, pens, time, total]);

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
    </div>
  );
}
