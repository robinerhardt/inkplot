// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useMemo, useState } from 'react';
import {
  createDocument,
  createLayer,
  DOCUMENT_FORMAT,
  duplicateProfile,
  goodnotesToPages,
  identityTransform,
  importSvg,
  inspectGcode,
  looksLikeGoodnotes,
  newId,
  parseGoodnotes,
  PRINTER_FORMAT,
  PROFILE_FORMAT,
  STYLE_FORMAT,
  validateDocument,
  validatePrinterProfile,
  validateProfile,
  validateStyleExport,
  type DocObject,
  type FillStrategy,
  type FontRef,
  type GcodeInspection,
  type GnDocument,
  type HandwritingProfile,
  type InkDocument,
  type Layer,
  type Page,
  type Pen,
  type PrinterProfile,
  type StyleExport,
  type SvgImportResult,
} from '@inkplot/core';
import { api } from '../api';
import { useT, type MessageKey } from '../i18n';
import { defaultNamesFor, gcodeFindingName } from '../messages';
import { navigate, useApp } from '../store';
import { Dialog, errorMessage, Notice, Seg, useToast } from '../ui';
import { openPdf, renderPage, MAX_PDF_BYTES } from '../pdf';
import { ImportSamples, type SampleInput } from './ImportSamples';
import { TraceDialog } from './TraceDialog';
import { PdfImport } from './PdfImport';
import { ObjectView, polylinesToD } from './render';

const MAX_FILE_BYTES = 256 * 1024 * 1024;
const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
const MAX_TEXT_BYTES = 2 * 1024 * 1024;

export interface ImportTarget {
  doc: InkDocument;
  pageIndex: number;
  /** Insert objects (and any new pens) into the current page. */
  insert: (objs: DocObject[], pens: Pen[]) => void;
  /** Append pages (and pens) to the document. */
  addPages: (pages: Page[], pens: Pen[]) => void;
  /** Put a layer (and any new pens) under the current page's layers. */
  addLayersBelow: (layers: Layer[], pens: Pen[]) => void;
  defaultFont: FontRef;
}

type Parsed =
  | { kind: 'svg'; text: string }
  | { kind: 'goodnotes'; gn: GnDocument }
  | { kind: 'document'; doc: InkDocument }
  | { kind: 'profile'; profile: HandwritingProfile }
  | { kind: 'style'; style: StyleExport }
  | { kind: 'printer'; printer: PrinterProfile }
  | { kind: 'gcode'; inspection: GcodeInspection; name: string }
  | { kind: 'text'; text: string }
  | { kind: 'image'; href: string; width: number; height: number }
  | { kind: 'pdf'; bytes: Uint8Array }
  | { kind: 'unsupported' };

const ext = (name: string) => name.toLowerCase().split('.').pop() ?? '';

/** A problem with the chosen file, shown in the user's language. */
class FileProblem extends Error {
  constructor(
    readonly key: MessageKey,
    readonly vars: Record<string, string | number> = {},
  ) {
    super(key);
  }
}
const MB = (bytes: number) => Math.round(bytes / 1024 / 1024);

async function readImage(file: File): Promise<{ href: string; width: number; height: number }> {
  if (file.size > MAX_IMAGE_BYTES) throw new FileProblem('import.err.tooLarge', { mb: MB(MAX_IMAGE_BYTES) });
  const href = await new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
  if (!/^data:image\/(png|jpeg);base64,/.test(href)) throw new FileProblem('import.err.imageType');
  const img = new Image();
  img.src = href;
  await img.decode();
  return { href, width: img.naturalWidth, height: img.naturalHeight };
}

export async function parseImportFile(file: File): Promise<Parsed> {
  if (file.size > MAX_FILE_BYTES) throw new FileProblem('import.err.tooLarge', { mb: MB(MAX_FILE_BYTES) });
  const e = ext(file.name);
  if (e === 'svg' || file.type === 'image/svg+xml') return { kind: 'svg', text: await file.text() };
  if (e === 'pdf' || file.type === 'application/pdf') {
    if (file.size > MAX_PDF_BYTES) throw new FileProblem('import.err.tooLarge', { mb: MB(MAX_PDF_BYTES) });
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (new TextDecoder().decode(bytes.subarray(0, 1024)).indexOf('%PDF-') < 0) throw new FileProblem('import.pdf.invalid');
    return { kind: 'pdf', bytes };
  }
  if (e === 'png' || e === 'jpg' || e === 'jpeg') return { kind: 'image', ...(await readImage(file)) };
  if (['gcode', 'gco', 'g', 'nc'].includes(e)) return { kind: 'gcode', inspection: inspectGcode(await file.text(), { maxSegments: 200_000 }), name: file.name };
  if (e === 'txt' || e === 'md') {
    if (file.size > MAX_TEXT_BYTES) throw new FileProblem('import.err.tooLarge', { mb: MB(MAX_TEXT_BYTES) });
    return { kind: 'text', text: (await file.text()).replace(/\r\n?/g, '\n') };
  }
  if (e === 'json') {
    const data: unknown = JSON.parse(await file.text());
    const fmt = (data as { format?: unknown })?.format;
    if (fmt === DOCUMENT_FORMAT) return { kind: 'document', doc: validateDocument(data) };
    if (fmt === PROFILE_FORMAT) return { kind: 'profile', profile: validateProfile(data) };
    if (fmt === STYLE_FORMAT) return { kind: 'style', style: validateStyleExport(data) };
    if (fmt === PRINTER_FORMAT) return { kind: 'printer', printer: validatePrinterProfile(data) };
    throw new FileProblem('import.err.unknownJson');
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (e === 'goodnotes' || looksLikeGoodnotes(file.name, bytes)) return { kind: 'goodnotes', gn: parseGoodnotes(bytes) };
  return { kind: 'unsupported' };
}

export function ImportDialog({ file, target, onClose }: { file: File; target?: ImportTarget; onClose: () => void }) {
  const t = useT();
  const toast = useToast();
  const app = useApp();
  const [trace, setTrace] = useState(false);
  const [parsed, setParsed] = useState<Parsed | null>(null);
  const [error, setError] = useState<string | FileProblem | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    parseImportFile(file)
      .then((p) => !cancelled && setParsed(p))
      .catch((e) => !cancelled && setError(e instanceof FileProblem ? e : errorMessage(e)));
    return () => {
      cancelled = true;
    };
  }, [file]);

  const baseName = file.name.replace(/\.[^.]+$/, '').slice(0, 120) || t('common.untitled');

  const saveNewDocument = async (doc: InkDocument) => {
    setBusy(true);
    try {
      await api.documents.put(doc.id, doc);
      await app.refreshDocuments();
      toast(t('import.done'));
      onClose();
      navigate({ name: 'editor', id: doc.id });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  let body: React.ReactNode = <p className="muted">{t('common.loading')}</p>;
  let footer: React.ReactNode = (
    <button className="btn" onClick={onClose}>
      {t('common.cancel')}
    </button>
  );

  if (error) {
    const msg = error instanceof FileProblem ? t(error.key, error.vars) : error;
    const gnFailed = ext(file.name) === 'goodnotes' && !(error instanceof FileProblem);
    body = <Notice kind="err">{gnFailed ? t('import.gn.failed', { msg }) : msg}</Notice>;
  } else if (parsed) {
    switch (parsed.kind) {
      case 'svg':
        return <SvgImport text={parsed.text} name={baseName} target={target} onClose={onClose} onNewDocument={saveNewDocument} busy={busy} />;
      case 'goodnotes':
        return <GoodnotesImport gn={parsed.gn} name={baseName} target={target} onClose={onClose} onNewDocument={saveNewDocument} busy={busy} />;
      case 'document': {
        const d = parsed.doc;
        body = <p>{t('import.json.document', { name: d.name })} · {d.pages.length === 1 ? t('common.page') : t('common.pages', { n: d.pages.length })}</p>;
        footer = (
          <>
            {footer}
            <button
              className="btn primary"
              disabled={busy}
              onClick={() => {
                const exists = app.documents.some((x) => x.id === d.id);
                void saveNewDocument(exists ? { ...d, id: newId('doc'), name: `${d.name} (2)` } : d);
              }}
            >
              {t('common.import')}
            </button>
          </>
        );
        break;
      }
      case 'profile': {
        const p = parsed.profile;
        body = (
          <>
            <p>{t('import.json.profile', { name: p.name })}</p>
            <p className="muted">{p.styles.map((s) => `${s.name} (${s.samples.length})`).join(' · ')}</p>
            {!p.consent.confirmed && <Notice kind="warn">{t('hw.consentRequired')}</Notice>}
          </>
        );
        footer = (
          <>
            {footer}
            <button
              className="btn primary"
              disabled={busy || !p.consent.confirmed}
              onClick={async () => {
                setBusy(true);
                try {
                  const exists = app.profiles.some((x) => x.id === p.id);
                  const toSave = exists ? duplicateProfile(p, `${p.name} (2)`) : p;
                  await app.saveProfile(toSave);
                  toast(t('import.done'));
                  onClose();
                  navigate({ name: 'handwriting', id: toSave.id });
                } catch (e) {
                  setError(errorMessage(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              {t('common.import')}
            </button>
          </>
        );
        break;
      }
      case 'style':
        return <StyleImport style={parsed.style} onClose={onClose} />;
      case 'printer': {
        const pr = parsed.printer;
        body = <p>{t('import.json.printer', { name: pr.name })}</p>;
        footer = (
          <>
            {footer}
            <button
              className="btn primary"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  const exists = app.printers.some((x) => x.id === pr.id);
                  const toSave = exists ? { ...pr, id: newId('printer'), name: `${pr.name} (2)` } : pr;
                  await api.printers.put(toSave.id, toSave);
                  await app.refreshPrinters();
                  toast(t('import.done'));
                  onClose();
                  navigate({ name: 'printers', id: toSave.id });
                } catch (e) {
                  setError(errorMessage(e));
                } finally {
                  setBusy(false);
                }
              }}
            >
              {t('common.import')}
            </button>
          </>
        );
        break;
      }
      case 'gcode':
        body = <GcodeReport inspection={parsed.inspection} />;
        footer = (
          <button className="btn" onClick={onClose}>
            {t('common.close')}
          </button>
        );
        break;
      case 'text': {
        const makeText = (): DocObject => ({
          id: newId('txt'),
          type: 'text',
          text: parsed.text.slice(0, 20000),
          font: target?.defaultFont ?? { kind: 'single-line', fontId: 'hersheySans' },
          xHeight: 3,
          width: 0,
          align: 'left',
          lineHeight: 1,
          variation: { preset: 'natural', intensity: 1, seed: Math.floor(Math.random() * 1e9) },
          transform: identityTransform(20, 20),
        });
        body = (
          <>
            <p className="muted">{t('import.text.title')}</p>
            <div className="code" style={{ whiteSpace: 'pre-wrap' }}>
              {parsed.text.slice(0, 2000)}
              {parsed.text.length > 2000 ? '…' : ''}
            </div>
          </>
        );
        footer = (
          <>
            {footer}
            {target && (
              <button
                className="btn"
                onClick={() => {
                  const page = target.doc.pages[target.pageIndex]!;
                  const o = makeText();
                  if (o.type === 'text') {
                    o.transform = identityTransform(page.margins.left, page.margins.top);
                    o.width = Math.max(10, page.width - page.margins.left - page.margins.right);
                  }
                  target.insert([o], []);
                  onClose();
                }}
              >
                {t('import.intoCurrent')}
              </button>
            )}
            <button
              className="btn primary"
              disabled={busy}
              onClick={() => {
                const doc = createDocument(baseName, undefined, undefined, defaultNamesFor(t));
                const page = doc.pages[0]!;
                const o = makeText();
                if (o.type === 'text') {
                  o.font = target?.defaultFont ?? firstHandwritingFont(app.profiles) ?? o.font;
                  o.transform = identityTransform(page.margins.left, page.margins.top);
                  o.width = page.width - page.margins.left - page.margins.right;
                }
                page.layers[0]!.objects.push(o);
                void saveNewDocument(doc);
              }}
            >
              {t('import.asNewDocument')}
            </button>
          </>
        );
        break;
      }
      case 'image': {
        if (trace) return <TraceDialog image={parsed} name={baseName} onBack={() => setTrace(false)} onNewDocument={saveNewDocument} target={target} busy={busy} onClose={onClose} />;
        const make = (maxW: number, maxH: number, x: number, y: number): DocObject => {
          const k = Math.min(maxW / parsed.width, maxH / parsed.height, 25.4 / 96);
          return { id: newId('img'), type: 'image', href: parsed.href, width: parsed.width * k, height: parsed.height * k, transform: identityTransform(x, y), plot: false, name: baseName };
        };
        body = (
          <>
            <img src={parsed.href} alt="" style={{ maxWidth: '100%', maxHeight: 280, objectFit: 'contain', borderRadius: 6, border: '1px solid var(--border)' }} />
            <Notice>{t('import.image.note')}</Notice>
            <button className="btn" data-testid="trace" onClick={() => setTrace(true)}>{t('import.trace')}</button>
          </>
        );
        footer = (
          <>
            {footer}
            {target && (
              <button
                className="btn"
                onClick={() => {
                  const page = target.doc.pages[target.pageIndex]!;
                  target.insert([make(page.width - page.margins.left - page.margins.right, page.height - page.margins.top - page.margins.bottom, page.margins.left, page.margins.top)], []);
                  onClose();
                }}
              >
                {t('import.intoCurrent')}
              </button>
            )}
            <button
              className="btn primary"
              disabled={busy}
              onClick={() => {
                const doc = createDocument(baseName, undefined, undefined, defaultNamesFor(t));
                const p = doc.pages[0]!;
                p.layers[0]!.name = t('names.reference');
                p.layers[0]!.locked = true;
                p.layers[0]!.objects.push(make(p.width - p.margins.left - p.margins.right, p.height - p.margins.top - p.margins.bottom, p.margins.left, p.margins.top));
                p.layers.push({ id: newId('layer'), name: t('editor.layerName', { n: 2 }), visible: true, locked: false, objects: [] });
                void saveNewDocument(doc);
              }}
            >
              {t('import.asNewDocument')}
            </button>
          </>
        );
        break;
      }
      case 'pdf':
        return <PdfImport bytes={parsed.bytes} name={baseName} target={target} onClose={onClose} onNewDocument={saveNewDocument} busy={busy} />;
      case 'unsupported':
        body = (
          <>
            <Notice kind="warn">{t('import.unsupported')}</Notice>
            <p className="muted">{t('import.supported')}</p>
          </>
        );
        break;
    }
  }

  return (
    <Dialog title={`${t('import.title')}: ${file.name}`} onClose={onClose} footer={footer} wide={parsed?.kind === 'gcode'}>
      {body}
    </Dialog>
  );
}

export function firstHandwritingFont(profiles: HandwritingProfile[]): FontRef | null {
  for (const p of profiles) for (const s of p.styles) if (s.samples.length > 0) return { kind: 'handwriting', profileId: p.id, styleId: s.id };
  return null;
}

/* ---------------- SVG ---------------- */

function SvgImport({ text, name, target, onClose, onNewDocument, busy }: { text: string; name: string; target?: ImportTarget; onClose: () => void; onNewDocument: (d: InkDocument) => void; busy: boolean }) {
  const t = useT();
  const [fill, setFill] = useState<FillStrategy>('outline');
  const result = useMemo<{ r: SvgImportResult | null; error: string | null }>(() => {
    try {
      const names = defaultNamesFor(t);
      return { r: importSvg(text, { fillStrategy: fill, pens: target?.doc.pens ?? createDocument(name, undefined, undefined, names).pens, name, names }), error: null };
    } catch (e) {
      return { r: null, error: errorMessage(e) };
    }
  }, [text, fill, target, name, t]);
  const r = result.r;
  const pens = useMemo(() => new Map((r?.pens ?? []).map((p) => [p.id, p])), [r]);
  const rep = r?.report;
  return (
    <Dialog
      title={`${t('import.title')}: SVG`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          {target && r && (
            <button
              className="btn"
              onClick={() => {
                const page = target.doc.pages[target.pageIndex]!;
                const g = { ...r.group, transform: identityTransform(page.margins.left, page.margins.top) };
                target.insert([g], r.pens.filter((p) => !target.doc.pens.some((x) => x.id === p.id)));
                onClose();
              }}
            >
              {t('import.intoCurrent')}
            </button>
          )}
          <button
            className="btn primary"
            disabled={!r || busy}
            onClick={() => {
              if (!r || !rep) return;
              const doc = createDocument(name, Math.max(10, Math.ceil(rep.widthMm)), Math.max(10, Math.ceil(rep.heightMm)), defaultNamesFor(t));
              doc.pens = r.pens;
              doc.pages[0]!.margins = { top: 0, right: 0, bottom: 0, left: 0 };
              doc.pages[0]!.layers[0]!.objects.push(r.group);
              onNewDocument(doc);
            }}
          >
            {t('import.asNewDocument')}
          </button>
        </>
      }
    >
      {result.error && <Notice kind="err">{result.error}</Notice>}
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
      {r && rep && (
        <>
          <div className="preview-paper" style={{ height: 260 }}>
            <svg viewBox={`${-2} ${-2} ${Math.max(1, rep.widthMm) + 4} ${Math.max(1, rep.heightMm) + 4}`} style={{ width: '100%', height: '100%' }} aria-hidden="true">
              <ObjectView obj={r.group} pens={pens} inheritedPen={r.pens[0] ?? { id: 'x', name: '', color: '#111', width: 0.4 }} resolver={{ getStyle: () => undefined }} />
            </svg>
          </div>
          <p className="muted">{t('import.svg.summary', { n: rep.imported, w: rep.widthMm.toFixed(1), h: rep.heightMm.toFixed(1) })}</p>
          {rep.removedUnsafe.length > 0 && <Notice kind="warn">{t('import.svg.removed', { items: [...new Set(rep.removedUnsafe)].slice(0, 12).join(', ') })}</Notice>}
          {Object.keys(rep.skipped).length > 0 && (
            <Notice>
              {t('import.svg.skipped', {
                items: Object.entries(rep.skipped)
                  .map(([k, v]) => `${k} ×${v}`)
                  .join(', '),
              })}
            </Notice>
          )}
        </>
      )}
    </Dialog>
  );
}

/* ---------------- Goodnotes ---------------- */

function GoodnotesImport({ gn, name, target, onClose, onNewDocument, busy }: { gn: GnDocument; name: string; target?: ImportTarget; onClose: () => void; onNewDocument: (d: InkDocument) => void; busy: boolean }) {
  const t = useT();
  const [selected, setSelected] = useState<Set<number>>(() => new Set(gn.pages.map((p) => p.index)));
  const [samples, setSamples] = useState<SampleInput | null>(null);
  const [attachment, setAttachment] = useState('');
  const [reference, setReference] = useState<{ href: string; width: number; height: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const page = selected.size === 1 ? gn.pages.find(p => selected.has(p.index)) : undefined;
  const backgrounds = gn.attachments.filter(a => a.data && (a.kind === 'pdf' ? a.size <= MAX_PDF_BYTES : a.size <= MAX_IMAGE_BYTES));
  const file = backgrounds[Number(attachment) - 1];
  useEffect(() => {
    if (!file?.data || !page) return;
    let active = true;
    const load = async (data: Uint8Array) => {
      if (file.kind === 'image') {
        const image = await readImage(new File([data.slice()], 'attachment', { type: data[0] === 0x89 ? 'image/png' : 'image/jpeg' }));
        const k = Math.min(page.width / image.width, page.height / image.height);
        return { href: image.href, width: k * image.width, height: k * image.height };
      }
      const { doc } = await openPdf(data);
      try {
        if (!active || doc.numPages !== 1) return null;
        return await renderPage(await doc.getPage(1));
      } finally { await doc.loadingTask.destroy(); }
    };
    void load(file.data).then(img => {
      if (!active) return;
      if (img && img.href.length <= 30_000_000) setReference(img);
      else setFailed(true);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [page, file]);
  const chooseAttachment = (v: string) => {
    setReference(null);
    setFailed(false);
    setAttachment(v);
  };
  const convert = (pens: Pen[]) => {
    const result = goodnotesToPages(gn, { pages: [...selected], pens, names: defaultNamesFor(t) });
    if (reference && page) {
      const dest = result.pages[0]!;
      if (file?.kind === 'pdf') { dest.width = reference.width; dest.height = reference.height; }
      const layer = createLayer(t('names.reference'));
      layer.locked = true;
      layer.objects.push({ id: newId('img'), type: 'image', transform: identityTransform(), plot: false,
        href: reference.href, width: reference.width, height: reference.height });
      dest.layers.unshift(layer);
    }
    return result;
  };
  const ink = page?.strokes.filter(s => s.kind === 'ink' && s.alpha >= 0.95) ?? [];
  const locked = !selected.size || busy || (!!attachment && !reference);
  if (samples) return <ImportSamples input={samples} onClose={() => setSamples(null)} />;
  const hl = gn.pages.filter((p) => selected.has(p.index)).reduce((n, p) => n + p.strokes.filter((s) => s.alpha < 0.95 && s.kind !== 'shape').length, 0);
  return (
    <Dialog
      title={`${t('import.title')}: Goodnotes`}
      onClose={onClose}
      wide
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          {target && (
            <button
              className="btn"
              disabled={locked}
              onClick={() => {
                const r = convert(target.doc.pens);
                target.addPages(r.pages, r.pens.filter((p) => !target.doc.pens.some((x) => x.id === p.id)));
                onClose();
              }}
            >
              {t('editor.addPage')} ({selected.size})
            </button>
          )}
          <button
            className="btn primary"
            disabled={locked}
            onClick={() => {
              const doc = createDocument(name, undefined, undefined, defaultNamesFor(t));
              const r = convert(doc.pens);
              doc.pens = r.pens;
              doc.pages = r.pages;
              onNewDocument(doc);
            }}
          >
            {t('import.asNewDocument')}
          </button>
        </>
      }
    >
      <Notice>{t('import.gn.exact')}</Notice>
      <div className="btn-row">
        <button className="btn" data-testid="import-samples" disabled={!ink.length || busy}
          onClick={() => setSamples({ source: 'goodnotes', lines: ink.flatMap(s => s.polylines) })}>{t('editor.addToProfile')}</button>
        <span className="hint">{page && !ink.length ? t('import.noInk') : t('import.onePage')}</span>
      </div>
      {gn.attachments.length > 0 && <Notice>{t('import.gn.backgroundHint', { n: gn.attachments.length })}</Notice>}
      {page && backgrounds.length > 0 && <label className="field">{t('import.pdf.reference')}
        <select className="input" data-testid="gn-background" value={attachment} onChange={e => chooseAttachment(e.target.value)}>
          <option value="">{t('import.gn.none')}</option>
          {backgrounds.map((a, i) => <option key={i} value={i + 1}>{i + 1} · {a.kind === 'pdf' ? 'PDF' : 'PNG / JPEG'} · {Math.ceil(a.size / 1024)} KB</option>)}
        </select>
      </label>}
      {attachment && !reference && (failed ? <Notice kind="warn">{t('import.gn.backgroundError')}</Notice> : <p role="status">{t('common.loading')}</p>)}
      <div className="btn-row">
        {gn.schemaVersion !== null && <span className="badge">{t('import.gn.schema', { v: gn.schemaVersion })}</span>}
        <span className="badge">{gn.pages.length === 1 ? t('common.page') : t('common.pages', { n: gn.pages.length })}</span>
      </div>
      {gn.warnings.map((w, i) => (
        <Notice key={i} kind="warn">
          {w}
        </Notice>
      ))}
      {hl > 0 && <Notice kind="warn">{t('import.gn.highlighter', { n: hl })}</Notice>}
      <div className="btn-row">
        <span className="field-label">{t('import.gn.pages')}</span>
        {gn.pages.length > 1 && <button className="btn small" disabled={busy} onClick={() => {
          chooseAttachment('');
          setSelected(new Set(selected.size ? [] : gn.pages.map(p => p.index)));
        }}>{t(selected.size ? 'import.clearPages' : 'editor.selectAll')}</button>}
      </div>
      <div className="tiles" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))' }}>
        {gn.pages.map((p) => {
          const on = selected.has(p.index);
          const d = polylinesToD(p.strokes.filter((s) => s.alpha >= 0.95 || s.kind === 'shape').flatMap((s) => s.polylines));
          return (
            <button
              key={p.index} data-testid="gn-page"
              className="tile"
              aria-pressed={on}
              style={on ? { borderColor: 'var(--accent)', boxShadow: 'inset 0 0 0 1px var(--accent)' } : { opacity: 0.6 }}
              onClick={() => {
                chooseAttachment('');
                setSelected((s) => {
                  const n = new Set(s);
                  if (n.has(p.index)) n.delete(p.index);
                  else n.add(p.index);
                  return n;
                });
              }}
            >
              <div className="tile-thumb">
                <svg viewBox={`0 0 ${on && reference && file?.kind === 'pdf' ? reference.width : p.width} ${on && reference && file?.kind === 'pdf' ? reference.height : p.height}`} className="paper-mini" style={{ height: '88%', maxWidth: '88%' }} aria-hidden="true">
                  {on && reference && <image href={reference.href} width={reference.width} height={reference.height} />}
                  <path d={d} fill="none" stroke="#1f2937" strokeWidth={0.5} strokeLinecap="round" />
                </svg>
              </div>
              <div className="tile-body" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 2 }}>
                <span className="tile-title">
                  <span aria-hidden="true">{on ? '☑ ' : '☐ '}</span>
                  {p.index + 1}
                </span>
                <span className="faint" style={{ fontSize: 11.5 }}>
                  {t('import.gn.strokes', { n: p.strokes.length })}
                  {p.deleted ? ` · ${t('import.gn.deleted', { n: p.deleted })}` : ''}
                </span>
                {p.sizeSource === 'default-a4' && <span className="badge warn">{t('import.gn.sizeDefault')}</span>}
                {p.unsupported.length > 0 && <span className="badge warn">{t('import.gn.unsupported', { items: p.unsupported.map((u) => `${u.type} ×${u.count}`).join(', ') })}</span>}
              </div>
            </button>
          );
        })}
      </div>
    </Dialog>
  );
}

/* ---------------- Style ---------------- */

function StyleImport({ style, onClose }: { style: StyleExport; onClose: () => void }) {
  const t = useT();
  const app = useApp();
  const toast = useToast();
  const [profileId, setProfileId] = useState(app.profiles[0]?.id ?? '');
  return (
    <Dialog
      title={t('import.json.style', { name: style.style.name })}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button
            className="btn primary"
            disabled={!profileId}
            onClick={async () => {
              const p = app.profiles.find((x) => x.id === profileId);
              if (!p) return;
              const s = { ...style.style, id: p.styles.some((x) => x.id === style.style.id) ? newId('style') : style.style.id };
              await app.saveProfile({ ...p, styles: [...p.styles, s] });
              toast(t('import.done'));
              onClose();
              navigate({ name: 'handwriting', id: p.id });
            }}
          >
            {t('common.import')}
          </button>
        </>
      }
    >
      <p className="muted">
        {style.style.samples.length} · {style.exportedFrom?.profileName ?? ''}
      </p>
      {app.profiles.length === 0 ? (
        <Notice kind="warn">{t('hw.noProfileForExtract')}</Notice>
      ) : (
        <label className="field">
          <span>{t('import.json.addStyleTo')}</span>
          <select className="input" value={profileId} onChange={(e) => setProfileId(e.currentTarget.value)}>
            {app.profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      )}
    </Dialog>
  );
}

/* ---------------- G-code ---------------- */

export function GcodeReport({ inspection: g }: { inspection: GcodeInspection }) {
  const t = useT();
  const minZ = g.zRange ? g.zRange[0] : 0;
  const draw: string[] = [];
  const travel: string[] = [];
  for (const s of g.segments.slice(0, 100_000)) {
    const seg = `M${s.x0} ${-s.y0}L${s.x1} ${-s.y1}`;
    if (s.z0 <= minZ + 1e-6 && s.z1 <= minZ + 1e-6) draw.push(seg);
    else travel.push(seg);
  }
  const b = g.xyBounds;
  const danger = g.findings.filter((f) => f.severity === 'danger');
  return (
    <>
      <Notice>{t('import.gcode.readonly')}</Notice>
      <div className="stat-grid">
        <div className="stat">
          <div className="v">{g.lines}</div>
          <div className="k">lines</div>
        </div>
        <div className="stat">
          <div className="v">{g.moves}</div>
          <div className="k">moves</div>
        </div>
        {b && (
          <div className="stat">
            <div className="v">
              {(b.maxX - b.minX).toFixed(0)} × {(b.maxY - b.minY).toFixed(0)}
            </div>
            <div className="k">XY mm</div>
          </div>
        )}
        {g.zRange && (
          <div className="stat">
            <div className="v">
              {g.zRange[0]} … {g.zRange[1]}
            </div>
            <div className="k">Z mm</div>
          </div>
        )}
        {g.maxFeed !== null && (
          <div className="stat">
            <div className="v">{Math.round(g.maxFeed / 60)}</div>
            <div className="k">max mm/s</div>
          </div>
        )}
      </div>
      {b && (
        <div className="preview-paper" style={{ height: 300 }}>
          <svg viewBox={`${b.minX - 5} ${-b.maxY - 5} ${b.maxX - b.minX + 10} ${b.maxY - b.minY + 10}`} style={{ width: '100%', height: '100%' }} aria-hidden="true">
            <path d={travel.join('')} stroke="#e0565b" strokeWidth={0.3} fill="none" opacity={0.5} />
            <path d={draw.join('')} stroke="#1f2937" strokeWidth={0.4} fill="none" />
          </svg>
        </div>
      )}
      <div className="field-label">{t('import.gcode.findings')}</div>
      {danger.length === 0 && <Notice kind="ok">{t('import.gcode.clean')}</Notice>}
      {g.findings.length > 0 && (
        <div style={{ maxHeight: 200, overflow: 'auto' }}>
          <table className="simple">
            <tbody>
              {g.findings.slice(0, 200).map((f, i) => (
                <tr key={i}>
                  <td className="mono">{f.line}</td>
                  <td>
                    <span className={`badge ${f.severity === 'danger' ? 'err' : f.severity === 'warning' ? 'warn' : ''}`} title={f.code}>
                      {gcodeFindingName(t, f.code)}
                    </span>
                  </td>
                  <td className="mono">{f.text}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
