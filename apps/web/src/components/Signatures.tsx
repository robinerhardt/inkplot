// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useRef, useState } from 'react';
import { Eraser, Plus, Trash2, Undo2 } from 'lucide-react';
import { apply, newId, normalizeSignatureStrokes, SIGNATURE_FORMAT, SIGNATURE_VERSION, transformMatrix, type InkObject, type InkStroke, type SignatureRecord, type SignatureSummary } from '@inkplot/core';
import { api } from '../api';
import { formatDay, useLang, useT } from '../i18n';
import { capturePointer, isPalm } from '../pen';
import { Dialog, Empty, errorMessage, Notice, NumField, Seg, useConfirm, useToast } from '../ui';

/** Strokes of the given ink objects in page mm, in their order, ready to become a signature. */
export function inkStrokesOnPage(objs: readonly InkObject[]): number[][][] {
  return objs.flatMap((o) => {
    const m = transformMatrix(o.transform);
    return o.strokes.map((s) => s.points.map((p) => [...apply(m, [p[0], p[1]]), ...p.slice(2)]));
  });
}

function boundsOf(strokes: readonly (readonly number[])[][]) {
  const pts = strokes.flat();
  const xs = pts.map((p) => p[0]!);
  const ys = pts.map((p) => p[1]!);
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}

/** Strokes drawn as an SVG, fitted to the box. */
export function SignaturePreview({ strokes, height = 56 }: { strokes: readonly (InkStroke | readonly (readonly number[])[])[]; height?: number }) {
  const lines = strokes.map((s) => ('points' in s ? s.points : s) as readonly (readonly number[])[]);
  if (!lines.flat().length) return <svg height={height} />;
  const b = boundsOf(lines as (readonly number[])[][]);
  const pad = Math.max(b.maxX - b.minX, b.maxY - b.minY, 1) * 0.04;
  const w = b.maxX - b.minX + pad * 2;
  const h = b.maxY - b.minY + pad * 2;
  return (
    <svg className="signature-preview" viewBox={`${b.minX - pad} ${b.minY - pad} ${w} ${h}`} height={height} width={Math.min(320, (height * w) / Math.max(h, 1e-6))} aria-hidden="true">
      {lines.map((s, i) => (
        <polyline key={i} points={s.map((p) => `${p[0]},${p[1]}`).join(' ')} fill="none" stroke="currentColor" strokeWidth={Math.max(w, h) / 120} strokeLinecap="round" strokeLinejoin="round" />
      ))}
    </svg>
  );
}

/**
 * A pad for writing a signature with a pen, finger or mouse. Points are `[x, y, t, pressure?]` in
 * CSS pixels; pressure only comes from a stylus. Touches follow the device's palm rejection
 * setting (see pen.ts), as in the editor and the capture pad.
 */
export function SignaturePad({ strokes, onChange }: { strokes: number[][][]; onChange: (s: number[][][]) => void }) {
  const t = useT();
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const current = useRef<{ id: number; type: string; points: number[][] } | null>(null);
  const t0 = useRef<number | null>(null);
  const [width, setWidth] = useState(520);
  const height = 190;

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(Math.max(240, Math.floor(el.clientWidth))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const draw = (extra?: number[][]) => {
    const c = canvas.current;
    const ctx = c?.getContext('2d');
    if (!c || !ctx) return;
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.strokeStyle = '#c9d3e2';
    ctx.setLineDash([6, 5]);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(16, height * 0.72);
    ctx.lineTo(width - 16, height * 0.72);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = ctx.fillStyle = '#1b1f27';
    for (const s of extra ? [...strokes, extra] : strokes) {
      if (s.length === 1) {
        ctx.beginPath();
        ctx.arc(s[0]![0]!, s[0]![1]!, 1.4, 0, Math.PI * 2);
        ctx.fill();
      }
      for (let i = 1; i < s.length; i++) {
        const p = s[i]!;
        ctx.lineWidth = p.length > 3 ? 1 + 2.5 * p[3]! : 2;
        ctx.beginPath();
        ctx.moveTo(s[i - 1]![0]!, s[i - 1]![1]!);
        ctx.lineTo(p[0]!, p[1]!);
        ctx.stroke();
      }
    }
  };
  // Redraw whenever the strokes or the size change; drawing in progress is painted by the handlers.
  useEffect(draw);

  const point = (e: PointerEvent): number[] => {
    const r = canvas.current!.getBoundingClientRect();
    t0.current ??= e.timeStamp;
    const p = [Math.round((e.clientX - r.left) * 10) / 10, Math.round((e.clientY - r.top) * 10) / 10, Math.round(e.timeStamp - t0.current)];
    if (e.pointerType === 'pen') p.push(Math.round(e.pressure * 1000) / 1000);
    return p;
  };

  return (
    <div className="signature-pad">
      <div ref={wrap} className="signature-pad-surface">
        <canvas
          ref={canvas}
          width={Math.round(width * (window.devicePixelRatio || 1))}
          height={Math.round(height * (window.devicePixelRatio || 1))}
          style={{ width, height, touchAction: 'none', display: 'block' }}
          aria-label={t('sig.pad')}
          data-testid="signature-pad"
          onPointerDown={(e) => {
            if (isPalm(e.nativeEvent)) return;
            if (e.button !== 0 && e.pointerType === 'mouse') return;
            // A pen replaces a finger stroke in progress (the palm); nothing interrupts a pen stroke.
            if (current.current && (current.current.type === 'pen' || e.pointerType !== 'pen')) return;
            capturePointer(e.currentTarget, e.pointerId);
            current.current = { id: e.pointerId, type: e.pointerType, points: [point(e.nativeEvent)] };
            draw(current.current.points);
          }}
          onPointerMove={(e) => {
            const c = current.current;
            if (!c || c.id !== e.pointerId) return;
            const events = e.nativeEvent.getCoalescedEvents?.() ?? [];
            for (const ev of events.length ? events : [e.nativeEvent]) c.points.push(point(ev));
            draw(c.points);
          }}
          onPointerUp={(e) => {
            const c = current.current;
            if (!c || c.id !== e.pointerId) return;
            current.current = null;
            onChange([...strokes, c.points]);
          }}
          onPointerCancel={() => {
            current.current = null;
            draw();
          }}
        />
      </div>
      <div className="btn-row">
        <button className="btn small" disabled={!strokes.length} onClick={() => onChange(strokes.slice(0, -1))}>
          <Undo2 size={14} /> {t('editor.undo')}
        </button>
        <button className="btn small" disabled={!strokes.length} onClick={() => onChange([])}>
          <Eraser size={14} /> {t('sig.clear')}
        </button>
        <span className="faint" style={{ fontSize: 12 }}>
          {t('sig.padHint')}
        </span>
      </div>
    </div>
  );
}

/**
 * Save a signature: drawn on the pad, or taken from ink in the editor (`initial`, page mm). The
 * signer and the basis of consent are required and stored with it.
 */
export function NewSignatureDialog({ initial, onClose, onSaved }: { initial?: number[][][]; onClose: () => void; onSaved?: (s: SignatureRecord) => void }) {
  const t = useT();
  const toast = useToast();
  const [strokes, setStrokes] = useState<number[][][]>(initial ?? []);
  const natural = initial?.length ? Math.round((boundsOf(initial).maxX - boundsOf(initial).minX) * 10) / 10 : 50;
  const [width, setWidth] = useState(Math.min(200, Math.max(10, natural)));
  const [name, setName] = useState('');
  const [basis, setBasis] = useState<'own' | 'permission'>('own');
  const [signer, setSigner] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ready = strokes.length > 0 && name.trim() && signer.trim() && agreed;

  const save = async () => {
    if (!ready) return;
    setBusy(true);
    try {
      const now = new Date().toISOString();
      const record: SignatureRecord = {
        format: SIGNATURE_FORMAT,
        version: SIGNATURE_VERSION,
        id: newId('sig'),
        name: name.trim(),
        createdAt: now,
        updatedAt: now,
        ...normalizeSignatureStrokes(strokes, width),
        consent: { basis, signer: signer.trim(), at: now },
      };
      await api.signatures.put(record.id, record);
      toast(t('sig.saved', { name: record.name }));
      onSaved?.(record);
      onClose();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={t('sig.new')}
      onClose={onClose}
      wide
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button className="btn primary" onClick={save} disabled={!ready || busy} data-testid="save-signature">
            {t('sig.save')}
          </button>
        </>
      }
    >
      {error && <Notice kind="err">{error}</Notice>}
      {initial ? (
        <div className="signature-card" style={{ justifyContent: 'center' }}>
          <SignaturePreview strokes={initial} height={90} />
        </div>
      ) : (
        <SignaturePad strokes={strokes} onChange={setStrokes} />
      )}
      <div className="grid2">
        <label className="field">
          <span>{t('common.name')}</span>
          <input className="input" value={name} maxLength={200} placeholder={t('sig.namePlaceholder')} onChange={(e) => setName(e.currentTarget.value)} data-testid="signature-name" />
        </label>
        <div className="field">
          <span>{t('sig.width')}</span>
          <NumField title={t('sig.width')} value={width} min={10} max={200} step={1} digits={1} suffix="mm" onChange={(v) => v !== null && setWidth(v)} />
        </div>
      </div>
      <div className="field">
        <span>{t('sig.whose')}</span>
        <Seg
          label={t('sig.whose')}
          value={basis}
          onChange={setBasis}
          options={[
            { value: 'own', label: t('sig.basis.own') },
            { value: 'permission', label: t('sig.basis.permission') },
          ]}
        />
      </div>
      <label className="field">
        <span>{basis === 'own' ? t('sig.yourName') : t('sig.signerName')}</span>
        <input className="input" value={signer} maxLength={200} onChange={(e) => setSigner(e.currentTarget.value)} data-testid="signature-signer" />
      </label>
      <label className="check">
        <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.currentTarget.checked)} data-testid="signature-consent" />
        <span>{basis === 'own' ? t('sig.consent.own') : t('sig.consent.permission', { signer: signer.trim() || t('sig.theSigner') })}</span>
      </label>
      <p className="faint" style={{ fontSize: 12 }}>
        {t('sig.privacy')}
      </p>
    </Dialog>
  );
}

/** The signature library: saved signatures with their consent record, and how to remove them. */
export function SignatureLibrary() {
  const t = useT();
  const lang = useLang();
  const toast = useToast();
  const confirm = useConfirm();
  const [list, setList] = useState<SignatureSummary[] | null>(null);
  const [records, setRecords] = useState<Record<string, SignatureRecord>>({});
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = () =>
    api.signatures
      .list()
      .then(async (l) => {
        setList(l);
        const full = await Promise.all(l.map((s) => api.signatures.get(s.id).catch(() => null)));
        setRecords(Object.fromEntries(full.filter((r): r is SignatureRecord => !!r).map((r) => [r.id, r])));
      })
      .catch((e) => setError(errorMessage(e)));
  useEffect(() => {
    void load();
  }, []);

  const remove = async (s: SignatureSummary) => {
    if (!(await confirm(t('sig.confirmDelete', { name: s.name }), { danger: true }))) return;
    try {
      await api.signatures.remove(s.id);
      toast(t('sig.deleted', { name: s.name }));
      await load();
    } catch (e) {
      toast(errorMessage(e), 'err');
    }
  };

  return (
    <div className="section">
      <div className="card section">
        <div className="card-header" style={{ alignItems: 'flex-start' }}>
          <div>
            <h2>{t('sig.title')}</h2>
            <p className="muted">{t('sig.subtitle')}</p>
          </div>
          <button className="btn primary" onClick={() => setCreating(true)} data-testid="new-signature">
            <Plus size={16} /> {t('sig.new')}
          </button>
        </div>
        <Notice>{t('sig.privacy')}</Notice>
        {error && <Notice kind="err">{error}</Notice>}
      </div>
      {list && !list.length && (
        <div className="card">
          <Empty icon={<Plus size={32} />} title={t('sig.none')} hint={t('sig.noneHint')} />
        </div>
      )}
      {list?.map((s) => (
        <div key={s.id} className="card signature-card" data-testid="signature-item">
          <div className="signature-thumb">{records[s.id] ? <SignaturePreview strokes={records[s.id]!.strokes} height={60} /> : null}</div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <strong>{s.name}</strong>
            <div className="faint" style={{ fontSize: 12 }}>
              {s.basis === 'own' ? t('sig.ownOf', { signer: s.signer }) : t('sig.permissionOf', { signer: s.signer })} · {Math.round(s.width)} × {Math.round(s.height)} mm · {formatDay(lang, s.updatedAt)}
            </div>
          </div>
          <button className="icon-btn" title={t('common.delete')} aria-label={`${t('common.delete')}: ${s.name}`} onClick={() => void remove(s)}>
            <Trash2 size={16} />
          </button>
        </div>
      ))}
      {creating && <NewSignatureDialog onClose={() => setCreating(false)} onSaved={() => void load()} />}
    </div>
  );
}

/**
 * Choose a signature to place. Someone else's signature needs a confirmation that they agreed to
 * this document; nothing is placed without the explicit button.
 */
export function InsertSignatureDialog({ onInsert, onClose }: { onInsert: (sig: SignatureRecord, width: number) => void; onClose: () => void }) {
  const t = useT();
  const [list, setList] = useState<SignatureRecord[] | null>(null);
  const [chosen, setChosen] = useState<SignatureRecord | null>(null);
  const [width, setWidth] = useState(50);
  const [agreed, setAgreed] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api.signatures
      .list()
      .then((l) => Promise.all(l.map((s) => api.signatures.get(s.id))))
      .then((r) => live && setList(r))
      .catch((e) => live && setError(errorMessage(e)));
    return () => {
      live = false;
    };
  }, []);

  const ready = !!chosen && (chosen.consent.basis === 'own' || agreed);
  return (
    <Dialog
      title={t('sig.insert')}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button className="btn primary" disabled={!ready} onClick={() => chosen && onInsert(chosen, width)} data-testid="insert-signature">
            {t('sig.insert')}
          </button>
        </>
      }
    >
      {error && <Notice kind="err">{error}</Notice>}
      {list && !list.length && (
        <Empty icon={<Plus size={32} />} title={t('sig.none')} hint={t('sig.noneHint')}>
          <a className="btn" href="#/handwriting/signatures" onClick={onClose}>
            {t('sig.title')}
          </a>
        </Empty>
      )}
      <div className="list" role="listbox" aria-label={t('sig.title')}>
        {list?.map((s) => (
          <button
            key={s.id}
            className="list-item signature-choice"
            role="option"
            aria-selected={chosen?.id === s.id}
            onClick={() => {
              setChosen(s);
              setWidth(Math.round(s.width * 10) / 10);
              setAgreed(false);
            }}
          >
            <SignaturePreview strokes={s.strokes} height={40} />
            <span style={{ flex: 1, textAlign: 'left' }}>
              {s.name}
              <span className="faint" style={{ display: 'block', fontSize: 12 }}>
                {s.consent.basis === 'own' ? t('sig.ownOf', { signer: s.consent.signer }) : t('sig.permissionOf', { signer: s.consent.signer })}
              </span>
            </span>
          </button>
        ))}
      </div>
      {chosen && (
        <>
          <div className="field">
            <span>{t('sig.width')}</span>
            <NumField title={t('sig.width')} value={width} min={10} max={200} step={1} digits={1} suffix="mm" onChange={(v) => v !== null && setWidth(v)} />
          </div>
          {chosen.consent.basis === 'permission' && (
            <label className="check">
              <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.currentTarget.checked)} />
              <span>{t('sig.agreeDocument', { signer: chosen.consent.signer })}</span>
            </label>
          )}
          <p className="faint" style={{ fontSize: 12 }}>
            {t('sig.insertHint')}
          </p>
        </>
      )}
    </Dialog>
  );
}
