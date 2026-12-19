// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useState } from 'react';
import {
  alignPaper,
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
  marks = [],
  bounds,
  program,
}: {
  program?: PlotProgram | null;
  printer: PrinterProfile;
  page: Size;
  tip?: Vec2;
  marks?: Vec2[];
  bounds?: Vec2[];
}) {
  const t = useT(),
    l = p.limits;
  const w = p.bed.width,
    h = p.bed.height;
  const m = page.margins;
  const pl = p.paper.originX !== null && p.paper.originY !== null && p.pen.offsetX !== null && p.pen.offsetY !== null ? placementFromProfile(p) : null;
  const polygon = (points: Vec2[]) =>
    points
      .map((q) => {
        const [x, y] = pageToMachine(pl!, q);
        return [x + pl!.offsetX, y + pl!.offsetY].join(',');
      })
      .join(' ');
  return (
    <svg viewBox={[-5, -5, w + 10, h + 10].join(' ')} style={{ width: '100%', maxHeight: 280 }} role="img" aria-label={t('sheet.title')}>
      <g transform={'translate(0 ' + h + ') scale(1 -1)'}>
        <rect width={w} height={h} fill="#8191ac" fillOpacity=".15" stroke="currentColor" />
        {pl && (
          <>
            <rect
              x={l.xMin + pl.offsetX}
              y={l.yMin + pl.offsetY}
              width={l.xMax - l.xMin}
              height={l.yMax - l.yMin}
              fill="none"
              stroke="#c67513"
              strokeDasharray="3 2"
            />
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
        {tip && <circle cx={tip[0]} cy={tip[1]} r={3} fill="#dc4938" />}
      </g>
    </svg>
  );
}

export function usePosition(p: PrinterProfile, clearance?: number) {
  const t = useT(),
    confirm = useConfirm();
  const [step, setStep] = useState(0.1);
  const [linked, setLinked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void api.links
      .list()
      .then((r) => {
        if (active) setLinked(r.enabled && !r.links[p.id]?.disabled && r.links[p.id]?.kind === 'moonraker');
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [p.id]);
  const live = useMoon(linked ? p.id : undefined)?.live;
  const z = p.pen.zUp === null ? null : Math.max(clearance ?? 0, p.pen.zUp);
  const tip: Vec2 | undefined =
    live?.position.length === 3 && p.pen.offsetX !== null && p.pen.offsetY !== null
      ? [live.position[0]! + p.pen.offsetX, live.position[1]! + p.pen.offsetY]
      : undefined;
  const ready = !!(live?.canJog && tip && z !== null);
  const safe = ready && live!.position[2]! >= z!;
  const [waiting, wait] = useState<typeof live>();
  const can = (axis: string, sign: number) => {
    if (!ready || !live || busy || (waiting && waiting === live) || error) return false;
    const i = 'XYZ'.indexOf(axis);
    const target = live.position[i]! + sign * step;
    const l = p.limits;
    if (i === 2) return step <= 1 && target >= Math.max(l.zMin, p.pen.zDown ?? p.pen.zUp!) && target <= l.zMax;
    return safe && target >= (i ? l.yMin : l.xMin) && target <= (i ? l.yMax : l.xMax);
  };
  const jog = async (axis: string, sign: number) => {
    const text = axis + ' ' + sign * step + ' mm';
    if (!can(axis, sign) || !(await confirm(t('moon.clear'), { title: text, confirmLabel: text, danger: true }))) return;
    setBusy(true);
    setError('');
    try {
      await api.links.motion(p.id, 'jog', axis, step * sign, axis === 'Z' ? Math.min(p.feeds.z, 1) : Math.min(p.feeds.travel, 5), z ?? undefined);
      wait(live);
    } catch (e) {
      setError(linkErrorMessage(t, e));
    } finally {
      setBusy(false);
    }
  };

  const controls = (axes: string[]) =>
    linked && (
      <>
        {!safe && <Notice>{t('sheet.raise')}</Notice>}
        <Seg
          label={t('moon.step')}
          value={String(step)}
          options={(axes.includes('Z') ? [0.05, 0.1, 1] : [0.1, 1, 10]).map((v) => ({ value: String(v), label: v + ' mm' }))}
          onChange={(v) => setStep(+v)}
        />
        <div className="grid2">
          {axes.flatMap((a) =>
            [-1, 1].map((d) => (
              <button key={a + d} className="btn" disabled={!can(a, d)} onClick={() => jog(a, d)}>
                {a} {d > 0 ? '+' : '−'}
              </button>
            )),
          )}
        </div>
      </>
    );
  return { controls, live, tip, safe: !!safe && !error && waiting !== live, linked, busy, error, setError };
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
  const { controls, tip, safe, linked, busy, error, setError } = usePosition(p, clearance);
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
  const record = () => {
    const next = points.slice();
    next[index] = [Number(xy[0]), Number(xy[1])];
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
            <button
              data-testid="corner-confirm"
              className="btn primary"
              disabled={!dims || busy || xy.some((v) => !v.trim() || !Number.isFinite(+v) || Math.abs(+v) > 5000)}
              onClick={record}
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
            <Bed printer={placed} page={size} tip={tip} marks={points} />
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
                {linked && (
                  <>
                    {controls(['X', 'Y'])}
                    <button className="btn" disabled={!safe || busy} onClick={() => tip && setXY(tip.map((v) => v.toFixed(3)))}>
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
