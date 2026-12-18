// SPDX-License-Identifier: AGPL-3.0-only
import { useMemo, useRef, useState, type PointerEvent } from 'react';
import { boundsOf, identityTransform, newId, type InkObject, type Vec2 } from '@inkplot/core';
import { AssignStrokesDialog } from '../editor/AssignStrokes';
import { useT } from '../i18n';
import { capturePointer } from '../pen';
import { Dialog, Notice } from '../ui';
import { polylinesToD } from './render';

export interface SampleInput {
  lines: readonly (readonly Vec2[])[];
  source: 'goodnotes' | 'pdf' | 'scan';
}

// Select whole strokes by their bounding-box centres. Keep source order and
// direction intact, even if a descender or ascender crosses the selection.
export function ImportSamples({ input, onClose }: { input: SampleInput; onClose: () => void }) {
  const t = useT();
  const exceeded = input.lines.length > 20000 || input.lines.reduce((n, l) => n + l.length, 0) > 500000;
  if (exceeded) return <Dialog title={t('editor.addToProfile')} onClose={onClose}><Notice kind="warn">{t('import.smaller')}</Notice></Dialog>;
  return <Region input={input} onClose={onClose} />;
}

function Region({ input, onClose }: { input: SampleInput; onClose: () => void }) {
  const t = useT();
  const [objects, setObjects] = useState<InkObject[] | null>(null);
  const origin = useRef<Vec2 | null>(null);
  const [box, setBox] = useState<ReturnType<typeof boundsOf> | null>(null);
  const lines = input.lines;
  const all = useMemo(() => boundsOf(lines), [lines]);
  const centres = useMemo(() => lines.map(line => {
    const b = boundsOf([line]);
    return [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2] as Vec2;
  }), [lines]);
  const chosen = useMemo(() => lines.filter((_, i) => {
    const [x, y] = centres[i]!;
    return !box || (x >= box.minX && x <= box.maxX && y >= box.minY && y <= box.maxY);
  }), [box, centres, lines]);
  const drawing = useMemo(() => polylinesToD(lines), [lines]);
  const tooLarge = chosen.length > 500 || chosen.reduce((n, l) => n + l.length, 0) > 50000;
  const at = (e: PointerEvent<SVGSVGElement>): Vec2 => {
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(e.currentTarget.getScreenCTM()!.inverse());
    return [p.x, p.y];
  };
  if (objects) return <AssignStrokesDialog objects={objects} onClose={() => setObjects(null)} />;
  const w = all.maxX - all.minX, h = all.maxY - all.minY;
  const pad = Math.max(1, w, h) * 0.05;
  return (
    <Dialog title={t('editor.addToProfile')} wide onClose={onClose} footer={<>
      <button className="btn" onClick={onClose}>{t('common.back')}</button>
      <button className="btn" disabled={!box} onClick={() => setBox(null)}>{t('import.allInk')}</button>
      <button className="btn primary" data-testid="samples-next" disabled={!chosen.length || tooLarge} onClick={() => setObjects([{
        id: newId('ink'), type: 'ink', transform: identityTransform(),
        strokes: chosen.map(l => ({ points: l.map(([x, y]) => [x, y]) })),
        source: { kind: input.source, exact: input.source === 'goodnotes' },
      }])}>{t('common.next')}</button>
    </>}>
      <p>{t('import.selectInk')}</p>
      {input.source !== 'goodnotes' && <Notice kind="warn">{t('import.inferred')}</Notice>}
      <svg className="preview-paper" data-testid="samples-area" viewBox={`${all.minX-pad} ${all.minY-pad} ${w+2*pad} ${h+2*pad}`}
        style={{ width: '100%', height: '42vh', touchAction: 'none', cursor: 'crosshair' }}
        onPointerDown={e => { if (!e.isPrimary) return; capturePointer(e.currentTarget, e.pointerId); origin.current = at(e); }}
        onPointerMove={e => { if (origin.current && e.isPrimary) setBox(boundsOf([[origin.current, at(e)]])); }}
        onPointerUp={() => { origin.current = null; }} onPointerCancel={() => { origin.current = null; }}>
        <g fill="none" strokeWidth={pad / 20} strokeLinecap="round">
          <path d={drawing} stroke="#adb4c1" />
          <path d={box ? polylinesToD(chosen) : drawing} stroke="#1b1f27" />
          {box && <rect x={box.minX} y={box.minY} width={box.maxX-box.minX} height={box.maxY-box.minY} stroke="#2f5bd3" fill="#2f5bd31a" />}
        </g>
      </svg>
      <span role="status">{t('hw.selectedStrokes', { n: chosen.length, m: lines.length })}</span>
      {tooLarge && <Notice kind="warn">{t('import.smaller')}</Notice>}
    </Dialog>
  );
}
