// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Letter studio: paste a letter, pick a handwriting and a stationery template, and InkPlot lays
 * the letter out on as many pages as it needs. The pages are an ordinary document (text
 * objects), so the editor, Plot Studio and every export show and plot exactly the same thing.
 */
import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { Dices, FilePen, Mail, Waypoints } from 'lucide-react';
import {
  buildLetter,
  createDocument,
  DEFAULT_FONT_ID,
  findTemplate,
  PAGE_TEMPLATES,
  textGraphemes,
  type FrameRole,
  type InkDocument,
  type LetterSpec,
  type PageTemplate,
  type TemplateGroup,
  type SignatureRecord,
  type SignatureSummary,
  type VariationPreset,
} from '@inkplot/core';
import { api } from '../api';
import { useLang, useT, type MessageKey } from '../i18n';
import { defaultNamesFor } from '../messages';
import { navigate, useApp } from '../store';
import { errorMessage, Notice, NumField, Seg, useConfirm, useToast } from '../ui';
import { PageView } from '../components/render';
import { FontSelect } from '../editor/Inspector';

const ROLES: readonly FrameRole[] = ['greeting', 'sender', 'recipient', 'name', 'date', 'body'];
const GROUPS: readonly TemplateGroup[] = ['letter', 'card', 'envelope', 'japanese'];
const PRESETS: readonly VariationPreset[] = ['exact', 'consistent', 'neat', 'natural', 'casual', 'varied'];
const NOT_LETTER = '\u0000not-letter';

/**
 * The spec to lay out: a chosen signature is placed once it is loaded (and agreed to), and
 * reported as missing only when loading it failed, never while it is still loading.
 */
function placeable(s: LetterSpec, ready: boolean, failed: string | null): LetterSpec {
  return !s.signature || ready || failed === s.signature.id ? s : { ...s, signature: undefined };
}
/** Stationery a new letter starts on, by interface language. */
const START_TEMPLATE: Partial<Record<string, string>> = { ja: 'binsen-vertical' };

function defaultSpec(template: PageTemplate, font: LetterSpec['font']): LetterSpec {
  return {
    template: template.id,
    fields: { ...template.defaults?.(new Date()) },
    font,
    xHeight: template.xHeight,
    lineHeight: 1,
    paragraphSpacing: 0.5,
    indent: 0,
    align: 'left',
    variation: { preset: 'natural', intensity: 1, seed: Math.floor(Math.random() * 1e9) },
  };
}

export function LetterPage({ id }: { id?: string }) {
  const t = useT();
  const lang = useLang();
  const app = useApp();
  const toast = useToast();
  const confirm = useConfirm();
  const firstStyle = app.profiles.flatMap((p) => p.styles.map((s) => ({ kind: 'handwriting' as const, profileId: p.id, styleId: s.id })))[0];
  const draft = id ? null : app.letterDraft;
  const [spec, setSpec] = useState<LetterSpec>(() => {
    if (!draft) return defaultSpec(findTemplate(START_TEMPLATE[lang] ?? 'letter-a4')!, firstStyle ?? { kind: 'single-line', fontId: DEFAULT_FONT_ID });
    const spec = defaultSpec(findTemplate(draft.vertical ? 'binsen-vertical' : 'letter-a4')!, draft.font);
    return { ...spec, fields: { body: draft.body } };
  });
  const [name, setName] = useState(draft?.name ?? t('letter.defaultName'));
  const { setLetterDraft } = app;
  useEffect(() => { if (draft) setLetterDraft(null); }, [draft, setLetterDraft]);
  const [existing, setExisting] = useState<InkDocument | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [signatures, setSignatures] = useState<SignatureSummary[]>([]);
  const [sigRecord, setSigRecord] = useState<SignatureRecord | null>(null);
  // Someone else's signature is only placed once the user confirms they agree to this letter;
  // a letter saved with one was confirmed when it was made.
  const [sigAgreed, setSigAgreed] = useState(false);
  /** Id of a chosen signature that could not be loaded (deleted from the library). */
  const [sigFailed, setSigFailed] = useState<string | null>(null);

  useEffect(() => {
    api.signatures
      .list()
      .then(setSignatures)
      .catch(() => setSignatures([]));
  }, []);
  const sigId = spec.signature?.id;
  useEffect(() => {
    if (!sigId) return;
    let live = true;
    api.signatures
      .get(sigId)
      .then((r) => live && setSigRecord(r))
      .catch(() => live && setSigFailed(sigId));
    return () => {
      live = false;
    };
  }, [sigId]);

  // Open a letter document to edit it again (the page remounts for each document id).
  useEffect(() => {
    if (!id) return;
    let live = true;
    api.documents
      .get(id)
      .then((doc) => {
        if (!live) return;
        setExisting(doc);
        setName(doc.name);
        if (doc.letter) {
          setSpec(doc.letter);
          setSigAgreed(!!doc.letter.signature);
        } else setLoadError(NOT_LETTER);
      })
      .catch((e) => live && setLoadError(errorMessage(e)));
    return () => {
      live = false;
    };
  }, [id]);

  const template = findTemplate(spec.template) ?? PAGE_TEMPLATES[0]!;
  const deferred = useDeferredValue(spec);
  const sigReady = !!sigRecord && sigRecord.id === spec.signature?.id && (sigRecord.consent.basis === 'own' || sigAgreed);
  const letterOptions = useMemo(() => ({ signature: sigReady && sigRecord ? sigRecord : undefined, layerName: t('editor.layerName', { n: 1 }) }), [sigReady, sigRecord, t]);
  const result = useMemo(() => buildLetter(placeable(deferred, sigReady, sigFailed), app.resolver, letterOptions), [deferred, sigReady, sigFailed, app.resolver, letterOptions]);
  const preview = useMemo<InkDocument>(() => ({ ...createDocument(name), pens: existing?.pens ?? createDocument(name, undefined, undefined, defaultNamesFor(t)).pens, pages: result.pages }), [result.pages, existing, name, t]);
  const set = (patch: Partial<LetterSpec>) => setSpec((s) => ({ ...s, ...patch }));
  const setField = (role: FrameRole, value: string) => setSpec((s) => ({ ...s, fields: { ...s.fields, [role]: value } }));

  const chooseTemplate = (tid: string) => {
    const next = findTemplate(tid);
    if (!next) return;
    setSpec((s) => {
      const fields = { ...s.fields };
      for (const [role, value] of Object.entries(next.defaults?.(new Date()) ?? {})) if (!fields[role as FrameRole]?.trim()) fields[role as FrameRole] = value;
      return { ...s, template: tid, xHeight: next.xHeight, fields };
    });
  };

  const roles = ROLES.filter((r) => template.frames.some((f) => f.role === r));
  const vertical = template.frames.some((f) => f.role === 'body' && f.vertical);
  const ruling = template.frames.find((f) => f.role === 'body' && f.ruling)?.ruling;
  const squares = !!ruling?.cell && spec.followRuling !== false;
  const onRules = !!ruling && spec.followRuling !== false;
  const japaneseText = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(Object.values(spec.fields).join(''));
  const by = (r: string) => [...new Set(result.issues.filter((i) => i.resolution === r).map((i) => i.grapheme))].join(' ');
  const missing = by('missing');
  const fallback = by('fallback');
  const composed = by('composed');
  const chars = textGraphemes(spec.fields.body ?? '').filter((g) => !/^\s$/u.test(g)).length;
  const roleLabel = (r: FrameRole): string => (r === 'recipient' && roles.includes('name') ? t('letter.role.address') : t(`letter.role.${r}` as MessageKey));

  const save = async () => {
    setBusy(true);
    try {
      const built = buildLetter(placeable(spec, sigReady, sigFailed), app.resolver, letterOptions);
      if (!built.fontAvailable) throw new Error(t('letter.noFont'));
      const now = new Date().toISOString();
      const title = name.trim() || t('letter.defaultName');
      if (existing) {
        if (!(await confirm(t('letter.updateConfirm', { name: existing.name }), { confirmLabel: t('letter.update') }))) return;
        const doc: InkDocument = { ...existing, name: title, pages: built.pages, letter: spec, updatedAt: now };
        await api.documents.put(doc.id, doc);
        setExisting(doc);
      } else {
        const doc = createDocument(title, template.width, template.height, defaultNamesFor(t));
        doc.pages = built.pages;
        doc.letter = spec;
        await api.documents.put(doc.id, doc);
        setExisting(doc);
        navigate({ name: 'letter', id: doc.id });
      }
      await app.refreshDocuments();
      toast(t('letter.saved'));
    } catch (e) {
      toast(errorMessage(e), 'err');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page-scroll">
      <div className="page-inner letter-studio">
      <header className="page-header">
        <div>
          <h1>{t('letter.title')}</h1>
          <p className="muted">{t('flow.letter')}</p>
        </div>
        <div className="btn-row">
          {existing&&(JSON.stringify(existing.letter)!==JSON.stringify(spec)||existing.name!==name)?<span className="badge warn">{t('editor.unsaved')}</span>:existing && (
            <>
              <button className="btn" onClick={() => navigate({ name: 'editor', id: existing.id })}>
                <FilePen size={16} /> {t('letter.openEditor')}
              </button>
              <button className="btn" onClick={() => navigate({ name: 'plot', id: existing.id })}>
                <Waypoints size={16} /> {t('nav.plot')}
              </button>
            </>
          )}
          <button className="btn primary" onClick={save} disabled={busy || (!!id && !existing) || !result.fontAvailable || !!loadError} data-testid="save-letter">
            <Mail size={16} /> {existing ? t('letter.update') : t('letter.create')}
          </button>
        </div>
      </header>
      {loadError && <Notice kind="err">{loadError === NOT_LETTER ? t('letter.notLetter') : loadError}</Notice>}
      <div className="letter-grid">
        <section className="card letter-form" aria-label={t('letter.title')}>
          <label className="field">
            <span>{t('common.name')}</span>
            <input className="input" value={name} maxLength={200} onChange={(e) => setName(e.currentTarget.value)} />
          </label>
          <label className="field">
            <span>{t('letter.template')}</span>
            <select className="input" value={template.id} onChange={(e) => chooseTemplate(e.currentTarget.value)} data-testid="letter-template">
              {GROUPS.map((g) => (
                <optgroup key={g} label={t(`tpl.group.${g}` as MessageKey)}>
                  {PAGE_TEMPLATES.filter((x) => x.group === g).map((x) => (
                    <option key={x.id} value={x.id}>
                      {t(`tpl.${x.id}` as MessageKey)}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
            <span className="faint">
              {template.width} × {template.height} mm
            </span>
          </label>
          {roles.map((r) => (
            <label className="field" key={r}>
              <span>{roleLabel(r)}</span>
              <textarea
                className="input"
                rows={r === 'body' ? 12 : r === 'name' || r === 'date' || r === 'greeting' ? 1 : 3}
                value={spec.fields[r] ?? ''}
                placeholder={t(`letter.placeholder.${r}` as MessageKey)}
                lang={template.group === 'japanese' ? 'ja' : undefined}
                onChange={(e) => setField(r, e.currentTarget.value)}
                data-testid={`letter-${r}`}
              />
            </label>
          ))}
          {japaneseText && <p className="hint">{t('editor.rubyHint')}</p>}
          <label className="field">
            <span>{t('letter.font')}</span>
            <FontSelect value={spec.font} profiles={app.profiles} onChange={(font) => set({ font })} />
          </label>
          <details data-testid="letter-advanced"><summary>{t('flow.advanced')}</summary><div className="section">
          {ruling && (
            <label className="check">
              <input type="checkbox" checked={spec.followRuling !== false} onChange={(e) => set({ followRuling: e.currentTarget.checked })} />
              {ruling.cell ? t('letter.followSquares') : t('letter.followRuling')}
            </label>
          )}
          <div className="grid2">
            <label className="field">
              <span>{t('letter.size')}</span>
              {squares ? (
                <span className="faint">{t('letter.sizeFromSquares')}</span>
              ) : (
                <NumField value={spec.xHeight} min={0.5} max={30} step={0.1} digits={1} suffix="mm" onChange={(v) => v !== null && set({ xHeight: v })} />
              )}
            </label>
            {!onRules && (
              <label className="field">
                <span>{t('editor.lineHeight')}</span>
                <NumField value={spec.lineHeight} min={0.5} max={5} step={0.05} digits={2} suffix="×" onChange={(v) => v !== null && set({ lineHeight: v })} />
              </label>
            )}
            <label className="field">
              <span>{t('editor.paragraphSpacing')}</span>
              <NumField value={spec.paragraphSpacing} min={0} max={5} step={onRules ? 1 : 0.25} digits={2} suffix="×" onChange={(v) => v !== null && set({ paragraphSpacing: v })} />
            </label>
            <label className="field">
              <span>{t('editor.indent')}</span>
              <NumField value={spec.indent} min={0} max={100} step={1} digits={1} suffix="mm" onChange={(v) => v !== null && set({ indent: v })} />
            </label>
          </div>
          {!squares && (
            <div className="field">
              <span>{t('editor.align')}</span>
              <Seg
                label={t('editor.align')}
                value={spec.align}
                onChange={(align) => set({ align })}
                options={[
                  { value: 'left', label: t('editor.textAlign.left') },
                  { value: 'center', label: t('editor.textAlign.center') },
                  { value: 'right', label: t('editor.textAlign.right') },
                  { value: 'justify', label: t('editor.textAlign.justify') },
                ]}
              />
            </div>
          )}
          <div className="grid2">
            <label className="field">
              <span>{t('editor.variation')}</span>
              <select className="input small" value={spec.variation.preset} onChange={(e) => set({ variation: { ...spec.variation, preset: e.currentTarget.value as VariationPreset } })}>
                {PRESETS.map((p) => (
                  <option key={p} value={p}>
                    {t(`hw.preset.${p}` as MessageKey)}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>
                {t('editor.intensity')} · {spec.variation.intensity.toFixed(2)}
              </span>
              <input
                type="range"
                min={0}
                max={2}
                step={0.05}
                value={spec.variation.intensity}
                disabled={spec.variation.preset === 'exact'}
                onChange={(e) => set({ variation: { ...spec.variation, intensity: Number(e.currentTarget.value) } })}
              />
            </label>
          </div>
          <div className="btn-row">
            <button
              className="btn small"
              disabled={spec.variation.preset === 'exact'}
              onClick={() => set({ variation: { ...spec.variation, seed: Math.floor(Math.random() * 1e9) } })}
              title={t('editor.newSeed')}
            >
              <Dices size={15} /> {t('letter.reshuffle')}
            </button>
            {spec.font.kind === 'handwriting' && (
              <label className="check" title={t('editor.connectHint')}>
                <input type="checkbox" checked={!!spec.variation.connect} onChange={(e) => set({ variation: { ...spec.variation, connect: e.currentTarget.checked } })} />
                {t('editor.connect')}
              </label>
            )}
          </div>
        
          </div></details>
          <div className="field">
            <span>{t('sig.one')}</span>
            <div className="grid2">
              <select
                className="input small"
                value={spec.signature?.id ?? ''}
                disabled={vertical}
                aria-label={t('sig.one')}
                data-testid="letter-signature"
                onChange={(e) => {
                  const chosen = signatures.find((s) => s.id === e.currentTarget.value);
                  setSigAgreed(false);
                  set({ signature: chosen ? { id: chosen.id, width: Math.min(200, Math.max(10, Math.round(chosen.width))) } : undefined });
                }}
              >
                <option value="">{t('sig.letterNone')}</option>
                {signatures.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
                {spec.signature && !signatures.some((s) => s.id === spec.signature!.id) && <option value={spec.signature.id}>{t('sig.deletedOption')}</option>}
              </select>
              {spec.signature && !vertical && (
                <NumField label="" title={t('sig.width')} value={spec.signature.width} min={10} max={200} step={1} digits={1} suffix="mm" onChange={(v) => v !== null && set({ signature: { ...spec.signature!, width: v } })} />
              )}
            </div>
            {vertical && <span className="faint">{t('sig.letterVertical')}</span>}
            {!vertical && sigRecord && sigRecord.id === spec.signature?.id && sigRecord.consent.basis === 'permission' && (
              <label className="check">
                <input type="checkbox" checked={sigAgreed} onChange={(e) => setSigAgreed(e.currentTarget.checked)} />
                <span>{t('sig.agreeDocument', { signer: sigRecord.consent.signer })}</span>
              </label>
            )}
          </div>
        </section>
        <section className="letter-preview" aria-label={t('letter.preview')} aria-live="polite">
          <p className="muted">
            {t('letter.pages', { n: result.pages.length })} · {t('letter.chars', { n: chars })}
            {deferred !== spec && ' …'}
          </p>
          {!result.fontAvailable && <Notice kind="err">{t('letter.noFont')}</Notice>}
          {result.overflow.length > 0 && (
            <Notice kind="warn">{result.overflow.includes('body') && template.pages !== 1 ? t('letter.tooLong') : t('letter.overflow', { areas: result.overflow.map(roleLabel).join(', ') })}</Notice>
          )}
          {missing && <Notice kind="warn">{t('editor.skippedGlyphs', { chars: missing })}</Notice>}
          {fallback && <Notice kind="warn">{t('editor.missingGlyphs', { chars: fallback })}</Notice>}
          {composed && <Notice kind="info">{t('editor.composedGlyphs', { chars: composed })}</Notice>}
          {result.signature === 'missing' && <Notice kind="warn">{t('sig.letterMissing')}</Notice>}
          {result.signature === 'no-room' && <Notice kind="warn">{t('sig.letterNoRoom')}</Notice>}
          <div className="letter-pages">
            {result.pages.map((p, i) => (
              <figure key={p.id} className="letter-page" style={{ aspectRatio: `${p.width} / ${p.height}`, maxWidth: p.width > p.height ? 560 : 400 }}>
                <PageView doc={preview} page={p} resolver={app.resolver} />
                <figcaption className="faint">{t('letter.pageN', { n: i + 1 })}</figcaption>
              </figure>
            ))}
          </div>
        </section>
      </div>
      </div>
    </div>
  );
}
