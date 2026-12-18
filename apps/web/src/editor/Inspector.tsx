// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignHorizontalSpaceAround,
  AlignStartHorizontal,
  AlignStartVertical,
  AlignVerticalSpaceAround,
  BookmarkPlus,
  Dices,
  FileSignature,
  Plus,
  Trash2,
} from 'lucide-react';
import {
  BUILTIN_FONTS,
  createLayer,
  isEmptyBounds,
  marksToPaths,
  MAX_SAVED_PENS,
  newId,
  PAPER_SIZES,
  findPaperSize,
  samePen,
  type DocObject,
  type FillStyle,
  type FontRef,
  type GeometryWarning,
  type HandwritingProfile,
  type InkDocument,
  type Page,
  type ResourceResolver,
  type TextObject,
  type VariationPreset,
} from '@inkplot/core';
import { formatNumber, useLang, useT, type MessageKey } from '../i18n';
import { Dialog, errorMessage, NumField, Notice, Seg, useToast } from '../ui';
import { inkStrokesOnPage, NewSignatureDialog } from '../components/Signatures';
import { navigate, useApp } from '../store';
import { objectGeometry, selectionBounds } from '../components/render';
import type { EditorApi } from './history';
import { alignObjects, distributeObjects, editableIds, mapObjects, moveObject, rotateObject, scaleObject, selectedObjects, updatePage, type AlignMode } from './model';

interface Props {
  ed: EditorApi;
  resolver: ResourceResolver;
  profiles: HandwritingProfile[];
  textFocus: { id: string; n: number } | null;
}

export const PRESETS: VariationPreset[] = ['exact', 'consistent', 'neat', 'natural', 'casual', 'varied'];

export function fontKey(f: FontRef): string {
  return f.kind === 'single-line' ? `sl:${f.fontId}` : `hw:${f.profileId}:${f.styleId}`;
}

export function parseFontKey(k: string): FontRef {
  const [kind, a, b] = k.split(':');
  return kind === 'hw' ? { kind: 'handwriting', profileId: a!, styleId: b! } : { kind: 'single-line', fontId: a! };
}

export function Inspector({ ed, resolver, profiles, textFocus }: Props) {
  const t = useT();
  const { doc, pageIndex, selection } = ed.state;
  const page = doc.pages[pageIndex]!;
  const objs = useMemo(() => selectedObjects(page, selection), [page, selection]);
  const editable = useMemo(() => editableIds(page, selection), [page, selection]);
  const [signatureFrom, setSignatureFrom] = useState<number[][][] | null>(null);

  if (objs.length === 0) return <PageInspector ed={ed} page={page} doc={doc} />;

  const set = (fn: (o: DocObject) => DocObject, key?: string) =>
    ed.change((d, s) => updatePage(d, s.pageIndex, (p) => mapObjects(p, editable, fn)), key ? { key } : {});
  const b = selectionBounds(objs, resolver);
  const single = objs.length === 1 ? objs[0]! : null;
  const locked = editable.size === 0;

  const setBox = (field: 'x' | 'y' | 'w' | 'h', v: number) => {
    if (isEmptyBounds(b)) return;
    const w0 = b.maxX - b.minX;
    const h0 = b.maxY - b.minY;
    const objsE = objs.filter((o) => editable.has(o.id));
    const uniform = objsE.some((o) => Math.abs(o.transform.rotation) > 1e-6);
    ed.change((d, s) =>
      updatePage(d, s.pageIndex, (p) =>
        mapObjects(p, editable, (o) => {
          if (field === 'x') return moveObject(o, v - b.minX, 0);
          if (field === 'y') return moveObject(o, 0, v - b.minY);
          if (field === 'w' && w0 > 1e-9) {
            const k = v / w0;
            return scaleObject(o, [b.minX, b.minY], k, uniform ? k : 1);
          }
          if (field === 'h' && h0 > 1e-9) {
            const k = v / h0;
            return scaleObject(o, [b.minX, b.minY], uniform ? k : 1, k);
          }
          return o;
        }),
      ),
    );
  };

  const align = (m: AlignMode) => ed.change((d, s) => updatePage(d, s.pageIndex, (p) => alignObjects(p, s.selection, m, resolver)));
  const distribute = (a: 'h' | 'v') => ed.change((d, s) => updatePage(d, s.pageIndex, (p) => distributeObjects(p, s.selection, a, resolver)));
  const penValue = objs.every((o) => (o.penId ?? '') === (objs[0]!.penId ?? '')) ? (objs[0]!.penId ?? '') : '__mixed';

  return (
    <div>
      <div className="panel-section">
        <div className="panel-title">
          <span>{single ? (single.name ?? t(`editor.object.${single.type}` as MessageKey)) : t('editor.selectionCount', { n: objs.length })}</span>
          {locked && <span className="badge warn">{t('editor.locked')}</span>}
        </div>
        {single && (
          <input
            className="input small"
            aria-label={t('common.name')}
            placeholder={t(`editor.object.${single.type}` as MessageKey)}
            value={single.name ?? ''}
            disabled={locked}
            onChange={(e) => {
              const v = e.currentTarget.value;
              set((o) => {
                const n: DocObject = { ...o, name: v };
                if (!v) delete n.name;
                return n;
              }, `name:${single.id}`);
            }}
          />
        )}
        <div className="field-label">{t('editor.position')}</div>
        <div className="grid2">
          <NumField label="X" value={isEmptyBounds(b) ? null : b.minX} onChange={(v) => v !== null && setBox('x', v)} disabled={locked} suffix="mm" />
          <NumField label="Y" value={isEmptyBounds(b) ? null : b.minY} onChange={(v) => v !== null && setBox('y', v)} disabled={locked} suffix="mm" />
        </div>
        <div className="field-label">{t('editor.size')}</div>
        <div className="grid2">
          <NumField label="W" value={isEmptyBounds(b) ? null : b.maxX - b.minX} min={0.1} onChange={(v) => v !== null && setBox('w', v)} disabled={locked} suffix="mm" />
          <NumField label="H" value={isEmptyBounds(b) ? null : b.maxY - b.minY} min={0.1} onChange={(v) => v !== null && setBox('h', v)} disabled={locked} suffix="mm" />
        </div>
        {single && (
          <>
            <div className="field-label">{t('editor.rotation')}</div>
            <NumField
              label="∠"
              value={single.transform.rotation}
              step={1}
              suffix="°"
              disabled={locked}
              onChange={(v) => {
                if (v === null || isEmptyBounds(b)) return;
                const pivot: [number, number] = [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2];
                set((o) => rotateObject(o, pivot, v - o.transform.rotation));
              }}
            />
          </>
        )}
        <div className="field-label">{t('editor.alignTo')}</div>
        <div className="btn-row" style={{ gap: 2 }}>
          {(
            [
              ['left', AlignStartVertical],
              ['hcenter', AlignCenterVertical],
              ['right', AlignEndVertical],
              ['top', AlignStartHorizontal],
              ['vcenter', AlignCenterHorizontal],
              ['bottom', AlignEndHorizontal],
            ] as const
          ).map(([m, Icon]) => (
            <button key={m} className="icon-btn small" disabled={locked} title={t(`editor.align.${m}`)} aria-label={t(`editor.align.${m}`)} onClick={() => align(m)}>
              <Icon size={15} />
            </button>
          ))}
          <button className="icon-btn small" disabled={locked || objs.length < 3} title={t('editor.distribute.h')} aria-label={t('editor.distribute.h')} onClick={() => distribute('h')}>
            <AlignHorizontalSpaceAround size={15} />
          </button>
          <button className="icon-btn small" disabled={locked || objs.length < 3} title={t('editor.distribute.v')} aria-label={t('editor.distribute.v')} onClick={() => distribute('v')}>
            <AlignVerticalSpaceAround size={15} />
          </button>
        </div>
      </div>

      <div className="panel-section">
        <label className="field">
          <span>{t('editor.pen')}</span>
          <select
            className="input small"
            value={penValue}
            disabled={locked}
            onChange={(e) => {
              const v = e.currentTarget.value;
              set((o) => {
                const n = { ...o };
                if (v) n.penId = v;
                else delete n.penId;
                return n;
              });
            }}
          >
            {penValue === '__mixed' && <option value="__mixed">—</option>}
            <option value="">{doc.pens[0]?.name ?? t('common.none')} (default)</option>
            {doc.pens.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={objs.every((o) => o.plot !== false && o.type !== 'image')}
            disabled={locked || objs.every((o) => o.type === 'image')}
            onChange={(e) => {
              const on = e.currentTarget.checked;
              set((o) => {
                if (o.type === 'image') return o;
                const n = { ...o };
                if (on) delete n.plot;
                else n.plot = false;
                return n;
              });
            }}
          />
          {t('editor.plotObject')}
        </label>
      </div>

      {single?.type === 'text' && <TextSection obj={single} set={set} locked={locked} profiles={profiles} resolver={resolver} focus={textFocus?.id === single.id ? textFocus.n : 0} />}
      {single && (single.type === 'rect' || single.type === 'ellipse' || single.type === 'path') && <FillSection obj={single} set={set} locked={locked} />}
      {single?.type === 'ink' && (
        <div className="panel-section">
          <div className="btn-row">
            <span className="badge">{t('editor.strokes', { n: single.strokes.length })}</span>
            {single.source && <span className={`badge ${single.source.exact ? 'ok' : 'warn'}`}>{single.source.exact ? t('editor.exactInk') : t('editor.approxInk')}</span>}
          </div>
          {single.signature ? (
            <Notice>{t('sig.inDocument', { name: single.signature.name })}</Notice>
          ) : (
            <button className="btn small" onClick={() => setSignatureFrom(inkStrokesOnPage([single]))}>
              <FileSignature size={14} /> {t('sig.saveAs')}
            </button>
          )}
          {signatureFrom && <NewSignatureDialog initial={signatureFrom} onClose={() => setSignatureFrom(null)} />}
        </div>
      )}
      {single?.type === 'image' && (
        <div className="panel-section">
          <Notice>{t('editor.imageNotPlotted')}</Notice>
        </div>
      )}
      {single?.type === 'group' && (
        <div className="panel-section">
          <span className="badge">{single.children.length} ×</span>
        </div>
      )}
    </div>
  );
}

function FillSection({ obj, set, locked }: { obj: DocObject & { fill?: FillStyle }; set: (fn: (o: DocObject) => DocObject) => void; locked: boolean }) {
  const t = useT();
  const fill = obj.fill ?? { mode: 'none' as const };
  const setFill = (f: FillStyle) => set((o) => ({ ...o, fill: f }) as DocObject);
  return (
    <div className="panel-section">
      {obj.type === 'rect' && (
        <label className="field">
          <span>{t('editor.cornerRadius')}</span>
          <NumField value={obj.radius ?? 0} min={0} step={0.5} suffix="mm" disabled={locked} onChange={(v) => set((o) => ({ ...o, radius: v ?? 0 }) as DocObject)} />
        </label>
      )}
      <span className="field-label">{t('editor.fill')}</span>
      <Seg
        label={t('editor.fill')}
        value={fill.mode}
        options={[
          { value: 'none', label: t('editor.fill.none') },
          { value: 'hatch', label: t('editor.fill.hatch') },
        ]}
        onChange={(m) => !locked && setFill(m === 'hatch' ? { mode: 'hatch', spacing: 1, angle: 45 } : { mode: 'none' })}
      />
      {fill.mode === 'hatch' && (
        <>
          <div className="grid2">
            <label className="field">
              <span>{t('editor.hatchSpacing')}</span>
              <NumField value={fill.spacing} min={0.2} max={50} step={0.1} suffix="mm" disabled={locked} onChange={(v) => v !== null && setFill({ ...fill, spacing: v })} />
            </label>
            <label className="field">
              <span>{t('editor.hatchAngle')}</span>
              <NumField value={fill.angle} step={5} suffix="°" disabled={locked} onChange={(v) => v !== null && setFill({ ...fill, angle: v })} />
            </label>
          </div>
          <label className="check">
            <input type="checkbox" checked={!!fill.crossHatch} disabled={locked} onChange={(e) => setFill({ ...fill, crossHatch: e.currentTarget.checked })} />
            {t('editor.crossHatch')}
          </label>
        </>
      )}
    </div>
  );
}

export function FontSelect({ value, onChange, profiles, disabled }: { value: FontRef; onChange: (f: FontRef) => void; profiles: HandwritingProfile[]; disabled?: boolean }) {
  const t = useT();
  const key = fontKey(value);
  const known = key.startsWith('sl:') ? !!BUILTIN_FONTS[(value as { fontId: string }).fontId] : profiles.some((p) => p.styles.some((s) => `hw:${p.id}:${s.id}` === key));
  return (
    <select className="input small" value={key} disabled={disabled} onChange={(e) => onChange(parseFontKey(e.currentTarget.value))} aria-label={t('editor.font')}>
      {!known && <option value={key}>⚠ {t('editor.missingStyle')}</option>}
      {profiles.length > 0 && (
        <optgroup label={t('nav.handwriting')}>
          {profiles.flatMap((p) =>
            p.styles.map((s) => (
              <option key={s.id} value={`hw:${p.id}:${s.id}`}>
                {p.name} — {s.name} ({s.samples.length})
              </option>
            )),
          )}
        </optgroup>
      )}
      <optgroup label={t('editor.singleLineFonts')}>
        {Object.values(BUILTIN_FONTS).map((f) => (
          <option key={f.id} value={`sl:${f.id}`}>
            {f.name}
          </option>
        ))}
      </optgroup>
    </select>
  );
}

function TextSection({
  obj,
  set,
  locked,
  profiles,
  resolver,
  focus,
}: {
  obj: TextObject;
  set: (fn: (o: DocObject) => DocObject, key?: string) => void;
  locked: boolean;
  profiles: HandwritingProfile[];
  resolver: ResourceResolver;
  focus: number;
}) {
  const t = useT();
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (focus && ref.current) {
      ref.current.focus();
      ref.current.select();
    }
  }, [focus]);
  const upd = (patch: Partial<TextObject>, key?: string) => set((o) => (o.type === 'text' ? { ...o, ...patch } : o), key);
  const warnings = objectGeometry(obj, resolver).warnings;
  const chars = (code: GeometryWarning['code']) => warnings.find((w) => w.code === code)?.detail ?? '';
  const vertical = obj.writingMode === 'vertical';
  const japanese = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}《]/u.test(obj.text);
  return (
    <div className="panel-section">
      <label className="field">
        <span>{t('editor.text')}</span>
        <textarea
          ref={ref}
          className="input"
          rows={4}
          value={obj.text}
          disabled={locked}
          onChange={(e) => upd({ text: e.currentTarget.value }, `text:${obj.id}`)}
          onKeyDown={(e) => e.stopPropagation()}
          data-testid="text-input"
        />
      </label>
      <label className="field">
        <span>{t('editor.font')}</span>
        <FontSelect value={obj.font} profiles={profiles} disabled={locked} onChange={(f) => upd({ font: f })} />
      </label>
      <div className="field">
        <span>{t('editor.writingMode')}</span>
        <Seg
          label={t('editor.writingMode')}
          value={vertical ? 'vertical' : 'horizontal'}
          disabled={locked}
          onChange={(v) => upd({ writingMode: v, ...(v === 'vertical' && !obj.height ? { height: 0 } : {}) })}
          options={[
            { value: 'horizontal', label: t('editor.horizontal') },
            { value: 'vertical', label: t('editor.vertical'), title: t('editor.verticalHint') },
          ]}
        />
      </div>
      {warnings.some((w) => w.code === 'missing-style') && <Notice kind="err">{t('editor.missingStyle')}</Notice>}
      {chars('missing-glyphs') && <Notice kind="warn">{t('editor.skippedGlyphs', { chars: chars('missing-glyphs') })}</Notice>}
      {chars('fallback-font') && <Notice kind="warn">{t('editor.missingGlyphs', { chars: chars('fallback-font') })}</Notice>}
      {chars('composed-glyphs') && <Notice kind="info">{t('editor.composedGlyphs', { chars: chars('composed-glyphs') })}</Notice>}
      {warnings.some((w) => w.code === 'text-overflow') && <Notice kind="warn">{t('editor.overflow')}</Notice>}
      {warnings.some((w) => w.code === 'text-beyond-box') && <Notice kind="warn">{t('editor.beyondBox')}</Notice>}
      {obj.ruling && (
        <Notice kind="info">
          {obj.ruling.cell ? t('editor.squares', { cell: obj.ruling.cell }) : t('editor.ruled', { pitch: obj.ruling.pitch })}{' '}
          <button className="btn small" disabled={locked} onClick={() => upd({ ruling: undefined })}>
            {t('editor.writeFreely')}
          </button>
        </Notice>
      )}
      <div className="grid2">
        <label className="field">
          <span>{t('editor.xHeight')}</span>
          <NumField value={obj.xHeight} min={0.5} max={100} step={0.1} suffix="mm" disabled={locked || !!obj.ruling?.cell} onChange={(v) => v !== null && upd({ xHeight: v })} />
        </label>
        <label className="field">
          <span>{t('editor.boxWidth')}</span>
          <NumField value={obj.width} min={0} max={2000} step={1} suffix="mm" disabled={locked} onChange={(v) => v !== null && upd({ width: v })} />
        </label>
        <label className="field">
          <span>{vertical ? t('editor.columnLength') : t('editor.boxHeight')}</span>
          <NumField value={obj.height ?? 0} min={0} max={2000} step={1} suffix="mm" disabled={locked} onChange={(v) => v !== null && upd({ height: v })} />
        </label>
        {!obj.ruling && (
          <label className="field">
            <span>{t('editor.lineHeight')}</span>
            <NumField value={obj.lineHeight} min={0.5} max={5} step={0.05} digits={2} suffix="×" disabled={locked} onChange={(v) => v !== null && upd({ lineHeight: v })} />
          </label>
        )}
        <label className="field">
          <span>{t('editor.paragraphSpacing')}</span>
          <NumField value={obj.paragraphSpacing ?? 0} min={0} max={10} step={obj.ruling ? 1 : 0.25} digits={2} suffix="×" disabled={locked} onChange={(v) => v !== null && upd({ paragraphSpacing: v })} />
        </label>
        <label className="field">
          <span>{t('editor.indent')}</span>
          <NumField value={obj.indent ?? 0} min={0} max={1000} step={1} digits={1} suffix="mm" disabled={locked} onChange={(v) => v !== null && upd({ indent: v })} />
        </label>
        <label className="field">
          <span>{t('editor.align')}</span>
          <select className="input small" value={obj.align} disabled={locked} onChange={(e) => upd({ align: e.currentTarget.value as TextObject['align'] })}>
            <option value="left">{vertical ? `↑ ${t('editor.textAlign.top')}` : `← ${t('editor.textAlign.left')}`}</option>
            <option value="center">{vertical ? `↕ ${t('editor.textAlign.middle')}` : `↔ ${t('editor.textAlign.center')}`}</option>
            <option value="right">{vertical ? `↓ ${t('editor.textAlign.bottom')}` : `→ ${t('editor.textAlign.right')}`}</option>
            {!obj.ruling?.cell && <option value="justify">⇔ {t('editor.textAlign.justify')}</option>}
          </select>
        </label>
      </div>
      <label className="field">
        <span>{t('editor.variation')}</span>
        <select className="input small" value={obj.variation.preset} disabled={locked} onChange={(e) => upd({ variation: { ...obj.variation, preset: e.currentTarget.value as VariationPreset } })}>
          {PRESETS.map((p) => (
            <option key={p} value={p}>
              {t(`hw.preset.${p}` as MessageKey)}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>
          {t('editor.intensity')} · {obj.variation.intensity.toFixed(2)}
        </span>
        <input
          type="range"
          min={0}
          max={2}
          step={0.05}
          value={obj.variation.intensity}
          disabled={locked || obj.variation.preset === 'exact'}
          onChange={(e) => upd({ variation: { ...obj.variation, intensity: Number(e.currentTarget.value) } }, `int:${obj.id}`)}
        />
      </label>
      <div className="btn-row">
        <span className="field-label">{t('editor.seed')}</span>
        <span className="mono">{obj.variation.seed}</span>
        <button className="icon-btn small" disabled={locked || obj.variation.preset === 'exact'} title={t('editor.newSeed')} aria-label={t('editor.newSeed')} onClick={() => upd({ variation: { ...obj.variation, seed: Math.floor(Math.random() * 1e9) } })}>
          <Dices size={15} />
        </button>
      </div>
      {obj.variation.preset === 'exact' && <p className="hint">{t('editor.exactHint')}</p>}
      {(japanese || obj.ruby === false) && (
        <>
          <label className="check">
            <input type="checkbox" checked={obj.ruby ?? true} disabled={locked} onChange={(e) => upd({ ruby: e.currentTarget.checked })} />
            {t('editor.ruby')}
          </label>
          <p className="hint">{t('editor.rubyHint')}</p>
        </>
      )}
      {obj.font.kind === 'handwriting' && (
        <label className="check" title={t('editor.connectHint')}>
          <input type="checkbox" checked={!!obj.variation.connect} disabled={locked} onChange={(e) => upd({ variation: { ...obj.variation, connect: e.currentTarget.checked } })} />
          {t('editor.connect')}
        </label>
      )}
    </div>
  );
}

function PageInspector({ ed, page, doc }: { ed: EditorApi; page: Page; doc: InkDocument }) {
  const t = useT();
  const toast = useToast();
  const app = useApp();
  const lang = useLang();
  const [savingPens, setSavingPens] = useState(false);
  const savedPens = app.settings.pens ?? [];
  /** Saved pens this document does not have yet. */
  const addablePens = savedPens.filter((s) => !doc.pens.some((p) => samePen(p, s)));
  const savePen = (pen: InkDocument['pens'][number]) => {
    const name = pen.name.trim() || t('names.newPen', { n: savedPens.length + 1 });
    app
      .updateSettings({ pens: [...savedPens, { id: newId('pen'), name, color: pen.color, width: pen.width }] })
      .then(() => toast(t('editor.penSaved', { name })))
      .catch((e: unknown) => toast(errorMessage(e), 'err'));
  };
  const plotGuides = () => {
    // Ids are made outside the recipe: recipes must be pure.
    const layer = createLayer(t('editor.guidesLayer'));
    layer.objects = marksToPaths(page.marks ?? []);
    ed.change((d, s) => updatePage(d, s.pageIndex, (p) => ({ ...p, marks: [], layers: [...p.layers, layer] })));
    toast(t('editor.guidesAdded'));
  };
  const setPage = (fn: (p: Page) => Page, key?: string) => ed.change((d, s) => updatePage(d, s.pageIndex, fn), key ? { key } : {});
  const paper = findPaperSize(page.width, page.height);
  const landscape = page.width > page.height;
  const setPens = (pens: InkDocument['pens'], key?: string) => ed.change((d) => ({ ...d, pens }), key ? { key } : {});
  const usedPens = useMemo(() => {
    const used = new Set<string>();
    const visit = (o: DocObject) => {
      if (o.penId) used.add(o.penId);
      if (o.type === 'group') o.children.forEach(visit);
    };
    for (const p of doc.pages) for (const l of p.layers) {
      if (l.penId) used.add(l.penId);
      l.objects.forEach(visit);
    }
    return used;
  }, [doc.pages]);
  return (
    <div>
      <div className="panel-section">
        <div className="panel-title">{t('editor.pageSetup')}</div>
        <p className="muted" style={{ fontSize: 12.5 }}>
          {t('editor.nothingSelectedHint')}
        </p>
        <label className="field">
          <span>{t('home.paper')}</span>
          <select
            className="input small"
            value={paper ? paper.size.id : 'custom'}
            onChange={(e) => {
              const s = PAPER_SIZES.find((x) => x.id === e.currentTarget.value);
              if (s) setPage((p) => ({ ...p, width: landscape ? s.height : s.width, height: landscape ? s.width : s.height }));
            }}
          >
            {PAPER_SIZES.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label} ({s.width} × {s.height})
              </option>
            ))}
            {!paper && <option value="custom">{t('home.custom')}</option>}
          </select>
        </label>
        <Seg
          label={t('home.orientation')}
          value={landscape ? 'l' : 'p'}
          options={[
            { value: 'p', label: t('home.portrait') },
            { value: 'l', label: t('home.landscape') },
          ]}
          onChange={(v) => {
            if ((v === 'l') !== landscape) setPage((p) => ({ ...p, width: p.height, height: p.width }));
          }}
        />
        <div className="grid2">
          <NumField label="W" value={page.width} min={10} max={2000} suffix="mm" onChange={(v) => v !== null && setPage((p) => ({ ...p, width: v }))} />
          <NumField label="H" value={page.height} min={10} max={2000} suffix="mm" onChange={(v) => v !== null && setPage((p) => ({ ...p, height: v }))} />
        </div>
        <div className="field-label">{t('editor.margins')}</div>
        <div className="grid2">
          {(['top', 'right', 'bottom', 'left'] as const).map((k) => (
            <NumField key={k} label={[...t(`editor.margin.${k}`)][0]!.toUpperCase()} title={t(`editor.margin.${k}`)} value={page.margins[k]} min={0} max={500} suffix="mm" onChange={(v) => v !== null && setPage((p) => ({ ...p, margins: { ...p.margins, [k]: v } }))} />
          ))}
        </div>
        <label className="field">
          <span>{t('editor.background')}</span>
          <select className="input small" value={page.background.kind} onChange={(e) => setPage((p) => ({ ...p, background: { ...p.background, kind: e.currentTarget.value as Page['background']['kind'] } }))}>
            {(['none', 'grid', 'lines', 'dots'] as const).map((k) => (
              <option key={k} value={k}>
                {t(`editor.bg.${k}`)}
              </option>
            ))}
          </select>
        </label>
        {page.background.kind !== 'none' && (
          <NumField label="↕" value={page.background.spacing} min={2} max={50} step={0.5} suffix="mm" title={t('editor.bgSpacing')} onChange={(v) => v !== null && setPage((p) => ({ ...p, background: { ...p.background, spacing: v } }))} />
        )}
        <p className="faint" style={{ fontSize: 12 }}>
          {t('editor.guidesHint')}
        </p>
        {page.marks && page.marks.length > 0 && (
          <>
            <p className="faint" style={{ fontSize: 12 }}>
              {t('editor.templateGuides')}
            </p>
            <button className="btn small" onClick={plotGuides}>
              {t('editor.plotGuides')}
            </button>
          </>
        )}
      </div>
      {doc.letter && (
        <div className="panel-section">
          <p className="faint" style={{ fontSize: 12.5 }}>
            {t('letter.madeHere')}
          </p>
          <button className="btn small" onClick={() => navigate({ name: 'letter', id: doc.id })}>
            {t('letter.edit')}
          </button>
        </div>
      )}
      <div className="panel-section">
        <div className="panel-title">
          <span>{t('editor.pens')}</span>
          <span style={{ flex: 1 }} />
          <button className="icon-btn small" title={t('editor.savePens')} aria-label={t('editor.savePens')} onClick={() => setSavingPens(true)} data-testid="save-pens">
            <BookmarkPlus size={15} />
          </button>
          <button
            className="icon-btn small"
            title={t('editor.addPen')}
            aria-label={t('editor.addPen')}
            disabled={doc.pens.length >= 64}
            onClick={() => setPens([...doc.pens, { id: newId('pen'), name: t('names.newPen', { n: doc.pens.length + 1 }), color: '#2f5bd3', width: 0.4 }])}
          >
            <Plus size={15} />
          </button>
        </div>
        {doc.pens.map((pen, i) => (
          <div key={pen.id} style={{ display: 'grid', gridTemplateColumns: '28px 1fr 64px 26px', gap: 4, alignItems: 'center' }}>
            <input
              type="color"
              value={pen.color}
              aria-label={t('editor.penColour', { name: pen.name })}
              style={{ width: 26, height: 26, border: 0, padding: 0, background: 'none' }}
              onChange={(e) => {
                const color = e.currentTarget.value;
                setPens(doc.pens.map((p) => (p.id === pen.id ? { ...p, color } : p)), `pencolor:${pen.id}`);
              }}
            />
            <input className="input small" value={pen.name} aria-label={t('common.name')} onChange={(e) => {
              const name = e.currentTarget.value;
              setPens(doc.pens.map((p) => (p.id === pen.id ? { ...p, name } : p)), `penname:${pen.id}`);
            }} />
            <NumField value={pen.width} min={0.05} max={5} step={0.05} suffix="mm" title={t('editor.penWidth')} onChange={(v) => v !== null && setPens(doc.pens.map((p) => (p.id === pen.id ? { ...p, width: v } : p)))} />
            <button
              className="icon-btn small"
              aria-label={t('common.delete')}
              title={t('common.delete')}
              disabled={doc.pens.length <= 1 || usedPens.has(pen.id) || i === 0}
              onClick={() => setPens(doc.pens.filter((p) => p.id !== pen.id))}
            >
              <Trash2 size={14} />
            </button>
          </div>
        ))}
        {addablePens.length > 0 && (
          <select
            className="input small"
            value=""
            aria-label={t('editor.addSavedPen')}
            disabled={doc.pens.length >= 64}
            onChange={(e) => {
              const pen = addablePens.find((p) => p.id === e.currentTarget.value);
              if (pen) setPens([...doc.pens, { ...pen, id: newId('pen') }]);
            }}
            data-testid="add-saved-pen"
          >
            <option value="">{t('editor.addSavedPen')}</option>
            {addablePens.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} · {p.color} · {formatNumber(lang, p.width, 2)} mm
              </option>
            ))}
          </select>
        )}
        {savingPens && (
          <Dialog
            title={t('editor.savePens')}
            onClose={() => setSavingPens(false)}
            footer={
              <button className="btn" onClick={() => setSavingPens(false)}>
                {t('common.close')}
              </button>
            }
          >
            <p className="muted" style={{ marginTop: 0 }}>{t('editor.savePensHint')}</p>
            <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 6 }}>
              {doc.pens.map((pen) => {
                const saved = savedPens.some((s) => samePen(s, pen));
                return (
                  <li key={pen.id} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span aria-hidden="true" style={{ width: 16, height: 16, borderRadius: 4, background: pen.color, border: '1px solid var(--border)', flex: 'none' }} />
                    <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{pen.name}</span>
                    <span className="faint mono" style={{ fontSize: 12 }}>{formatNumber(lang, pen.width, 2)} mm</span>
                    <button
                      className="btn small"
                      disabled={saved || savedPens.length >= MAX_SAVED_PENS}
                      aria-label={saved ? t('editor.penIsSaved') : t('editor.savePen', { name: pen.name })}
                      onClick={() => savePen(pen)}
                      data-testid="save-pen"
                    >
                      {saved ? t('editor.penSavedShort') : t('common.save')}
                    </button>
                  </li>
                );
              })}
            </ul>
          </Dialog>
        )}
      </div>
    </div>
  );
}
