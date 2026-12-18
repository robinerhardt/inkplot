// SPDX-License-Identifier: AGPL-3.0-only
// A locked reference/drawing layer and an independent editable text layer per PDF page.
import { collectPlotPaths, createDocument, createLayer, createPage, identityTransform, importSvg, newId, DEFAULT_FONT_ID, type FontRef, type DocObject, type FillStrategy, type InkDocument, type Layer, type Page, type Pen, type PdfVectorReport } from '@inkplot/core';
import { useEffect, useRef, useState } from 'react';
import { grayscale, TraceDialog, type TraceImage } from './TraceDialog';
import { ImportSamples, type SampleInput } from './ImportSamples';
import { navigate, useApp } from '../store';
import { FontSelect } from '../editor/Inspector';
import { extractPdfText, MAX_PDF_TEXT, asTextObjects, type PdfText } from '../pdfText';
import { useT } from '../i18n';
import { defaultNamesFor } from '../messages';
import { openPdf, pageSizeMm, pageVectors, pdfErrorKind, renderCanvas, renderPage, renderThumb, type OpenPdf } from '../pdf';
import { Dialog, errorMessage, Notice, Seg } from '../ui';
import type { ImportTarget } from './ImportDialog';

/** Pages offered at once; more would make documents too large to save anyway. */
export const MAX_PDF_PAGES = 50;
/** Picture data one import may add (the server accepts 64 MB per document by default). */
const MAX_PICTURE_BYTES = 40 * 1024 * 1024;

type Mode = 'reference' | 'lines' | 'both' | 'editable';
type Vectors = { svg: string; report: PdfVectorReport };
interface PageInfo {
  index: number;
  width: number;
  height: number;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const sum = (vs: Vectors[], k: keyof Omit<PdfVectorReport, 'clipped' | 'truncated'>) => vs.reduce((n, v) => n + v.report[k], 0);

export function PdfImport({ bytes, name, target, onClose, onNewDocument, busy }: { bytes: Uint8Array; name: string; target?: ImportTarget; onClose: () => void; onNewDocument: (d: InkDocument) => void; busy: boolean }) {
  const t = useT();
  const app = useApp();
  const [font, setFont] = useState<FontRef>(target?.defaultFont ?? { kind: 'single-line', fontId: DEFAULT_FONT_ID });
  const [keepImage, setKeepImage] = useState(false);
  const [keepLines, setKeepLines] = useState(false);
  const [extracted, setExtracted] = useState<Record<number, PdfText>>({});
  const [textError, setTextError] = useState('');
  const [scan, setScan] = useState<TraceImage | null>(null);
  const [samples, setSamples] = useState<SampleInput | null>(null);
  const [pdf, setPdf] = useState<OpenPdf | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  const [error, setError] = useState<string | null>(null);
  const [pages, setPages] = useState<PageInfo[]>([]);
  const [thumbs, setThumbs] = useState<Record<number, string>>({});
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [mode, setMode] = useState<Mode>('reference');
  const [fill, setFill] = useState<FillStrategy>('outline');
  const [vectors, setVectors] = useState<Record<number, Vectors>>({});
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Open the file, read the page sizes, then draw the previews one by one.
  useEffect(() => {
    let alive = true;
    let opened: OpenPdf | null = null;
    (async () => {
      try {
        const o = await openPdf(bytes);
        opened = o;
        if (!alive) return void o.doc.loadingTask.destroy();
        const infos: PageInfo[] = [];
        for (let i = 0; i < Math.min(o.doc.numPages, MAX_PDF_PAGES); i++) {
          const page = await o.doc.getPage(i + 1);
          infos.push({ index: i, ...pageSizeMm(page) });
        }
        if (!alive) return;
        setPdf(o);
        setPages(infos);
        setSelected(new Set(infos.map((p) => p.index)));
        for (const p of infos) {
          const page = await o.doc.getPage(p.index + 1);
          const thumb = await renderThumb(page);
          page.cleanup();
          if (!alive) return;
          setThumbs((m) => ({ ...m, [p.index]: thumb }));
        }
      } catch (e) {
        if (alive) setFailure(e ?? new Error('PDF'));
      }
    })();
    return () => {
      alive = false;
      void opened?.doc.loadingTask.destroy();
    };
  }, [bytes]);
  const failureKind = failure ? pdfErrorKind(failure) : null;
  const failureText = failure ? (failureKind === 'password' ? t('import.pdf.password') : failureKind === 'invalid' ? t('import.pdf.invalid') : errorMessage(failure)) : null;

  // The drawing of the selected pages, for the summary (and reused on import).
  const editable = mode === 'editable';
  const wantLines = editable ? keepLines : mode !== 'reference';
  const wantImage = editable ? keepImage : mode !== 'lines';
  useEffect(() => {
    if (!pdf || !editable) return;
    let cancelled = false;
    void (async () => {
      let remaining = MAX_PDF_TEXT;
      for (const index of [...selected].sort((a, b) => a - b)) {
        const page = await pdf.doc.getPage(index + 1);
        if (cancelled) return;
        const data = await extractPdfText(page, remaining);
        page.cleanup();
        if (cancelled) return;
        if (!data) return setTextError(t('import.pdf.limit'));
        remaining -= data.body.length;
        setExtracted(prev => ({ ...prev, [index]: data }));
      }
    })().catch(() => { if (!cancelled) setTextError(t('import.pdf.failedText')); });
    return () => { cancelled = true; };
  }, [pdf, editable, selected, t]);
  useEffect(() => {
    if (!pdf || !wantLines) return;
    let cancelled = false;
    (async () => {
      for (const index of [...selected].sort((a, b) => a - b)) {
        if (cancelled) return;
        if (vectors[index]) continue;
        try {
          const page = await pdf.doc.getPage(index + 1);
          const v = await pageVectors(pdf.lib, pdf.doc, page);
          page.cleanup();
          if (cancelled) return;
          setVectors((m) => ({ ...m, [index]: v }));
        } catch (e) {
          if (!cancelled) setError(errorMessage(e));
          return;
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pdf, wantLines, selected, vectors]);

  const chosen = [...selected].sort((a, b) => a - b);
  const analysed = chosen.map((i) => vectors[i]).filter((v): v is Vectors => !!v);
  const reading = editable && chosen.some(i => !extracted[i]);
  const analysing = (wantLines && analysed.length < chosen.length) || reading;
  const body = chosen.map(i => extracted[i]?.body ?? '').join('\n\n');
  const anyText = !!body.trim();
  const current = target?.doc.pages[target.pageIndex];
  const single = chosen.length === 1 ? pages.find((p) => p.index === chosen[0]) : undefined;
  const sizeDiffers = !!(current && single && (Math.abs(current.width - single.width) > 1 || Math.abs(current.height - single.height) > 1));

  /** The PDF content of one page: the picture and/or the lines, at true size from the top left. */
  const contentOf = async (index: number, pens: Pen[]): Promise<{ objects: DocObject[]; pens: Pen[]; bytes: number }> => {
    const page = await pdf!.doc.getPage(index + 1);
    try {
      const objects: DocObject[] = [];
      let size = 0;
      if (wantImage) {
        const img = await renderPage(page);
        size = img.href.length;
        objects.push({ id: newId('img'), type: 'image', name: `${name} ${index + 1}`, href: img.href, width: img.width, height: img.height, transform: identityTransform(0, 0), plot: false });
      }
      if (wantLines) {
        const v = vectors[index] ?? (await pageVectors(pdf!.lib, pdf!.doc, page));
        if (v.report.paths > 0) {
          const r = importSvg(v.svg, { fillStrategy: fill, pens, name: `${name} ${index + 1}`, names: defaultNamesFor(t) });
          pens = r.pens;
          objects.push({ ...r.group, transform: identityTransform(0, 0) });
        }
      }
      return { objects, pens, bytes: size };
    } finally {
      page.cleanup();
    }
  };

  const pdfLayer = (objects: DocObject[], index: number): Layer => ({ ...createLayer(t('import.pdf.layer', { name: chosen.length > 1 ? `${name} ${index + 1}` : name })), locked: true, objects });

  /** Convert the chosen pages; null (with a message) when the pictures would be too large. */
  const convert = async (basePens: Pen[]): Promise<{ layers: Layer[][]; pens: Pen[] } | null> => {
    let pens = basePens;
    let total = 0;
    const layers: Layer[][] = [];
    for (const [n, index] of chosen.entries()) {
      setProgress({ done: n + 1, total: chosen.length });
      const c = await contentOf(index, pens);
      pens = c.pens;
      total += c.bytes;
      if (total > MAX_PICTURE_BYTES || c.bytes > 30_000_000) {
        setError(t('import.pdf.tooLarge', { mb: Math.round((c.bytes > 30_000_000 ? 30_000_000 : MAX_PICTURE_BYTES) / 1024 / 1024) }));
        return null;
      }
      const stack = c.objects.length ? [pdfLayer(c.objects, index)] : [];
      if (editable) {
        const layer = createLayer(t('import.pdf.editable'));
        layer.objects = asTextObjects(extracted[index]!, font);
        stack.push(layer);
      }
      layers.push(stack);
    }
    return { layers, pens };
  };

  const pagesFrom = (layers: Layer[][]): Page[] =>
    layers.map((layer, n) => {
      const info = pages.find((p) => p.index === chosen[n])!;
      const page = createPage(round2(info.width), round2(info.height));
      page.layers = editable ? layer : [...layer, createLayer(t('editor.layerName', { n: 2 }))];
      return page;
    });

  const run = async (action: (r: { layers: Layer[][]; pens: Pen[] }) => void, basePens: Pen[]) => {
    setError(null);
    try {
      const r = await convert(basePens);
      if (r && mounted.current) action(r);
    } catch (e) {
      if (mounted.current) setError(errorMessage(e));
    } finally {
      if (mounted.current) setProgress(null);
    }
  };

  const working = busy || !!progress;
  const nothing = !chosen.length || (!wantImage && !(editable && anyText) && (!wantLines || analysed.every(v => !v.report.paths)));
  const newPens = (pens: Pen[]) => pens.filter((p) => !target!.doc.pens.some((x) => x.id === p.id));
  const report = analysed.length && !analysing ? analysed : [];
  const shapes = sum(report, 'paths');
  const text = sum(report, 'text');
  const images = sum(report, 'images');
  const other = sum(report, 'other');
  const white = sum(report, 'white');

  const assign = () => {
    if (!single || !vectors[single.index]) return;
    if (vectors[single.index]!.report.segments > 50_000) return setError(t('import.smaller'));
    try {
      const doc = createDocument(name, single.width, single.height);
      const result = importSvg(vectors[single.index]!.svg, { fillStrategy: 'ignore', pens: doc.pens, names: defaultNamesFor(t) });
      doc.pens = result.pens;
      doc.pages[0]!.layers[0]!.objects = [{ ...result.group, transform: identityTransform() }];
      const lines = collectPlotPaths(doc, 0, app.resolver, { simplifyTolerance: 0 }).paths.map(p => p.points);
      if (!lines.length) return setError(t('import.noInk'));
      setError(null);
      setSamples({ source: 'pdf', lines });
    } catch (e) { setError(errorMessage(e)); }
  };
  const tracePage = async () => {
    if (!single || !pdf) return;
    setProgress({ done: 1, total: 1 });
    try {
      const page = await pdf.doc.getPage(single.index + 1);
      const canvas = await renderCanvas(page);
      try {
        if (mounted.current) setScan({ href: canvas.toDataURL('image/png'), pixels: grayscale(canvas), paper: single });
      } finally {
        canvas.width = canvas.height = 0;
        page.cleanup();
      }
    } catch (e) { setError(errorMessage(e)); }
    finally { setProgress(null); }
  };
  if (scan) return <TraceDialog image={scan} name={name} onBack={() => setScan(null)} onNewDocument={onNewDocument} busy={busy} onClose={onClose} />;
  if (samples) return <ImportSamples input={samples} onClose={() => setSamples(null)} />;
  return (
    <Dialog
      title={`${t('import.title')}: PDF`}
      onClose={onClose}
      wide
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          {pdf && target && (
            <button
              className="btn"
              disabled={!single || nothing || analysing || working}
              title={single ? undefined : t('import.pdf.oneForCurrent')}
              data-testid="pdf-into-page"
              onClick={() => void run((r) => (target.addLayersBelow(r.layers[0]!, newPens(r.pens)), onClose()), target.doc.pens)}
            >
              {t('import.pdf.underCurrent')}
            </button>
          )}
          {pdf && target && (
            <button className="btn" disabled={nothing || analysing || working} data-testid="pdf-add-pages" onClick={() => void run((r) => (target.addPages(pagesFrom(r.layers), newPens(r.pens)), onClose()), target.doc.pens)}>
              {t('import.pdf.addPages', { n: chosen.length })}
            </button>
          )}
          {pdf && editable && (
            <button className="btn" data-testid="pdf-letter" disabled={reading || !anyText || working} onClick={() => {
              app.setLetterDraft({ name, body, font, vertical: chosen.some(i => extracted[i]?.lines.length) && chosen.every(i => extracted[i]!.lines.every(line => line.vertical)) });
              onClose();
              navigate({ name: 'letter' });
            }}>{t('import.pdf.toLetter')}</button>
          )}
          {pdf && (
            <button
              className="btn primary"
              disabled={nothing || analysing || working}
              data-testid="pdf-new-document"
              onClick={() => {
                const doc = createDocument(name, undefined, undefined, defaultNamesFor(t));
                void run((r) => {
                  doc.pens = r.pens;
                  doc.pages = pagesFrom(r.layers);
                  onNewDocument(doc);
                }, doc.pens);
              }}
            >
              {t('import.asNewDocument')}
            </button>
          )}
        </>
      }
    >
      {(failureText ?? error) && <Notice kind="err">{failureText ?? error}</Notice>}
      {!pdf && !failure && <p className="muted">{t('import.pdf.loading')}</p>}
      {pdf && (
        <>
          <div className="field pdf-modes">
            <span>{t('import.pdf.as')}</span>
            <Seg
              label={t('import.pdf.as')}
              value={mode}
              disabled={working}
              onChange={m => { setError(null); setTextError(''); setExtracted({}); setMode(m); }}
              options={[
                { value: 'editable', label: t('import.pdf.editable') },
                { value: 'reference', label: t('import.pdf.reference') },
                { value: 'lines', label: t('import.pdf.lines') },
                { value: 'both', label: t('import.pdf.both') },
              ]}
            />
          </div>
          <p className="muted" style={{ marginTop: -4 }}>
            {t(`import.pdf.${mode}Hint`)}
          </p>
          {mode === 'reference' && <div className="btn-row">
            <button className="btn" data-testid="trace" disabled={!single || working} onClick={() => void tracePage()}>{t('import.trace')}</button>
            {!single && <span className="hint">{t('import.onePage')}</span>}
          </div>}
          {editable && (
            <>
              <div className="btn-row">
                <label className="field">{t('editor.font')}<FontSelect value={font} profiles={app.profiles} disabled={working} onChange={setFont} /></label>
                <label><input type="checkbox" disabled={working} checked={keepImage} onChange={e => setKeepImage(e.target.checked)} /> {t('import.pdf.reference')}</label>
                <label><input type="checkbox" disabled={working} checked={keepLines} onChange={e => setKeepLines(e.target.checked)} /> {t('import.pdf.lines')}</label>
              </div>
              {textError ? <Notice kind="err">{textError}</Notice> : reading && <p role="status">{t('import.pdf.loading')}</p>}
              {chosen.map(i => {
                const data = extracted[i];
                if (!data) return null;
                const label = t('common.page') + ' ' + (i + 1);
                return <div key={i}>
                  {data.uncertain && <Notice kind="warn">{label} · {t('import.pdf.uncertain')}</Notice>}
                  {data.body ? <label className="field">{label}
                    <textarea data-testid="pdf-text" className="input" readOnly rows={3} value={data.body} />
                  </label> : <Notice kind="warn">{label} · {t('import.pdf.noText')}</Notice>}
                </div>;
              })}
            </>
          )}
          {wantLines && (
            <div className="field">
              <span>{t('import.svg.fill')}</span>
              <Seg
                label={t('import.svg.fill')}
                value={fill}
                onChange={setFill}
                options={[
                  { value: 'outline', label: t('import.svg.fill.outline') },
                  { value: 'hatch', label: t('import.svg.fill.hatch') },
                  { value: 'ignore', label: t('import.svg.fill.ignore') },
                ]}
              />
            </div>
          )}
          {wantLines && analysed.length < chosen.length && <p className="muted">{t('import.pdf.analysing', { done: analysed.length, total: chosen.length })}</p>}
          {wantLines && report.length > 0 && (
            <div data-testid="pdf-report">
              {shapes > 0 && <div className="btn-row">
                <button className="btn" disabled={!single || working} data-testid="import-samples" onClick={assign}>{t('editor.addToProfile')}</button>
                <span className="hint">{t('import.onePage')}</span>
              </div>}
              {shapes > 0 ? <Notice kind="ok">{t('import.pdf.shapes', { n: shapes })}</Notice> : <Notice kind="warn">{t('import.pdf.noLines')}</Notice>}
              {!editable && text > 0 && <Notice kind="warn">{t(mode === 'both' ? 'import.pdf.textInPicture' : 'import.pdf.text', { n: text })}</Notice>}
              {images > 0 && <Notice>{t(wantImage ? 'import.pdf.imagesInPicture' : 'import.pdf.images', { n: images })}</Notice>}
              {other > 0 && <Notice>{t('import.pdf.other', { n: other })}</Notice>}
              {white > 0 && <Notice>{t('import.pdf.white', { n: white })}</Notice>}
              {report.some((v) => v.report.clipped) && <Notice kind="warn">{t('import.pdf.clipped')}</Notice>}
              {report.some((v) => v.report.truncated) && <Notice kind="warn">{t('import.pdf.truncated')}</Notice>}
            </div>
          )}
          {sizeDiffers && single && current && (
            <Notice>{t('import.pdf.sizeDiffers', { w: single.width.toFixed(1), h: single.height.toFixed(1), pw: current.width.toFixed(1), ph: current.height.toFixed(1) })}</Notice>
          )}
          {pdf.doc.numPages > MAX_PDF_PAGES && <Notice kind="warn">{t('import.pdf.morePages', { n: pdf.doc.numPages, max: MAX_PDF_PAGES })}</Notice>}
          {progress && (
            <p className="muted" role="status">
              {t('import.pdf.progress', progress)}
            </p>
          )}
          <div className="btn-row">
            <span className="field-label">{t('import.gn.pages')}</span>
            {pages.length > 1 && <button className="btn small" disabled={working} onClick={() => {
              setTextError('');
              setExtracted({});
              setSelected(new Set(selected.size ? [] : pages.map(p => p.index)));
            }}>{t(selected.size ? 'import.clearPages' : 'editor.selectAll')}</button>}
          </div>
          <div className="tiles" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(130px, 1fr))' }}>
            {pages.map((p) => {
              const on = selected.has(p.index);
              return (
                <button
                  key={p.index}
                  className="tile"
                  aria-pressed={on}
                  disabled={working}
                  data-testid="pdf-page"
                  style={on ? { borderColor: 'var(--accent)', boxShadow: 'inset 0 0 0 1px var(--accent)' } : { opacity: 0.6 }}
                  onClick={() => {
                    setExtracted({});
                    setTextError('');
                    setSelected((s) => {
                      const n = new Set(s);
                      if (n.has(p.index)) n.delete(p.index);
                      else n.add(p.index);
                      return n;
                    });
                  }}
                >
                  <div className="tile-thumb">{thumbs[p.index] ? <img src={thumbs[p.index]} alt="" style={{ maxHeight: '88%', maxWidth: '88%', boxShadow: '0 1px 3px rgb(0 0 0 / 0.25)' }} /> : <span className="faint">…</span>}</div>
                  <div className="tile-body" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 2 }}>
                    <span className="tile-title">
                      <span aria-hidden="true">{on ? '☑ ' : '☐ '}</span>
                      {p.index + 1}
                    </span>
                    <span className="faint" style={{ fontSize: 11.5 }}>
                      {p.width.toFixed(0)} × {p.height.toFixed(0)} mm
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </>
      )}
    </Dialog>
  );
}
