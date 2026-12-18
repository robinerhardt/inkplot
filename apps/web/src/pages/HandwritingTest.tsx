// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Handwriting Studio → Test: generate text with a style, see which characters are not
 * the user's own, play the writing back with its captured rhythm, and compare captured
 * samples with how they appear in the generated text.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Dices, FilePlus2, PenLine, Play, Square } from 'lucide-react';
import {
  buildProgram, plotPage, simulate, createDocument,
  fallbacksFor,
  handwritingProvider,
  identityTransform,
  layoutText,
  newId,
  textGraphemes,
  type GlyphIssue,
  type HandwritingProfile,
  type HandwritingSample,
  type HandwritingStyle,
  type TextLayout,
  type VariationPreset,
  type Vec2,
} from '@inkplot/core';
import { api } from '../api';
import { formatDuration, textLang, useT, type MessageKey } from '../i18n';
import { defaultNamesFor } from '../messages';
import { navigate, useApp } from '../store';
import { errorMessage, NumField, Seg, useToast } from '../ui';
import { polylinesToD } from '../components/render';
import { PRESETS } from '../editor/Inspector';

const INK = { own: '#1b1f27', composed: '#b7791f', fallback: '#c43d3d' } as const;
export function TestView({ profile, style, onCapture, reviewText }: { reviewText?:string; profile: HandwritingProfile; style: HandwritingStyle; onCapture: (grapheme: string) => void }) {
  const t = useT();
  const app = useApp();
  const toast = useToast();
  const [draft, setText] = useState(t('hw.testDefault'));
  const text=reviewText??draft;
  const [preset, setPreset] = useState<VariationPreset>('natural');
  const [intensity, setIntensity] = useState(1);
  const [seed, setSeed] = useState(1);
  const [xHeight, setXHeight] = useState(3);
  const [connect, setConnect] = useState(false);
  const [vertical, setVertical] = useState(false);
  const [playing, setPlaying] = useState(0);
  const width = 170;
  const columnLength = 110;
  const fallbackFonts = useMemo(() => fallbacksFor(null, app.resolver.fallbacks), [app.resolver.fallbacks]);
  const layout = useMemo(
    () => layoutText(text, handwritingProvider(style), { xHeight, width, preset, intensity, seed, connect, fallback: fallbackFonts, vertical, height: vertical ? columnLength : 0 }),
    [text, style, preset, intensity, seed, xHeight, connect, vertical, fallbackFonts],
  );
  const h = vertical ? columnLength + xHeight : Math.max(20, layout.height + xHeight * 3);
  const kindOf = (strokeIndex: number) => {
    const r = layout.glyphs[layout.strokeGlyph[strokeIndex]!]?.resolution;
    return r === 'fallback' ? 'fallback' : r === 'composed' ? 'composed' : 'own';
  };
  const paths = { own: [] as Vec2[][], composed: [] as Vec2[][], fallback: [] as Vec2[][] };
  layout.strokes.forEach((s, i) => paths[kindOf(i)].push(s));
  const [inspectPlot,showPlot]=useState(false);
  const proof=useMemo(()=>{
    if(!inspectPlot)return;
    const doc=createDocument('Preview',width+40,h+40);
    doc.pages[0]!.layers[0]!.objects.push({
      id:'preview',type:'text',text,font:{kind:'handwriting',profileId:profile.id,styleId:style.id},
      xHeight,width,align:'left',lineHeight:1,transform:identityTransform(20,20),
      ...(vertical?{writingMode:'vertical' as const,height:columnLength}:{}),
      variation:{preset,intensity,seed,connect}
    });
    const plot=plotPage(doc,0,{...app.resolver,transient:true,getStyle:()=>style},{optimize:true});
    const program=buildProgram(plot.paths,plot.pens,null,{preview:true});
    return {stats:simulate(program).stats,path:polylinesToD(plot.paths.map(p=>p.points))};
  },[inspectPlot,h,text,profile.id,style,xHeight,vertical,preset,intensity,seed,connect,app.resolver]);
  const exact = preset === 'exact';

  return (
    <div className="section">
      <div className="card section">
        {reviewText===undefined&&<label className="field">
          <span>{t('hw.testText')}</span>
          <textarea className="input" rows={3} value={text} maxLength={4000} onChange={(e) => setText(e.currentTarget.value)} />
        </label>}
        <div className="btn-row">
          <select className="input small" style={{ width: 190 }} value={preset} onChange={(e) => setPreset(e.currentTarget.value as VariationPreset)} aria-label={t('hw.preset')}>
            {PRESETS.map((p) => (
              <option key={p} value={p}>
                {t(`hw.preset.${p}` as MessageKey)}
              </option>
            ))}
          </select>
          <label className="field" style={{ width: 160 }}>
            <span>
              {t('editor.intensity')} {intensity.toFixed(2)}
            </span>
            <input type="range" min={0} max={2} step={0.05} value={intensity} disabled={exact} onChange={(e) => setIntensity(Number(e.currentTarget.value))} />
          </label>
          <div style={{ width: 130 }}>
            <NumField label="x" title={t('editor.xHeight')} value={xHeight} min={1} max={20} step={0.5} suffix="mm" onChange={(v) => v !== null && setXHeight(v)} />
          </div>
          <button className="btn small" disabled={exact} onClick={() => setSeed(Math.floor(Math.random() * 1e9))}>
            <Dices size={14} /> {t('editor.newSeed')}
          </button>
          <label className="check" title={t('editor.connectHint')}>
            <input type="checkbox" checked={connect} onChange={(e) => setConnect(e.currentTarget.checked)} />
            {t('editor.connect')}
          </label>
          <Seg
            label={t('editor.writingMode')}
            value={vertical ? 'vertical' : 'horizontal'}
            onChange={(v) => setVertical(v === 'vertical')}
            options={[
              { value: 'horizontal', label: t('editor.horizontal') },
              { value: 'vertical', label: t('editor.vertical'), title: t('editor.verticalHint') },
            ]}
          />
        </div>
        {reviewText===undefined&&<IssueList issues={layout.issues} onCapture={onCapture} />}
        <div className="preview-paper" style={{ padding: 8 }}>
          <svg viewBox={`-4 -4 ${width + 8} ${h + 8}`} style={{ width: '100%', display: 'block' }} role="img" aria-label={text}>
            {playing ? (
              <Playback key={playing} layout={layout} color={INK.own} onDone={() => setPlaying(0)} />
            ) : (
              (['own', 'composed', 'fallback'] as const).map((k) => (
                <path key={k} d={polylinesToD(paths[k])} fill="none" stroke={INK[k]} strokeWidth={0.35} strokeLinecap="round" strokeLinejoin="round" />
              ))
            )}
          </svg>
        </div>
        {reviewText!==undefined&&<>
          <details onToggle={e=>showPlot(e.currentTarget.open)}>
            <summary>{t('plot.simulation')}</summary>
            {proof&&<><span>{t('plot.strokes')} {proof.stats.strokes} · {formatDuration(proof.stats.estimatedSeconds)}</span>
            <svg viewBox={'0 0 '+(width+40)+' '+(h+40)} role="img" aria-label={t('plot.simulation')} style={{width:'100%'}}><path d={proof.path} stroke="currentColor" strokeWidth=".35" fill="none"/></svg></>}
          </details>
          <IssueList issues={layout.issues} onCapture={onCapture}/>
        </>}
        <div className="btn-row" style={{ justifyContent: 'space-between' }}>
          <div className="legend">
            <Swatch color={INK.own} label={t('hw.legendOwn')} />
            {paths.composed.length > 0 && <Swatch color={INK.composed} label={t('hw.legendComposed')} />}
            {paths.fallback.length > 0 && <Swatch color={INK.fallback} label={t('hw.legendFallback')} />}
            <span className="faint" style={{ fontSize: 12 }}>
              {t('hw.testStats', { g: textGraphemes(text).length, l: layout.lineCount, s: exact ? '–' : seed })}
            </span>
          </div>
          <div className="btn-row">
            <button className="btn small" disabled={layout.strokes.length === 0} onClick={() => setPlaying(playing ? 0 : Date.now())}>
              {playing ? <Square size={14} /> : <Play size={14} />} {playing ? t('hw.stop') : t('hw.play')}
            </button>
            {reviewText===undefined&&<button
              className="btn small"
              onClick={async () => {
                const doc = createDocument(`${profile.name} — ${style.name}`, undefined, undefined, defaultNamesFor(t));
                const pg = doc.pages[0]!;
                pg.layers[0]!.objects.push({
                  id: newId('txt'),
                  type: 'text',
                  text,
                  font: { kind: 'handwriting', profileId: profile.id, styleId: style.id },
                  xHeight,
                  width: pg.width - pg.margins.left - pg.margins.right,
                  ...(vertical ? { writingMode: 'vertical' as const, height: pg.height - pg.margins.top - pg.margins.bottom } : {}),
                  align: 'left',
                  lineHeight: 1,
                  variation: { preset, intensity, seed, connect },
                  transform: identityTransform(pg.margins.left, pg.margins.top),
                });
                try {
                  await api.documents.put(doc.id, doc);
                  await app.refreshDocuments();
                  navigate({ name: 'editor', id: doc.id });
                } catch (e) {
                  toast(errorMessage(e), 'err');
                }
              }}
            >
              <FilePlus2 size={14} /> {t('home.newDocument')}
            </button>}
          </div>
        </div>
      </div>
      <CompareView style={style} text={text} layout={layout} />
    </div>
  );
}

function Swatch({ color, label }: { color: string; label: string }) {
  return (
    <span className="swatch">
      <i style={{ background: color }} />
      {label}
    </span>
  );
}

const ISSUE_ORDER: GlyphIssue['resolution'][] = ['missing', 'fallback', 'composed', 'equivalent'];

/** Characters that are not drawn from a matching sample, grouped by what happened to them. */
function IssueList({ issues, onCapture }: { issues: GlyphIssue[]; onCapture: (g: string) => void }) {
  const t = useT();
  if (issues.length === 0) return null;
  return (
    <div className="issue-list">
      {ISSUE_ORDER.map((r) => {
        const list = issues.filter((i) => i.resolution === r);
        if (!list.length) return null;
        const approximate = list.some((i) => i.approximate);
        return (
          <div key={r} className={`issue-group ${r}`}>
            <div className="issue-title">
              {t(`hw.issue.${r}` as MessageKey)}
              {r === 'composed' && approximate ? ` · ${t('hw.issue.approximate')}` : ''}
            </div>
            <div className="issue-chars">
              {list.map((i) =>
                r === 'equivalent' ? (
                  <span key={i.grapheme} className="issue-char" lang={textLang(i.grapheme)}>
                    {i.grapheme}
                    {i.count > 1 && <small>×{i.count}</small>}
                  </span>
                ) : (
                  <button key={i.grapheme} className="issue-char" lang={textLang(i.grapheme)} title={t('hw.captureThis', { char: i.grapheme })} aria-label={t('hw.captureThis', { char: i.grapheme })} onClick={() => onCapture(i.grapheme)}>
                    {i.grapheme}
                    {i.count > 1 && <small>×{i.count}</small>}
                    <PenLine size={12} />
                  </button>
                ),
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/**
 * Draws the layout stroke by stroke with the rhythm it was captured with. Strokes
 * without captured timing (fallback font) are drawn at an even 40 mm/s.
 */
function Playback({ layout, color, onDone }: { layout: TextLayout; color: string; onDone: () => void }) {
  const pathRef = useRef<SVGPathElement>(null);
  const timeline = useMemo(() => buildTimeline(layout), [layout]);
  useEffect(() => {
    let raf = 0;
    const start = performance.now();
    const frame = (now: number) => {
      const elapsed = now - start;
      pathRef.current?.setAttribute('d', polylinesToD(strokesAt(layout, timeline, elapsed)));
      if (elapsed < timeline.total + 400) raf = requestAnimationFrame(frame);
      else onDone();
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [layout, timeline, onDone]);
  return <path ref={pathRef} fill="none" stroke={color} strokeWidth={0.35} strokeLinecap="round" strokeLinejoin="round" />;
}

interface Timeline {
  /** Per stroke, per point: ms from the start. */
  times: number[][];
  total: number;
}

function buildTimeline(layout: TextLayout): Timeline {
  const times: number[][] = [];
  let clock = 0;
  let prevEnd: number | null = null;
  layout.strokes.forEach((s, i) => {
    const captured = layout.strokeData[i]?.t;
    let local: number[];
    if (captured && captured.length === s.length) {
      local = captured.map((v) => v - captured[0]!);
      const gap = prevEnd !== null && captured[0]! > prevEnd ? Math.min(600, Math.max(30, captured[0]! - prevEnd)) : 150;
      clock += times.length ? gap : 0;
      prevEnd = captured[captured.length - 1]!;
    } else {
      local = [0];
      for (let j = 1; j < s.length; j++) local.push(local[j - 1]! + (Math.hypot(s[j]![0] - s[j - 1]![0], s[j]![1] - s[j - 1]![1]) / 40) * 1000);
      clock += times.length ? 150 : 0;
      prevEnd = null;
    }
    times.push(local.map((v) => clock + v));
    clock += local[local.length - 1] ?? 0;
  });
  return { times, total: clock };
}

function strokesAt(layout: TextLayout, tl: Timeline, now: number): Vec2[][] {
  const out: Vec2[][] = [];
  layout.strokes.forEach((s, i) => {
    const ts = tl.times[i]!;
    if (ts[0]! > now) return;
    const pts: Vec2[] = [];
    for (let j = 0; j < s.length; j++) {
      if (ts[j]! <= now) pts.push(s[j]!);
      else {
        const a = s[j - 1]!;
        const b = s[j]!;
        const f = (now - ts[j - 1]!) / Math.max(1e-6, ts[j]! - ts[j - 1]!);
        pts.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
        break;
      }
    }
    out.push(pts);
  });
  return out;
}

/** Captured samples next to the same characters as generated above. */
function CompareView({ style, text, layout }: { style: HandwritingStyle; text: string; layout: TextLayout }) {
  const t = useT();
  const [pressure, setPressure] = useState(false);
  const whole = style.samples.filter((s) => s.grapheme === text.trim() && s.weight > 0);
  const units = [...new Set(layout.glyphs.filter((g) => g.resolution === 'sample').map((g) => g.unit))].slice(0, 16);
  const hasPressure = style.samples.some((s) => s.strokes.some((st) => st.points.some((p) => p.length >= 4)));
  if (units.length === 0 && whole.length === 0) return null;
  const glyphStrokes = (gi: number) => layout.strokes.filter((_, si) => layout.strokeGlyph[si] === gi);
  return (
    <div className="card section">
      <div className="btn-row" style={{ justifyContent: 'space-between' }}>
        <div>
          <h3 style={{ margin: 0 }}>{t('hw.compare')}</h3>
          <p className="hint">{t('hw.compareHelp')}</p>
        </div>
        {hasPressure && (
          <label className="check">
            <input type="checkbox" checked={pressure} onChange={(e) => setPressure(e.currentTarget.checked)} />
            {t('hw.showPressure')}
          </label>
        )}
      </div>
      {pressure && <p className="hint">{t('hw.pressureNote')}</p>}
      {whole.length > 0 && (
        <div className="compare-row">
          <div className="compare-label">{t('hw.capturedWord')}</div>
          <div className="compare-cells">
            {whole.slice(0, 4).map((s) => (
              <SampleStrokes key={s.id} sample={s} pressure={pressure} wide />
            ))}
          </div>
        </div>
      )}
      {units.map((u) => {
        const captured = style.samples.filter((s) => s.grapheme.normalize('NFC') === u && s.weight > 0).slice(0, 8);
        const generated = layout.glyphs.map((g, gi) => (g.unit === u && g.resolution === 'sample' ? gi : -1)).filter((gi) => gi >= 0).slice(0, 8);
        return (
          <div key={u} className="compare-row">
            <div className="compare-label big" lang={textLang(u)}>
              {u}
            </div>
            <div className="compare-cells">
              <span className="compare-tag">{t('hw.captured')}</span>
              {captured.map((s) => (
                <SampleStrokes key={s.id} sample={s} pressure={pressure} />
              ))}
            </div>
            <div className="compare-cells">
              <span className="compare-tag">{t('hw.generated')}</span>
              {generated.map((gi) => (
                <StrokesBox key={gi} strokes={glyphStrokes(gi)} />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** A captured sample; with `pressure`, line width follows the captured pressure. */
function SampleStrokes({ sample, pressure, wide }: { sample: HandwritingSample; pressure: boolean; wide?: boolean }) {
  const strokes = sample.strokes.map((s) => s.points);
  if (!pressure) return <StrokesBox strokes={strokes.map((s) => s.map((p): Vec2 => [p[0], p[1]]))} wide={wide} />;
  const box = boundsOf(strokes);
  const size = Math.max(box.w, box.h, 0.5);
  return (
    <svg className={`compare-cell${wide ? ' wide' : ''}`} viewBox={`${box.x - size * 0.1} ${box.y - size * 0.1} ${box.w + size * 0.2} ${box.h + size * 0.2}`} aria-hidden="true">
      {strokes.flatMap((s, si) =>
        s.slice(1).map((p, j) => {
          const q = s[j]!;
          const pr = ((p[3] ?? 0.5) + (q[3] ?? 0.5)) / 2;
          return <line key={`${si}-${j}`} x1={q[0]} y1={q[1]} x2={p[0]} y2={p[1]} stroke={INK.own} strokeWidth={size * (0.012 + pr * 0.05)} strokeLinecap="round" />;
        }),
      )}
    </svg>
  );
}

function StrokesBox({ strokes, wide }: { strokes: Vec2[][]; wide?: boolean }) {
  const box = boundsOf(strokes);
  const size = Math.max(box.w, box.h, 0.5);
  return (
    <svg className={`compare-cell${wide ? ' wide' : ''}`} viewBox={`${box.x - size * 0.1} ${box.y - size * 0.1} ${box.w + size * 0.2} ${box.h + size * 0.2}`} aria-hidden="true">
      <path d={polylinesToD(strokes)} fill="none" stroke={INK.own} strokeWidth={size * 0.035} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function boundsOf(strokes: readonly (readonly (readonly number[])[])[]): { x: number; y: number; w: number; h: number } {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const s of strokes)
    for (const p of s) {
      x0 = Math.min(x0, p[0]!);
      y0 = Math.min(y0, p[1]!);
      x1 = Math.max(x1, p[0]!);
      y1 = Math.max(y1, p[1]!);
    }
  if (!Number.isFinite(x0)) return { x: 0, y: 0, w: 1, h: 1 };
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
