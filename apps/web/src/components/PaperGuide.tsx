// SPDX-License-Identifier: AGPL-3.0-only
import { JogPad, HeightButtons } from './JogPad';
import { Printer } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  alignPaper,
  penTravel,
  withinPenTravel,
  setupDestination,
  setupDip,
  corners,
  PAPER_SIZES,
  pageToMachine,
  placementFromProfile,
  reachable,
  type Page,
  type PlotProgram,
  type PrinterProfile,
  type SheetPosition,
  type Vec2,
} from '@inkplot/core';
import { api } from '../api';
import { useT, type MessageKey } from '../i18n';
import { Dialog, Notice, Seg, useConfirm } from '../ui';
import { linkErrorMessage, useMoon } from './PrinterLink';

type Size = Pick<Page, 'width' | 'height' | 'margins'>;
type Guide = SheetPosition & { name: string };
function guides(key: string): Guide[] {
  try {
    const list = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(list)
      ? list
          .filter(
            (g) =>
              g &&
              Number.isFinite(g.width) &&
              Number.isFinite(g.height) &&
              typeof g.name === 'string' &&
              Array.isArray(g.points) &&
              [2, 4].includes(g.points.length) &&
              g.points.every((p: unknown) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)),
          )
          .slice(0, 40)
      : [];
  } catch {
    return [];
  }
}

export function Bed({
  printer: p,
  page,
  tip,
  target, pick, live,
  marks = [],
  bounds,
  program,
}: {
  program?: PlotProgram | null;
  printer: PrinterProfile;
  page?: Size;
  target?: Vec2;
  live?: LivePosition;
  pick?: (v: Vec2) => void;
  tip?: Vec2;
  marks?: Vec2[];
  bounds?: Vec2[];
}) {
  const t = useT();
  const { tip: area, known } = penTravel(p, live ?? undefined);
  const mm = (v: number) => Number(v.toFixed(3));
  const nozzle = tip && known ? [tip[0] - p.pen.offsetX!, tip[1] - p.pen.offsetY!] : null;
  const w = p.bed.width,
    h = p.bed.height;
  const m = page?.margins;
  const point = (e: React.PointerEvent<SVGSVGElement>) => {
    const matrix = e.currentTarget.getScreenCTM();
    if (!pick || !matrix) return;
    const { x, y } = new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix.inverse());
    if (x >= 0 && x <= w && y >= 0 && y <= h) pick([Math.round(x * 10) / 10, Math.round((h - y) * 10) / 10]);
  };
  const pl = p.paper.originX !== null && p.paper.originY !== null && p.pen.offsetX !== null && p.pen.offsetY !== null ? placementFromProfile(p) : null;
  const polygon = (points: Vec2[]) =>
    points
      .map((q) => {
        const [x, y] = pageToMachine(pl!, q);
        return [x + pl!.offsetX, y + pl!.offsetY].join(',');
      })
      .join(' ');
  return (
    <div className="section bed-view">
    {area ? <div data-testid="pen-range">
      <strong>{t('cal.reach')} · {mm(area[2] - area[0])} × {mm(area[3] - area[1])} mm</strong>
      <small>X {mm(area[0])}–{mm(area[2])} · Y {mm(area[1])}–{mm(area[3])} mm</small>
    </div> : known && <Notice kind="err">{t('cal.noReach')}</Notice>}
    <svg viewBox={[-5, -5, w + 10, h + 10].join(' ')} data-testid={pick ? 'target-bed' : undefined}
      onPointerDown={e => {
        if (!pick || !e.isPrimary || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        point(e);
      }}
      onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) point(e); }}
      style={{ width: '100%', maxHeight: 280, touchAction: pick ? 'none' : undefined, cursor: pick ? 'crosshair' : undefined }} role="img" aria-label={t('sheet.title')}>
      <g transform={'translate(0 ' + h + ') scale(1 -1)'}>
        <rect width={w} height={h} fill="#8191ac" fillOpacity=".15" stroke="currentColor" />
        {known && <path
          d={`M0 0H${w}V${h}H0Z` + (area ? ` M${area[0]} ${area[1]}H${area[2]}V${area[3]}H${area[0]}Z` : '')}
          fill="#c67513" fillRule="evenodd" fillOpacity=".29" />}
        {area && <rect data-testid="pen-area" x={area[0]} y={area[1]} width={area[2]-area[0]} height={area[3]-area[1]}
          fill="none" stroke="#ad6508" strokeDasharray="4 2" />}
        {pick && Array.from({ length: 9 }, (_, i) => <path key={i} stroke="currentColor" opacity=".14" strokeWidth=".6"
          d={`M${w*(i+1)/10} 0v${h} M0 ${h*(i+1)/10}h${w}`} />)}
        {pl && page && m && (
          <>
            <polygon points={polygon(corners(page.width, page.height))} stroke="#3479df" fill="#4285ff" fillOpacity=".12" />
            <polygon
              points={polygon(corners(page.width - m.left - m.right, page.height - m.top - m.bottom).map(([x, y]) => [x + m.left, y + m.top]))}
              fill="none"
              stroke="currentColor"
              strokeDasharray="2 2"
            />
            {program && program.ops.length <= 50000 && (
              <path
                d={program.ops
                  .map((op) =>
                    op.k === 'travel' || op.k === 'draw' ? (op.k === 'draw' ? 'L' : 'M') + (op.x + pl.offsetX) + ' ' + (op.y + pl.offsetY) : '',
                  )
                  .join(' ')}
                stroke="currentColor"
                strokeWidth=".45"
                fill="none"
              />
            )}
            {bounds && <polygon points={polygon(bounds)} fill="none" stroke="#24a37e" strokeWidth="1.5" />}
          </>
        )}
        {marks.map(([x, y], i) => (
          <circle key={i} cx={x} cy={y} r={2} fill="#3275df" />
        ))}
        {target && <>
          {tip && <line x1={tip[0]} y1={tip[1]} x2={target[0]} y2={target[1]} stroke="#3479df" strokeWidth="1.6" strokeDasharray="4 3" />}
          <g transform={`translate(${target[0]} ${target[1]})`} stroke="#3479df" strokeWidth="2" fill="none">
            <circle r="8" /><path d="M-12 0H12 M0 -12V12" />
          </g>
        </>}
        {tip && nozzle && <>
          <line x1={nozzle[0]} y1={nozzle[1]} x2={tip[0]} y2={tip[1]} stroke="currentColor" strokeWidth="1.5" />
          <circle cx={nozzle[0]} cy={nozzle[1]} r="4" fill="var(--bg-elev)" stroke="currentColor" strokeWidth="2" />
        </>}
        {tip && <circle cx={tip[0]} cy={tip[1]} r={4} stroke="white" fill="#dc4938" />}
      </g>
    </svg>
    {known && <small>{nozzle && <>○ {t('moon.nozzle')} · </>}<span className="bed-exclusion" /> {t('cal.outside')}</small>}
    </div>
  );
}

type LivePosition = NonNullable<Awaited<ReturnType<typeof api.links.live>>>['live'];

export function usePosition(p: PrinterProfile | null, clearance?: number, shared?: { live?: LivePosition; linked: boolean }) {
  const t = useT();
  const confirm = useConfirm();
  const [step, setStep] = useState(0.1);
  const [linked, setLinked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const id = p?.id;
  const hasSharedPosition = shared !== undefined;
  useEffect(() => {
    if (!id || hasSharedPosition) return;
    let active = true;
    void api.links.list()
      .then(r => { if (active) setLinked(r.enabled && !r.links[id]?.disabled && r.links[id]?.kind === 'moonraker'); })
      .catch(() => {});
    return () => { active = false; };
  }, [id, hasSharedPosition]);
  const observed = useMoon(!hasSharedPosition && linked ? id : undefined, 400)?.live;
  const live = shared ? shared.live : observed;
  const latest = useRef(live);
  useEffect(() => { latest.current = live; }, [live]);
  const connected = shared?.linked ?? linked;
  const z = p?.pen.zUp == null ? null : Math.max(clearance ?? 0, p.pen.zUp);
  const tip: Vec2 | undefined =
    p && live?.homed === 'xyz' && live.position.length === 3 && p.pen.offsetX !== null && p.pen.offsetY !== null
      ? [live.position[0]! + p.pen.offsetX, live.position[1]! + p.pen.offsetY]
      : undefined;
  const [waiting, wait] = useState<typeof live>();
  const canMeasure = !!live?.canMeasure && !busy && !error && waiting !== live;
  const canCaptureCorner = canMeasure && !!tip && z !== null && live!.position[2]! >= z &&
    penTravel(p!, live!).contains(live!.position[0]!, live!.position[1]!);

  const targetButton = (target: Vec2 | null, locked: boolean, done?: () => void) => {
    if (!connected || !p || !live) return null;
    const plan = setupDestination(p, live, target, z ?? 0);
    if (!target && canMeasure && Math.hypot(live.position[0]! - p.bed.width / 2, live.position[1]! - p.bed.height / 2) < 0.001)
      return <strong>{t('cal.atCenter')} · Z {live.position[2]!.toFixed(2)} mm</strong>;
    const label = t(target ? 'cal.goTarget' : 'cal.center');
    const move = async () => {
      if (!plan || !canMeasure || locked) return;
      const coords = (plan.raiseTo === null ? '' : 'Z ↑ ' + plan.raiseTo + ' mm → ') + 'X ' + plan.x + ' · Y ' + plan.y + ' mm';
      setBusy(true);
      try {
        if (!(await confirm(t(target ? 'cal.checkPath' : 'cal.checkCenter'), { title: coords, confirmLabel: label, danger: true }))) return;
        await api.links.setupTarget(p.id, live.position, target, z ?? 0, plan);
        wait(latest.current);
        done?.();
      } catch (e) {
        setError(linkErrorMessage(t, e));
      } finally {
        setBusy(false);
      }
    };
    return <>
      <button type="button" className="btn primary machine" disabled={!plan || !canMeasure || locked} onClick={() => void move()}><Printer size={15} />{label}</button>
      {canMeasure && !plan && <small>{t(target ? 'cal.blockTarget' : 'cal.blockCenter')}</small>}
    </>;
  };

  const setupControls = (stage: 'insert' | 'contact' | 'lift' | 'paper', locked = false) => {
    if (!connected || !p) return null;
    const move = async (axis: string, amount: number) => {
      if (!live || !canMeasure || locked) return;
      const label = t('cal.up') + ' ' + amount + ' mm';

      setBusy(true);
      try {
        if (stage === 'insert' && !(await confirm(t('cal.moveBeforePen'), { title: label, confirmLabel: label, danger: true }))) return;
        await api.links.setupJog(p.id, stage, axis, amount, live.position, z ?? undefined);
        wait(latest.current);
      } catch (e) {
        setError(linkErrorMessage(t, e));
      } finally {
        setBusy(false);
      }
    };
    const enabled = (axis: string, amount: number) => {
      const i = 'XYZ'.indexOf(axis);
      const target = live ? Number((live.position[i]! + amount).toFixed(3)) : NaN;
      const l = p.limits;
      const lower = [l.xMin, l.yMin, Math.max(l.zMin, amount < 0 ? p.pen.zDown ?? l.zMin : l.zMin)][i]!;
      const upper = [l.xMax, l.yMax, l.zMax][i]!;
      const inRange = live && target >= Math.max(lower, live.min[i]!) && target <= Math.min(upper, live.max[i]!);
      const raised = stage !== 'paper' || (p.calibration['pen-clearance']?.done && z !== null && live && live.position[2]! >= z);
      return !locked && canMeasure && !!inRange && !!raised && withinPenTravel(p, live!.position, axis, target);
    };
    return <>
      {!live?.canMeasure && <small>{t(live?.reason === 'axes' ? 'link.error.moon-axes' : 'cal.readBlocked')}</small>}
      {stage === 'paper' && <>
        <Seg label={t('moon.step')} value={String(step)} options={[0.1, 1, 5, 10].map(v => ({ value: String(v), label: v + ' mm' }))}
          onChange={v => setStep(+v)} />
        {!p.calibration['pen-clearance']?.done || z === null || (live && live.position[2]! < z)
          ? <small>{t('cal.cornerBlocked')}</small> : null}
      </>}
      {stage !== 'insert' && <small>{t('cal.direct')}</small>}
      {stage === 'insert' && targetButton(null, locked)}
      {stage === 'paper'
        ? <JogPad step={step} enabled={enabled} move={move} />
        : <HeightButtons steps={stage === 'insert' ? [5] : stage === 'contact' ? [0.1, 1, -0.05, -0.1] : [0.1, 1]} enabled={enabled} move={move} />}
    </>;
  };

  const dipButton = (inspect: boolean, locked: boolean, onDot: () => void) => {
    if (!live || !p || !live.canDip) return null;
    const plan = setupDip(p, live.position, inspect);
    const label = t(inspect ? 'cal.inspect' : 'cal.dot');
    const run = async () => {
      if (!plan || locked || !canMeasure) return;
      setBusy(true);
      try {
        const title = 'Z ' + plan.top + ' → ' + plan.bottom + ' → ' + plan.top + ' mm';
        if (!await confirm(t(inspect ? 'cal.inspectHint' : 'cal.dotHint'), { title, confirmLabel: label, danger: true })) return;
        await api.links.setupDip(p.id, live.position, inspect ? 'inspect' : 'dot', plan.bottom, plan.top);
        wait(latest.current);
        if (!inspect) onDot();
      } catch (e) {
        setError(linkErrorMessage(t,e));
      } finally {
        setBusy(false);
      }
    };
    return <button type="button" className="btn machine" disabled={!plan || locked || !canMeasure} onClick={() => void run()}>
      <Printer size={15} />{label}
    </button>;
  };
  return { dipButton, targetButton, setupControls, live, tip, canMeasure, canCaptureCorner, linked: connected, busy, error, setError };
}

export function TargetBed({ printer, position, locked = false, page, marks, onMoved }: {
  printer: PrinterProfile;
  position: ReturnType<typeof usePosition>;
  locked?: boolean;
  page?: Size;
  marks?: Vec2[];
  onMoved?: () => void;
}) {
  const t = useT();
  const [target, pick] = useState<Vec2>();
  const { tip, live, targetButton, busy } = position;
  const { tip: reachableArea } = penTravel(printer, live ?? undefined);
  const coordinates = ([x,y]: Vec2) => 'X ' + x.toFixed(1) + ' · Y ' + y.toFixed(1) + ' mm';
  return <div className="section">
    <small>{t('cal.pickTarget')}</small>
    {page && reachableArea && (page.width > reachableArea[2] - reachableArea[0] || page.height > reachableArea[3] - reachableArea[1]) &&
      <Notice kind="warn">{t('cal.fit')} <a href={'#/printers/' + printer.id}>{t('printers.limits')}</a></Notice>}
    <Bed printer={printer} page={page} tip={tip} marks={marks} live={live} target={target} pick={busy ? undefined : pick} />
    {tip && <small><span style={{color:"#dc4938"}}>●</span> {coordinates(tip)}</small>}
    {target && <div className="btn-row">
      <strong><span style={{color:"#3479df"}}>⊕</span> {coordinates(target)}</strong>
      {targetButton(target, locked, () => { pick(undefined); onMoved?.(); })}
      <button className="btn" type="button" disabled={busy} onClick={() => pick(undefined)}>{t('common.cancel')}</button>
    </div>}
  </div>;
}

export function PaperGuide({
  printer: p,
  page,
  onApply,
  onClose,
  clearance,
}: {
  printer: PrinterProfile;
  page?: Size;
  onApply?: (pos: SheetPosition) => void;
  onClose: () => void;
  clearance?: number;
}) {
  const t = useT();
  const storage = 'inkplot.guides.' + p.id;
  const [saved] = useState(() => guides(storage));
  const [width, setWidth] = useState(page?.width ?? 210),
    [height, setHeight] = useState(page?.height ?? 297);
  const [mode, setMode] = useState<'two' | 'four' | 'saved'>('two');
  const [points, setPoints] = useState<Vec2[]>([]);
  const [index, setIndex] = useState(0);
  const [xy, setXY] = useState(['', '']);
  const [name, setName] = useState('');
  const positioning = usePosition(p, clearance);
  const { setupControls, live, tip, canCaptureCorner, linked, busy, error, setError } = positioning;
  const zClearance = p.pen.zUp === null ? null : Math.max(clearance ?? 0, p.pen.zUp);
  const n = mode === 'two' ? 2 : mode === 'four' ? 4 : points.length;
  const measure = mode !== 'saved' && index < n;
  const position = { width, height, points };
  const size = page ?? { width, height, margins: { top: 5, bottom: 5, left: 5, right: 5 } };
  const dims = [width, height].every((x) => Number.isFinite(x) && x >= 10 && x <= 5000);
  const fit = !measure && n >= 2 && dims ? alignPaper(p, position) : null;
  const placed = fit ? { ...p, paper: fit.paper } : p;
  const valid = fit?.valid && p.pen.offsetX !== null && p.pen.offsetY !== null && reachable(placed, corners(width, height));
  const reset = () => {
    setPoints([]);
    setIndex(0);
    setXY(['', '']);
  };
  const select = (i: number) => {
    setIndex(i);
    setXY(points[i]?.map(String) ?? ['', '']);
  };
  const record = (value: Vec2) => {
    const next = points.slice();
    next[index] = value;
    setPoints(next);
    select(index + 1);
  };
  const apply = () => {
    try {
      if (mode !== 'saved' && name.trim())
        localStorage.setItem(storage, JSON.stringify([{ ...position, name: name.trim() }, ...saved.filter((g) => g.name !== name.trim())].slice(0, 40)));
      onApply?.(position);
      onClose();
    } catch (e) {
      setError(String(e));
    }
  };
  return (
    <Dialog
      wide
      onClose={onClose}
      title={t('sheet.title')}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          {index > 0 && mode !== 'saved' && (
            <button className="btn" onClick={() => select(index - 1)}>
              {t('common.back')}
            </button>
          )}
          {measure ? (
            (!linked || !tip || xy.some(Boolean)) && <button
              data-testid="corner-confirm"
              className="btn primary"
              disabled={!dims || busy || xy.some((v) => !v.trim() || !Number.isFinite(+v) || Math.abs(+v) > 5000)}
              onClick={() => record([Number(xy[0]), Number(xy[1])])}
            >
              {t('sheet.confirm')} · {t('common.next')}
            </button>
          ) : (
            <button className="btn primary" data-testid="sheet-apply" disabled={!valid || (!onApply && mode !== 'saved' && !name.trim())} onClick={apply}>
              {t(onApply ? 'sheet.use' : mode === 'saved' ? 'common.close' : 'sheet.save')}
            </button>
          )}
        </>
      }
    >
      <div className="section">
        <p>{t('sheet.help')}</p>
        {!page && (
          <>
            <select
              className="input"
              aria-label={t('plot.paper')}
              value={PAPER_SIZES.find((s) => s.width === width && s.height === height)?.id ?? ''}
              onChange={(e) => {
                const s = PAPER_SIZES.find((q) => q.id === e.target.value);
                if (s) {
                  setWidth(s.width);
                  setHeight(s.height);
                  reset();
                }
              }}
            >
              <option value="">{t('sheet.custom')}</option>
              {PAPER_SIZES.map((q) => (
                <option key={q.id} value={q.id}>
                  {q.label}
                </option>
              ))}
            </select>
            <div className="grid2">
              {[width, height].map((v, i) => (
                <input
                  key={i}
                  type="number"
                  min={10}
                  max={5000}
                  className="input"
                  aria-label={i ? 'Y mm' : 'X mm'}
                  value={v || ''}
                  onChange={(e) => {
                    (i ? setHeight : setWidth)(+e.target.value);
                    reset();
                  }}
                />
              ))}
            </div>
            <button
              className="btn"
              onClick={() => {
                setWidth(height);
                setHeight(width);
                reset();
              }}
            >
              {t('sheet.turn')}
            </button>
          </>
        )}
        <Seg
          label={t('sheet.title')}
          value={mode}
          onChange={(v) => {
            setMode(v);
            reset();
          }}
          options={[
            { value: 'two', label: t('sheet.two') },
            { value: 'four', label: t('sheet.four') },
            { value: 'saved', label: t('sheet.saved') },
          ]}
        />
        <div className="cols2">
          <div>
            {measure && linked && tip ?
              <TargetBed key={mode + index} printer={placed} page={size} position={positioning} marks={points} onMoved={() => setXY(['',''])} /> :
              <Bed printer={placed} page={size} live={live} tip={tip} marks={points} />}
            <small>
              {width} × {height} mm · {tip ? 'X ' + tip[0].toFixed(2) + ' Y ' + tip[1].toFixed(2) : '—'}
            </small>
          </div>
          <div className="section">
            {mode === 'saved' && (
              <select
                aria-label={t('sheet.saved')}
                className="input"
                defaultValue=""
                onChange={(e) => {
                  const g = saved[+e.target.value];
                  if (g) setPoints(g.points);
                }}
              >
                <option value="" disabled>
                  {t('sheet.saved')}
                </option>
                {saved.map((g, i) => (
                  <option key={i} value={i} disabled={g.width !== width || g.height !== height}>
                    {g.name} · {g.width} × {g.height}
                  </option>
                ))}
              </select>
            )}
            {measure && (
              <>
                <strong>
                  {index + 1} / {n} · {t(('sheet.corner' + index) as MessageKey)}
                </strong>
                <details open={!linked || !tip}>
                  <summary>{t('cal.typeCoordinates')}</summary>
                <div className="grid2">
                  {['X', 'Y'].map((a, i) => (
                    <label key={a} className="field">
                      {a} mm
                      <input
                        data-testid={'corner-' + a}
                        className="input"
                        type="number"
                        step=".1"
                        value={xy[i]}
                        onChange={(e) => {
                          const v = [...xy];
                          v[i] = e.target.value;
                          setXY(v);
                        }}
                      />
                    </label>
                  ))}
                </div>
                </details>
                {linked && (
                  <>
                    {live && zClearance !== null && live.position[2]! < zClearance && setupControls('lift')}
                    {setupControls('paper')}
                    {!canCaptureCorner && live?.canMeasure && <small>{t(tip ? 'cal.cornerBlocked' : 'cal.offsetMissing')}</small>}
                    <button className="btn primary" disabled={!dims || !canCaptureCorner || busy} onClick={() => tip && record([+tip[0].toFixed(3), +tip[1].toFixed(3)])}>
                      {t('sheet.live')}
                    </button>
                  </>
                )}
              </>
            )}
            {fit && (
              <>
                <strong>
                  {fit.w.toFixed(2)} × {fit.h?.toFixed(2) ?? height} mm · {((fit.paper.rotation * 180) / Math.PI).toFixed(2)}°
                </strong>
                <span>
                  {t('sheet.error')} {fit.error.toFixed(2)} mm
                </span>
                {!valid && <Notice kind="err">{t('sheet.invalid')}</Notice>}
                {mode !== 'saved' && (
                  <label className="field">
                    {t('sheet.save')}
                    <input className="input" value={name} maxLength={70} onChange={(e) => setName(e.target.value)} />
                  </label>
                )}
              </>
            )}
            {error && <Notice kind="err">{error}</Notice>}
          </div>
        </div>
      </div>
    </Dialog>
  );
}
