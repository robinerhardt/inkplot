// SPDX-License-Identifier: AGPL-3.0-only
import { useEffect, useMemo, useState } from 'react';
import { createDocument, identityTransform, newId, type InkDocument, type InkObject, type Page, type Vec2 } from '@inkplot/core';
import { useT } from '../i18n';
import { defaultNamesFor } from '../messages';
import { traceInk } from '../traceInk';
import { Dialog, Notice } from '../ui';
import { ImportSamples } from './ImportSamples';
import type { ImportTarget } from './ImportDialog';
import { ObjectView } from './render';

export interface TraceImage {
  href: string;
  pixels?: ReturnType<typeof grayscale>;
  paper?: { width: number; height: number };
}

export function grayscale(img: HTMLImageElement | HTMLCanvasElement) {
  const width = img instanceof HTMLImageElement ? img.naturalWidth : img.width;
  const height = img instanceof HTMLImageElement ? img.naturalHeight : img.height;
  const scale = Math.min(1, 1024 / Math.max(width, height));
  const canvas = document.createElement('canvas');
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  // Keep thin pen marks when resizing: pool the darkest pixel in each cell.
  // Limit the intermediate canvas to twice the tracing resolution.
  const cw = canvas.width = Math.min(w * 2, width);
  const ch = canvas.height = Math.min(h * 2, height);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, cw, ch);
  ctx.drawImage(img, 0, 0, cw, ch);
  const rgba = ctx.getImageData(0, 0, cw, ch).data;
  const gray = new Uint8Array(w * h).fill(255);
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
    const i = 4 * (y * cw + x);
    const j = Math.floor(y * h / ch) * w + Math.floor(x * w / cw);
    const value = Math.round(0.299 * rgba[i]! + 0.587 * rgba[i+1]! + 0.114 * rgba[i+2]!);
    gray[j] = Math.min(gray[j]!, value);
  }
  canvas.width = canvas.height = 0;
  return { gray, w, h, scale };
}

export function TraceDialog({ image, name, onBack, onNewDocument, target, busy, onClose }: {
  image: TraceImage; name: string; onBack: () => void; onNewDocument: (d: InkDocument) => void;
  target?: ImportTarget; busy: boolean; onClose: () => void;
}) {
  const t = useT();
  const [pixels, setPixels] = useState<ReturnType<typeof grayscale> | null>(image.pixels ?? null);
  const [failed, setFailed] = useState(false);
  const [threshold, setThreshold] = useState(160);
  const [smoothing, setSmoothing] = useState(1);
  const [assign, setAssign] = useState(false);
  useEffect(() => {
    if (image.pixels) return;
    let active = true;
    const img = new Image();
    img.src = image.href;
    void img.decode().then(() => { if (active) setPixels(grayscale(img)); }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [image.href, image.pixels]);
  const paths = useMemo(() => pixels && traceInk(pixels.gray, pixels.w, pixels.h, threshold, smoothing), [pixels, threshold, smoothing]);
  const ready = !!pixels && !!paths?.length && !busy;
  if (assign && paths) return <ImportSamples input={{ source: 'scan', lines: paths }} onClose={() => setAssign(false)} />;
  function make(lines: Vec2[][], page?: Page): InkObject {
    const { w, h, scale } = pixels!;
    const m = page?.margins;
    const k = page && m ? Math.min((page.width-m.left-m.right)/w, (page.height-m.top-m.bottom)/h, 25.4/(96*scale)) : 1;
    const sx = page && image.paper ? image.paper.width/w : k;
    const sy = page && image.paper ? image.paper.height/h : k;
    return {
      type: 'ink', name, id: page ? newId('ink') : 'preview', source: { kind: 'scan', exact: false },
      transform: image.paper ? identityTransform() : identityTransform(m?.left ?? 0, m?.top ?? 0),
      strokes: lines.map(line => ({ points: line.map(([x, y]) => [x*sx, y*sy]) })),
    };
  }
  return <Dialog wide onClose={onBack} title={t('import.trace')} footer={<>
    <button className="btn" onClick={onBack}>{t('common.back')}</button>
    {target && !image.paper && <button className="btn" disabled={!ready} onClick={() => {
      target.insert([make(paths!, target.doc.pages[target.pageIndex]!)], []);
      onClose();
    }}>{t('import.intoCurrent')}</button>}
    <button className="btn primary" data-testid="trace-document" disabled={!ready} onClick={() => {
      const doc = createDocument(name, image.paper?.width, image.paper?.height, defaultNamesFor(t));
      const page = doc.pages[0]!;
      page.layers[0]!.objects.push(make(paths!, page));
      onNewDocument(doc);
    }}>{t('import.asNewDocument')}</button>
  </>}>
    <Notice>{t('import.traceHint')}</Notice>
    <div className="grid2">
      <label className="field">{t('import.threshold')} · {threshold}
        <input type="range" min={1} max={254} value={threshold} onChange={e => setThreshold(e.target.valueAsNumber)} />
      </label>
      <label className="field">{t('import.smoothing')} · {smoothing}
        <input type="range" min={0} max={3} step={0.25} value={smoothing} onChange={e => setSmoothing(e.target.valueAsNumber)} />
      </label>
    </div>
    <div className="grid2">
      <img src={image.href} alt={name} style={{ width:'100%', height:240, objectFit:'contain' }} />
      {pixels && paths?.length ? <svg data-testid="trace-preview" className="preview-paper" viewBox={`0 0 ${pixels.w} ${pixels.h}`} style={{ width: '100%', height: 240 }}>
        <ObjectView obj={make(paths)} pens={new Map()} inheritedPen={{ id:'preview', name:'', color:'#1b1f27', width:Math.max(1, pixels.w / 500) }} resolver={{ getStyle: () => undefined }} />
      </svg> : <Notice kind="warn">{!pixels && !failed ? t('common.loading') : t('import.traceEmpty')}</Notice>}
    </div>
    <button className="btn" data-testid="import-samples" disabled={!ready} onClick={() => setAssign(true)}>{t('editor.addToProfile')}</button>
  </Dialog>;
}
