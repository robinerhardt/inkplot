// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Eraser, Pencil, Plus, Scissors, SkipForward, Trash2, Undo2 } from 'lucide-react';
import {
  applySegmentation,
  autoSegment,
  BUILTIN_COLLECTIONS,
  captureTarget,
  cellSegmentation,
  charClass,
  documentText,
  isCellClass,
  makeCustomCollection,
  newId,
  normalizeCapture,
  samplesFromSegments,
  suggestCaptures,
  suggestPhrases,
  textUsage,
  typicalWidth,
  writtenGraphemes,
  type CaptureSuggestion,
  type CustomCollection,
  type HandwritingProfile,
  type HandwritingSample,
  type HandwritingStyle,
  type Segmentation,
} from '@inkplot/core';
import { api } from '../api';
import { textLang, useT, type MessageKey } from '../i18n';
import { useApp } from '../store';
import { ImportStyle } from '../editor/AssignStrokes';
import { ImportDialog } from '../components/ImportDialog';
import { Dialog, errorMessage, pickFile, Notice, useConfirm, useToast } from '../ui';
import { SegmentEditor, segmentColor } from '../components/SegmentEditor';
import { StrokeOrder } from '../components/StrokeOrder';
import { capturePointer, isPalm, penExtras } from '../pen';

/** How the pad is laid out for the current text. */
type Mode = 'single' | 'cell' | 'cells' | 'line';
type Cell = { left: number; top: number; size: number };
const GROUPS = ['latin', 'japanese', 'kanji'] as const;
const CAPTURED = { type: 'capture', exact: true } as const;

/**
 * Training: pick a collection (Latin sets, kana, kanji by grade, your own collections or the
 * characters of a document), see what to capture next, and write single characters,
 * kanji and kana in a square cell, or whole words and sentences that are split into
 * characters afterwards.
 */
export function CaptureView({
  profile,
  style,
  onSave,
  onSaveProfile,
  initialCustom,
}: {
  profile: HandwritingProfile;
  style: HandwritingStyle;
  onSave: (s: HandwritingStyle) => Promise<unknown>;
  onSaveProfile: (p: HandwritingProfile) => Promise<unknown>;
  initialCustom?: string;
}) {
  const t = useT();
  const app = useApp();
  const toast = useToast();
  const confirm = useConfirm();
  const [file, setFile] = useState<File | null>(null);
  const [source, setSource] = useState(app.settings.language === 'ja' ? 'set:hiragana' : 'set:lowercase');
  const [doc, setDoc] = useState<{ id: string; text: string } | null>(null);
  const docRequest = useRef(0);
  const [editing, setEditing] = useState<CustomCollection | 'new' | null>(null);
  const collections = useMemo(() => profile.collections ?? [], [profile.collections]);
  const [kind, sourceId] = [source.slice(0, 3), source.slice(4)];

  const docText = kind === 'doc' && doc?.id === sourceId ? doc.text : null;
  const uses = useMemo(() => (docText !== null ? textUsage(docText) : null), [docText]);
  const chars = useMemo<readonly string[]>(() => {
    if (kind === 'set') return BUILTIN_COLLECTIONS.find((c) => c.id === sourceId)?.chars ?? [];
    if (kind === 'col') return collections.find((c) => c.id === sourceId)?.chars ?? [];
    return uses ? [...uses.keys()] : [];
  }, [kind, sourceId, collections, uses]);

  const [target, setTarget] = useState(source === 'set:hiragana' ? 'あ' : 'a');
  const [custom, setCustom] = useState(initialCustom ?? '');
  const [autoAdvance, setAutoAdvance] = useState(true);
  const [strokes, setStrokes] = useState<number[][][]>([]);
  const [seg, setSeg] = useState<Segmentation | null>(null);
  const [keepWhole, setKeepWhole] = useState(true);
  const [hasPressure, setHasPressure] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const drawing = useRef<{ id: number; t0: number; type: string } | null>(null);
  const captureStart = useRef(0);
  const [size, setSize] = useState({ w: 800, h: 360 });

  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const s of style.samples) m.set(s.grapheme, (m.get(s.grapheme) ?? 0) + 1);
    return m;
  }, [style.samples]);
  const suggestions = useMemo(
    () => (docText !== null ? suggestCaptures(style, { text: docText }, 16) : kind !== 'doc' ? suggestCaptures(style, { chars }, 16) : []),
    [style, docText, chars, kind],
  );
  const phrases = useMemo(() => (docText !== null ? suggestPhrases(style, docText, 6) : []), [style, docText]);

  const current = (custom.trim() || target).normalize('NFC');
  const written = useMemo(() => writtenGraphemes(current).graphemes, [current]);
  const cellChar = (g: string) => isCellClass(charClass(g));
  const mode: Mode = written.length <= 1 ? (cellChar(written[0] ?? current) ? 'cell' : 'single') : written.every(cellChar) ? 'cells' : 'line';
  /** Stroke count of the character in the user's KanjiVG copy (0 if it has none), for the stroke-order hint. */
  const orderStrokes = app.kanjiVg?.glyphs[current]?.length ?? 0;

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [seg]);

  const m = style.metrics;
  const baselineY = size.h * 0.64;
  const xHeightPx = size.h * 0.2;
  const unit = xHeightPx / m.xHeight;
  const cells = useMemo<Cell[]>(() => {
    if (mode === 'cell') {
      const s = Math.min(size.h * 0.86, size.w - 16);
      return [{ left: (size.w - s) / 2, top: (size.h - s) / 2, size: s }];
    }
    if (mode !== 'cells') return [];
    const s = Math.min(size.h * 0.86, (size.w - 16) / written.length);
    const left0 = (size.w - written.length * s) / 2;
    return written.map((_, i) => ({ left: left0 + i * s, top: (size.h - s) / 2, size: s }));
  }, [mode, written, size]);
  // In a row of cells each stroke shows the colour of the cell it counts for.
  const strokeColors = useMemo(() => {
    if (mode !== 'cells' || !strokes.length) return null;
    const cs = cellSegmentation(current, cells.map((c) => [c.left, c.left + c.size] as const));
    const colors: string[] = [];
    for (const p of applySegmentation(strokes, cs)) for (const k of p.sources) colors[k] = segmentColor(p.index);
    return colors;
  }, [mode, strokes, current, cells]);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.round(size.w * dpr);
    c.height = Math.round(size.h * dpr);
    const ctx = c.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.w, size.h);
    const line = (x0: number, y0: number, x1: number, y1: number, color: string, dash: number[] = []) => {
      ctx.strokeStyle = color;
      ctx.setLineDash(dash);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    };
    if (cells.length) {
      for (const cell of cells) {
        ctx.setLineDash([]);
        ctx.strokeStyle = '#9fb3d6';
        ctx.lineWidth = 1.2;
        ctx.strokeRect(cell.left, cell.top, cell.size, cell.size);
        line(cell.left + cell.size / 2, cell.top, cell.left + cell.size / 2, cell.top + cell.size, '#d8dee8', [4, 4]);
        line(cell.left, cell.top + cell.size / 2, cell.left + cell.size, cell.top + cell.size / 2, '#d8dee8', [4, 4]);
      }
    } else {
      line(0, baselineY - m.ascender * unit, size.w, baselineY - m.ascender * unit, '#d8dee8', [4, 4]);
      line(0, baselineY - m.capHeight * unit, size.w, baselineY - m.capHeight * unit, '#c9d3e2', [2, 4]);
      line(0, baselineY - xHeightPx, size.w, baselineY - xHeightPx, '#8fb0e6', [6, 4]);
      line(0, baselineY, size.w, baselineY, '#2f5bd3');
      line(0, baselineY + m.descender * unit, size.w, baselineY + m.descender * unit, '#d8dee8', [4, 4]);
    }
    ctx.setLineDash([]);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    strokes.forEach((s, k) => {
      ctx.strokeStyle = ctx.fillStyle = strokeColors?.[k] ?? '#1b1f27';
      for (let i = 1; i < s.length; i++) {
        const p = s[i]!;
        ctx.lineWidth = p.length > 3 ? 1 + 3 * p[3]! : 2.2;
        ctx.beginPath();
        ctx.moveTo(s[i - 1]![0]!, s[i - 1]![1]!);
        ctx.lineTo(p[0]!, p[1]!);
        ctx.stroke();
      }
      if (s.length === 1) {
        ctx.beginPath();
        ctx.arc(s[0]![0]!, s[0]![1]!, 1.5, 0, Math.PI * 2);
        ctx.fill();
      }
    });
  }, [strokes, strokeColors, size, baselineY, xHeightPx, unit, m, cells, seg]);

  const point = (e: PointerEvent): number[] => {
    const r = canvasRef.current!.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top, Math.round(e.timeStamp - (drawing.current?.t0 ?? e.timeStamp)), ...penExtras(e)];
  };

  const reset = () => {
    setStrokes([]);
    setSeg(null);
  };
  const choose = (g: string) => {
    setCustom('');
    setTarget(g);
    reset();
  };
  const selectSource = (v: string) => {
    const n = ++docRequest.current;
    setDoc(null);
    setSource(v);
    reset();
    setCustom('');
    const [k, id] = [v.slice(0, 3), v.slice(4)];
    if (k === 'set') setTarget(BUILTIN_COLLECTIONS.find((c) => c.id === id)?.chars[0] ?? 'a');
    else if (k === 'col') setTarget(collections.find((c) => c.id === id)?.chars[0] ?? 'a');
    else {
      api.documents
        .get(id)
        .then((d) => {
          if (n !== docRequest.current) return;
          const text = documentText(d);
          setDoc({ id, text });
          const first = suggestCaptures(style, { text }, 1)[0]?.grapheme ?? [...textUsage(text).keys()][0];
          if (first) setTarget(first);
        })
        .catch((e) => {
          if (n !== docRequest.current) return;
          selectSource(app.settings.language === 'ja' ? 'set:hiragana' : 'set:lowercase');
          toast(errorMessage(e), 'err');
        });
    }
  };
  const advance = () => {
    const i = chars.indexOf(target);
    setTarget(chars[(i + 1) % chars.length] ?? target);
    reset();
  };
  const store = async (samples: HandwritingSample[], message: string, empty: string[] = []) => {
    await onSave({ ...style, samples: [...style.samples, ...samples] });
    toast(message);
    if (empty.length) toast(t('hw.emptyParts', { g: empty.join(' ') }), 'err');
  };

  const saveOne = async () => {
    try {
      const guide = mode === 'cell' ? { cell: cells[0]! } : { baselineY, xHeightPx };
      await store([normalizeCapture(strokes, guide, style.metrics, current)], `${t('hw.saved')}: ${current}`);
      reset();
      if (autoAdvance && !custom.trim()) advance();
    } catch (e) {
      toast(errorMessage(e), 'err');
    }
  };
  const saveCells = async () => {
    try {
      const cs = cellSegmentation(current, cells.map((c) => [c.left, c.left + c.size] as const));
      const { samples, empty } = samplesFromSegments(applySegmentation(strokes, cs), cs, { cells }, style.metrics, CAPTURED);
      if (!samples.length) throw new Error(t('hw.nothingWritten'));
      await store(samples, t('hw.savedParts', { n: samples.length }), empty);
      reset();
    } catch (e) {
      toast(errorMessage(e), 'err');
    }
  };
  const widthOf = (g: string) => {
    const own = style.samples.filter((s) => s.grapheme === g && s.kind === 'glyph');
    if (!own.length || cellChar(g)) return typicalWidth(g);
    return own.reduce((a, s) => a + s.advance, 0) / own.length / m.xHeight + 0.15;
  };
  const split = () => {
    try {
      setSeg(autoSegment(strokes, current, { xHeight: xHeightPx, widthOf }));
      setKeepWhole(!/\s/u.test(current) && written.length <= 12);
    } catch (e) {
      toast(errorMessage(e), 'err');
    }
  };
  const saveSplit = async () => {
    if (!seg) return;
    try {
      const frame = { baselineY, xHeightPx };
      const { samples, empty } = samplesFromSegments(applySegmentation(strokes, seg), seg, frame, style.metrics, CAPTURED);
      const all = keepWhole ? [...samples, normalizeCapture(strokes, frame, style.metrics, current)] : samples;
      await store(all, t('hw.savedParts', { n: samples.length }), empty);
      reset();
    } catch (e) {
      toast(errorMessage(e), 'err');
    }
  };

  const saveCollection = async (name: string, text: string) => {
    const id = editing && editing !== 'new' ? editing.id : newId('col');
    const col = makeCustomCollection(id, name, text);
    await onSaveProfile({ ...profile, collections: [...collections.filter((c) => c.id !== id), col] });
    setEditing(null);
    setSource(`col:${id}`);
    setTarget(col.chars[0] ?? 'a');
    reset();
  };
  const deleteCollection = async (col: CustomCollection) => {
    if (!(await confirm(t('common.confirmDelete', { name: col.name }), { danger: true }))) return;
    await onSaveProfile({ ...profile, collections: collections.filter((c) => c.id !== col.id) });
    setEditing(null);
    selectSource('set:lowercase');
  };
  const reason = (s: CaptureSuggestion) => t(`hw.reason.${s.reason}` as MessageKey, { n: s.count, m: s.target });
  const selectedCollection = kind === 'col' ? collections.find((c) => c.id === sourceId) : undefined;
  const loadingDoc = kind === 'doc' && docText === null;
  const guidance = mode === 'cell' ? t('hw.cellHint') : mode === 'cells' ? t('hw.cellsHint') : mode === 'line' ? t('hw.wordHint') : null;

  return (
    <div className="section">
      <div className="card section">
        <div className="btn-row">
          <label className="field-label" htmlFor="capture-set">{t('hw.charSet')}</label>
          <select id="capture-set" className="input small" style={{ width: 240 }} value={source} onChange={(e) => selectSource(e.currentTarget.value)} aria-label={t('hw.charSet')}>
            {GROUPS.map((g) => (
              <optgroup key={g} label={t(`hw.group.${g}` as MessageKey)}>
                {BUILTIN_COLLECTIONS.filter((c) => c.group === g).map((c) => (
                  <option key={c.id} value={`set:${c.id}`}>
                    {t(`hw.set.${c.id}` as MessageKey)} ({c.chars.length})
                  </option>
                ))}
              </optgroup>
            ))}
            {collections.length > 0 && (
              <optgroup label={t('hw.group.custom')}>
                {collections.map((c) => (
                  <option key={c.id} value={`col:${c.id}`}>
                    {c.name} ({c.chars.length})
                  </option>
                ))}
              </optgroup>
            )}
            {app.documents.length > 0 && (
              <optgroup label={t('hw.group.documents')}>
                {app.documents.map((d) => (
                  <option key={d.id} value={`doc:${d.id}`}>
                    {d.name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
          <button className="btn small" data-testid="import-handwriting" onClick={async () => setFile(await pickFile('.goodnotes,.pdf,.png,.jpg,.jpeg'))}>
            {t('import.handwriting')}
          </button>
          {file && <ImportStyle.Provider value={profile.id + ':' + style.id}>
            <ImportDialog file={file} onClose={() => setFile(null)} />
          </ImportStyle.Provider>}
          {selectedCollection && (
            <button className="btn small ghost" onClick={() => setEditing(selectedCollection)}>
              <Pencil size={14} /> {t('hw.editCollection')}
            </button>
          )}
          <button className="btn small ghost" onClick={() => setEditing('new')}>
            <Plus size={14} /> {t('hw.newCollection')}
          </button>
          <input
            className="input small"
            style={{ width: 220 }}
            aria-label={t('hw.custom')} placeholder={t('hw.custom')}
            value={custom}
            maxLength={64}
            onChange={(e) => {
              setCustom(e.currentTarget.value);
              reset();
            }}
            onKeyDown={(e) => e.stopPropagation()}
          />
          <label className="check" style={{ fontSize: 13 }}>
            <input type="checkbox" checked={autoAdvance} onChange={(e) => setAutoAdvance(e.currentTarget.checked)} />
            {t('hw.autoAdvance')}
          </label>
        </div>
        {loadingDoc ? (
          <p className="faint">{t('hw.loadingDoc')}</p>
        ) : kind === 'doc' && !chars.length ? (
          <Notice>{t('hw.noText')}</Notice>
        ) : suggestions.length > 0 ? (
          <div className="btn-row" aria-label={t('hw.captureNext')}>
            <span className="field-label">{t('hw.captureNext')}</span>
            {suggestions.map((s) => (
              <button key={s.grapheme} className={`chip ${s.reason}`} title={reason(s)} onClick={() => choose(s.grapheme)}>
                {s.grapheme}
                <small>
                  {s.count}/{s.target}
                </small>
              </button>
            ))}
          </div>
        ) : (
          chars.length > 0 && <p className="faint">{t('hw.allCaptured')}</p>
        )}
        {phrases.length > 0 && (
          <div className="btn-row">
            <span className="field-label">{t('hw.phrases')}</span>
            {phrases.map((p) => (
              <button
                key={p}
                className="chip"
                onClick={() => {
                  setCustom(p);
                  reset();
                }}
              >
                {p}
              </button>
            ))}
          </div>
        )}
        <div className="char-grid" role="group" aria-label={t('hw.charSet')}>
          {chars.map((ch) => {
            const n = counts.get(ch) ?? 0;
            const goal = captureTarget(ch, uses?.get(ch) ?? 0);
            const on = ch === target && !custom.trim();
            return (
              <button
                key={ch}
                aria-pressed={on}
                className={`char-cell ${n === 0 ? 'missing' : n >= goal ? 'good' : ''}`}
                lang={textLang(ch)}
                onClick={() => choose(ch)}
                style={[...ch].length > 1 ? { fontSize: 13 } : undefined}
              >
                {ch}
                <span className="count">{n}</span>
              </button>
            );
          })}
        </div>
      </div>
      <div className="card section" hidden={kind === 'doc' && !chars.length}>
        <div className="btn-row" style={{ justifyContent: 'space-between' }}>
          <div className="btn-row">
            <span className="target-glyph" aria-live="polite" lang={textLang(current)} style={written.length > 2 ? { fontSize: 24 } : undefined}>
              {current}
            </span>
            {mode === 'cell' && orderStrokes > 0 && app.kanjiVg && <StrokeOrder font={app.kanjiVg} ch={current} />}
            <div>
              <div>{mode === 'single' ? t('hw.writeHere', { g: current }) : guidance}</div>
              <div className="faint" style={{ fontSize: 12 }}>
                {written.length <= 1 && <>{t('hw.variants', { n: counts.get(current) ?? 0 })} · </>}
                {mode === 'cell' && orderStrokes > 0 && <>{t('hw.strokeCount', { m: strokes.length, n: orderStrokes })} · </>}
                {hasPressure ? t('hw.pressure') : t('hw.noPressure')}
              </div>
            </div>
          </div>
          <div className="btn-row">
            {seg ? (
              <>
                <button className="btn small" onClick={() => setSeg(null)}>
                  <ArrowLeft size={14} /> {t('hw.backToWriting')}
                </button>
                <label className="check" style={{ fontSize: 13 }}>
                  <input type="checkbox" checked={keepWhole} onChange={(e) => setKeepWhole(e.currentTarget.checked)} />
                  {t('hw.keepWhole')}
                </label>
                <button className="btn small primary" onClick={saveSplit} data-testid="save-parts">
                  {t('hw.saveParts', { n: seg.graphemes.length })}
                </button>
              </>
            ) : (
              <>
                <button className="btn small" disabled={!strokes.length} onClick={() => setStrokes((s) => s.slice(0, -1))}>
                  <Undo2 size={14} /> {t('hw.undoStroke')}
                </button>
                <button className="btn small" disabled={!strokes.length} onClick={() => setStrokes([])}>
                  <Eraser size={14} /> {t('hw.clear')}
                </button>
                {!custom.trim() && (
                  <button className="btn small" onClick={advance}>
                    <SkipForward size={14} /> {t('hw.skip')}
                  </button>
                )}
                {mode === 'line' ? (
                  <>
                    <button className="btn small" disabled={!strokes.length} onClick={saveOne}>
                      {t('hw.saveWhole')}
                    </button>
                    <button className="btn small primary" disabled={!strokes.length} onClick={split} data-testid="split">
                      <Scissors size={14} /> {t('hw.split')}
                    </button>
                  </>
                ) : (
                  <button className="btn small primary" disabled={!strokes.length} onClick={mode === 'cells' ? saveCells : saveOne} data-testid="save-sample">
                    {mode === 'cells' ? t('hw.saveParts', { n: written.length }) : t('hw.saveSample')}
                  </button>
                )}
              </>
            )}
          </div>
        </div>
        {mode === 'cells' && cells[0] && cells[0].size < 56 && <Notice kind="info">{t('hw.cellsSmall')}</Notice>}
        {seg ? (
          <SegmentEditor strokes={strokes} seg={seg} onChange={setSeg} viewBox={{ x: 0, y: 0, w: size.w, h: size.h }} lineWidth={2.2} height={size.h}>
            {[
              [baselineY - xHeightPx, '#8fb0e6'],
              [baselineY, '#2f5bd3'],
            ].map(([y, c]) => (
              <line key={c} x1={0} x2={size.w} y1={y} y2={y} stroke={c as string} strokeWidth={1} />
            ))}
          </SegmentEditor>
        ) : (
          <div ref={wrapRef} className="capture-pad" data-testid="capture-pad">
            <canvas
              aria-label={t('hw.writeHere', { g: current })}
              ref={canvasRef}
              style={{ width: size.w, height: size.h }}
              onPointerDown={(e) => {
                if (e.button !== 0 && e.pointerType === 'mouse') return;
                if (isPalm(e.nativeEvent)) return;
                let before = strokes.length;
                if (drawing.current) {
                  // A pen coming down while a finger draws: that finger was the palm, so its stroke goes.
                  if (e.pointerType !== 'pen' || drawing.current.type !== 'touch') return;
                  setStrokes((s) => s.slice(0, -1));
                  before--;
                }
                capturePointer(e.currentTarget, e.pointerId);
                // Times are relative to the first stroke of the sample, so pauses between strokes are kept.
                if (!before) captureStart.current = e.timeStamp;
                drawing.current = { id: e.pointerId, t0: captureStart.current, type: e.pointerType };
                if (e.pointerType === 'pen') setHasPressure(true);
                setStrokes((s) => [...s, [point(e.nativeEvent)]]);
              }}
              onPointerMove={(e) => {
                if (drawing.current?.id !== e.pointerId) return;
                const evs = e.nativeEvent.getCoalescedEvents?.() ?? [e.nativeEvent];
                const pts = (evs.length ? evs : [e.nativeEvent]).map(point);
                setStrokes((s) => {
                  const copy = s.slice();
                  copy[copy.length - 1] = [...copy[copy.length - 1]!, ...pts];
                  return copy;
                });
              }}
              onPointerUp={(e) => {
                if (drawing.current?.id === e.pointerId) drawing.current = null;
              }}
              onPointerCancel={(e) => {
                if (drawing.current?.id === e.pointerId) drawing.current = null;
              }}
            />
          </div>
        )}
      </div>
      {editing && (
        <CollectionDialog
          initial={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSave={saveCollection}
          onDelete={editing === 'new' ? undefined : () => deleteCollection(editing)}
        />
      )}
    </div>
  );
}

function CollectionDialog({
  initial,
  onClose,
  onSave,
  onDelete,
}: {
  initial: CustomCollection | null;
  onClose: () => void;
  onSave: (name: string, text: string) => Promise<void>;
  onDelete?: () => Promise<void>;
}) {
  const t = useT();
  const toast = useToast();
  const [name, setName] = useState(initial?.name ?? '');
  const [text, setText] = useState(initial?.chars.join('') ?? '');
  const n = useMemo(() => textUsage(text).size, [text]);
  const save = () => onSave(name, text).catch((e) => toast(errorMessage(e), 'err'));
  return (
    <Dialog
      title={initial ? t('hw.editCollection') : t('hw.newCollection')}
      onClose={onClose}
      footer={
        <>
          {onDelete && (
            <button className="btn danger" style={{ marginRight: 'auto' }} onClick={() => void onDelete()}>
              <Trash2 size={14} /> {t('hw.deleteCollection')}
            </button>
          )}
          <button className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button className="btn primary" disabled={!name.trim() || n === 0} onClick={save}>
            {t('common.save')}
          </button>
        </>
      }
    >
      <label className="field">
        <span>{t('common.name')}</span>
        <input className="input" value={name} maxLength={200} onChange={(e) => setName(e.currentTarget.value)} onKeyDown={(e) => e.stopPropagation()} autoFocus />
      </label>
      <label className="field">
        <span>{t('hw.collectionChars')}</span>
        <textarea className="input" rows={6} value={text} onChange={(e) => setText(e.currentTarget.value)} onKeyDown={(e) => e.stopPropagation()} />
      </label>
      <p className="faint" style={{ fontSize: 12 }}>
        {t('hw.collectionHint', { n })}
      </p>
    </Dialog>
  );
}
