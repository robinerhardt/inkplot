// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Letters: a stationery template, the text of each area and one set of layout choices make a
 * document. The body flows through the template's body areas, page after page, as far as it
 * needs. The result is an ordinary document (text objects on pages) and goes through the same
 * geometry and plot pipeline as anything else.
 */
import { identityTransform } from './factory.js';
import { signatureInk, type SignatureRecord } from './signature.js';
import { findTemplate, PAGE_TEMPLATES, pageFromTemplate, type PageTemplate, type TemplateFrame } from './templates.js';
import type { FrameRole, LetterSpec, Page, TextObject } from './types.js';
import { layoutOptionsFor, textProviderFor, type ResourceResolver } from '../plot/geometry.js';
import { newId } from '../random.js';
import { flowText } from '../text/flow.js';
import { gridXHeight, layoutText, type GlyphIssue, type GlyphProvider } from '../text/layout.js';

/** Space between the last line of the body and the signature, mm. */
const SIGNATURE_GAP = 3;

export interface LetterResult {
  pages: Page[];
  /** Every character not written from a matching sample, over all areas (positions are not kept). */
  issues: GlyphIssue[];
  /** Areas whose text does not fit (a card or envelope has one page; letters stop at `maxPages`). */
  overflow: FrameRole[];
  /** False if the font is not available; the pages then hold no text. */
  fontAvailable: boolean;
  /**
   * What happened to the chosen signature: placed; missing from the library; not placed because
   * the letter is vertical; or no room left within the page limit.
   */
  signature?: 'placed' | 'missing' | 'vertical' | 'no-room';
}

const HEADER_GAP = 6;

/** Areas in reading order, which is also the order the pen writes them. */
const ROLE_ORDER: readonly FrameRole[] = ['greeting', 'sender', 'recipient', 'name', 'date', 'body'];

type Rect = { x: number; y: number; width: number; height: number };

/** A text object for one area of a letter. */
function areaText(spec: LetterSpec, provider: GlyphProvider, frame: TemplateFrame, rect: Rect, text: string, part: number): TextObject {
  const ruling = spec.followRuling === false ? undefined : frame.ruling;
  const body = frame.role === 'body';
  const obj: TextObject = {
    id: newId('obj'),
    type: 'text',
    transform: identityTransform(rect.x, rect.y),
    text,
    font: structuredClone(spec.font),
    xHeight: ruling?.cell ? Math.round(gridXHeight(provider.metrics, ruling.cell) * 1000) / 1000 : spec.xHeight * (frame.size ?? 1),
    width: rect.width,
    height: rect.height,
    align: frame.align ?? (body ? spec.align : 'left'),
    writingMode: frame.vertical ? 'vertical' : 'horizontal',
    lineHeight: spec.lineHeight,
    variation: { ...spec.variation, seed: (spec.variation.seed + part * 7919) >>> 0 },
  };
  if (body && spec.paragraphSpacing) obj.paragraphSpacing = spec.paragraphSpacing;
  if (body && spec.indent) obj.indent = spec.indent;
  if (ruling) obj.ruling = { ...ruling };
  return obj;
}

function mergeIssues(into: Map<string, GlyphIssue>, list: readonly GlyphIssue[]): void {
  for (const it of list) {
    const key = `${it.resolution}\u0000${it.grapheme}`;
    const prev = into.get(key);
    if (prev) {
      prev.count += it.count;
      if (it.approximate) prev.approximate = true;
    } else into.set(key, { ...it, positions: [] });
  }
}

/** Lay out a letter as pages. */
export interface LetterOptions {
  maxPages?: number;
  /** The library signature `spec.signature` names, when the user chose one. */
  signature?: SignatureRecord;
  /** The name of each page's layer (default "Layer 1"). */
  layerName?: string;
}

export function buildLetter(spec: LetterSpec, resources: ResourceResolver, opts: LetterOptions = {}): LetterResult {
  const maxPages = opts.maxPages ?? 40;
  const t: PageTemplate = findTemplate(spec.template) ?? PAGE_TEMPLATES[0]!;
  const first = pageFromTemplate(t, opts.layerName);
  const pages: Page[] = [first];
  const provider = textProviderFor({ font: spec.font } as TextObject, resources);
  if (!provider) return { pages, issues: [], overflow: [], fontAvailable: false };

  const issues = new Map<string, GlyphIssue>();
  const overflow: FrameRole[] = [];
  const text = (role: FrameRole) => (spec.fields[role] ?? '').replace(/\r\n?/g, '\n');

  // Areas other than the body, first page only: placed top to bottom (a floating area moves up
  // below the filled ones), written in reading order.
  let headerBottom = -1;
  const placed: { frame: TemplateFrame; obj: TextObject }[] = [];
  for (const frame of [...t.frames].sort((a, b) => a.y - b.y)) {
    if (frame.role === 'body') continue;
    const value = text(frame.role);
    if (!value.trim()) continue;
    const y = frame.float ? Math.min(frame.y, headerBottom >= 0 ? headerBottom + HEADER_GAP : t.margins.top) : frame.y;
    const obj = areaText(spec, provider, frame, { ...frame, y }, value, 0);
    const layout = layoutText(value, provider, layoutOptionsFor(obj, provider, resources));
    mergeIssues(issues, layout.issues);
    if (layout.rest !== undefined || layout.overflow) overflow.push(frame.role);
    placed.push({ frame, obj });
    if (!frame.vertical) headerBottom = Math.max(headerBottom, y + Math.min(frame.height, layout.height));
  }
  placed.sort((a, b) => ROLE_ORDER.indexOf(a.frame.role) - ROLE_ORDER.indexOf(b.frame.role));
  first.layers[0]!.objects.push(...placed.map((p) => p.obj));

  // The body flows through the body areas of each page in turn.
  const bodyFrames = t.frames.filter((f) => f.role === 'body');
  const bodyText = text('body');
  const pageLimit = Math.max(1, Math.min(t.pages ?? maxPages, maxPages));
  const rectOf = (i: number): { frame: TemplateFrame; rect: Rect; page: number } => {
    const page = Math.floor(i / bodyFrames.length);
    const frame = bodyFrames[i % bodyFrames.length]!;
    if (!t.flexibleBody) return { frame, rect: frame, page };
    // Western letters: start below the filled areas above the body, or at the top margin.
    const bottom = frame.y + frame.height;
    const top = page === 0 && headerBottom >= 0 ? Math.min(frame.y, headerBottom + HEADER_GAP) : t.margins.top;
    return { frame, rect: { x: frame.x, y: top, width: frame.width, height: bottom - top }, page };
  };
  const result = (signature?: LetterResult['signature']): LetterResult => ({ pages, issues: [...issues.values()], overflow, fontAvailable: true, ...(signature ? { signature } : {}) });
  if (!bodyFrames.length) return result(spec.signature ? 'no-room' : undefined);

  // Where the body ends: the area index and the y below its last line.
  let end = { index: 0, y: rectOf(0).rect.y };
  if (bodyText.trim()) {
    const flow = flowText(bodyText, provider, (i) => {
      const { frame, rect } = rectOf(i);
      return layoutOptionsFor(areaText(spec, provider, frame, rect, '', i), provider, resources);
    }, pageLimit * bodyFrames.length);
    if (!flow.complete) overflow.push('body');
    flow.parts.forEach((part, i) => {
      const { frame, rect, page } = rectOf(i);
      while (pages.length <= page) pages.push(pageFromTemplate(t, opts.layerName));
      const obj = areaText(spec, provider, frame, rect, part.text, i);
      if (part.continued) obj.continued = true;
      pages[page]!.layers[0]!.objects.push(obj);
      mergeIssues(issues, part.layout.issues);
      end = { index: i, y: rect.y + part.layout.height };
    });
  }
  if (!spec.signature) return result();
  if (!opts.signature || opts.signature.id !== spec.signature.id) return result('missing');
  if (bodyFrames.some((f) => f.vertical)) return result('vertical');

  // The signature goes below the last line of the body, aligned like the text; when the area is
  // full it moves to the next area or page.
  const sig = opts.signature;
  const width = spec.signature.width;
  const height = sig.width > 0 ? (sig.height * width) / sig.width : 0;
  for (let i = end.index; i < pageLimit * bodyFrames.length; i++) {
    const { rect, page } = rectOf(i);
    const y = i === end.index ? end.y + SIGNATURE_GAP : rect.y;
    if (y + height > rect.y + rect.height || width > rect.width) continue;
    while (pages.length <= page) pages.push(pageFromTemplate(t, opts.layerName));
    const x = spec.align === 'right' ? rect.x + rect.width - width : spec.align === 'center' ? rect.x + (rect.width - width) / 2 : rect.x;
    pages[page]!.layers[0]!.objects.push(signatureInk(sig, { id: newId('obj'), x, y, width }));
    return result('placed');
  }
  return result('no-room');
}
