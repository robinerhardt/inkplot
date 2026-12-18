// SPDX-License-Identifier: AGPL-3.0-only
/**
 * InkPlot document model (format "inkplot-document", version 1).
 * Units: millimetres. Page origin: top-left, y down. Rotation: degrees, clockwise on screen.
 */

export const DOCUMENT_FORMAT = 'inkplot-document';
export const DOCUMENT_VERSION = 1;

export interface Margins {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface Transform {
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
}

/** A physical pen. Objects reference pens; distinct pens produce tool changes when plotting. */
export interface Pen {
  id: string;
  name: string;
  color: string;
  /** Nominal line width in mm (visual preview only; the pen decides on paper). */
  width: number;
}

export type InkPoint = [number, number] | [number, number, number] | [number, number, number, number] | [number, number, number, number, number, number];

/** One pen-down stroke: ordered points [x, y, t?, p?] in object-local mm. t = ms, p = 0..1. */
export interface InkStroke {
  /** Raw per-record pressure values on the first polyline, independent of flattened geometry. */
  sourcePressure?: number[];
  points: InkPoint[];
  /** Original colour from the source, kept for reference when pens are remapped. */
  color?: string;
}

export interface HatchFill {
  mode: 'hatch';
  spacing: number;
  angle: number;
  crossHatch?: boolean;
}

export type FillStyle = { mode: 'none' } | HatchFill;

export type FontRef =
  | { kind: 'single-line'; fontId: string }
  | { kind: 'handwriting'; profileId: string; styleId: string };

/** `exact`: no variation and no random choices; the seed has no effect. */
export type VariationPreset = 'exact' | 'consistent' | 'neat' | 'natural' | 'casual' | 'varied';

export interface ObjectBase {
  id: string;
  name?: string;
  transform: Transform;
  /** Pen id; falls back to the layer pen, then the document's first pen. */
  penId?: string;
  locked?: boolean;
  hidden?: boolean;
  /** When false the object is shown but never plotted (e.g. reference images). */
  plot?: boolean;
}

export interface PathObject extends ObjectBase {
  type: 'path';
  /** SVG path data in local mm. */
  d: string;
  fill?: FillStyle;
}

export interface RectObject extends ObjectBase {
  type: 'rect';
  width: number;
  height: number;
  radius?: number;
  fill?: FillStyle;
}

export interface EllipseObject extends ObjectBase {
  type: 'ellipse';
  rx: number;
  ry: number;
  fill?: FillStyle;
}

export interface LineObject extends ObjectBase {
  type: 'line';
  x2: number;
  y2: number;
}

export interface InkObject extends ObjectBase {
  type: 'ink';
  strokes: InkStroke[];
  source?: { kind: 'freehand' | 'goodnotes' | 'pdf' | 'scan' | 'svg' | 'capture'; exact: boolean; ref?: string };
  /** Set when the strokes are a signature from the signature library (placed by the user). */
  signature?: { id: string; name: string };
}

export interface TextObject extends ObjectBase {
  type: 'text';
  text: string;
  font: FontRef;
  /** x-height in mm (the height of lowercase "x"). */
  xHeight: number;
  /** Box width in mm: horizontal text wraps at it (0 = no wrapping); vertical columns fill it from the right edge (0 = as wide as needed). */
  width: number;
  /**
   * Start, centre or end of each line (for vertical text: top, middle, bottom of each column).
   * `justify`: full lines reach both edges.
   */
  align: 'left' | 'center' | 'right' | 'justify';
  /** Horizontal lines (default) or vertical columns from right to left (縦書き). */
  writingMode?: 'horizontal' | 'vertical';
  /**
   * Box height in mm; 0 or absent = open. Vertical text wraps its columns at it. Horizontal
   * text is not cut: lines below it are reported as not fitting.
   */
  height?: number;
  /** Extra space between paragraphs, as a multiple of the line pitch (default 0). */
  paragraphSpacing?: number;
  /** Indent of each paragraph's first line, mm (default 0). */
  indent?: number;
  /** The text continues a paragraph from the previous page: its first line is not indented. */
  continued?: boolean;
  /**
   * Keep to the paper's ruling: lines (columns) `pitch` mm apart, on the rules (horizontal) or
   * between them (vertical). With `cell`: manuscript paper (原稿用紙), one character per square of
   * `cell` mm; `xHeight` then follows from the cell. The line height setting does not apply.
   */
  ruling?: { pitch: number; cell?: number };
  /** Read furigana written as 漢字《かんじ》 or ｜base《reading》 (default true). */
  ruby?: boolean;
  /** Line height as a multiple of the font's natural line height. */
  lineHeight: number;
  /** `connect`: join letters within words where the samples have lead-in / lead-out strokes. */
  variation: { preset: VariationPreset; intensity: number; seed: number; connect?: boolean };
}

export interface ImageObject extends ObjectBase {
  type: 'image';
  /** data: URL (PNG/JPEG only). Never plotted directly. */
  href: string;
  width: number;
  height: number;
}

export interface GroupObject extends ObjectBase {
  type: 'group';
  children: DocObject[];
}

export type DocObject =
  | PathObject
  | RectObject
  | EllipseObject
  | LineObject
  | InkObject
  | TextObject
  | ImageObject
  | GroupObject;

export type DocObjectType = DocObject['type'];

export interface Layer {
  id: string;
  name: string;
  visible: boolean;
  locked: boolean;
  penId?: string;
  objects: DocObject[];
}

export interface PageBackground {
  /** Visual guide only — never plotted. */
  kind: 'none' | 'grid' | 'lines' | 'dots';
  spacing: number;
}

/**
 * Printed features of a stationery template, shown as guides and never plotted: boxes (postal
 * code, stamp), single lines, ruled areas and manuscript squares (原稿用紙). Page mm.
 */
export type PageMark =
  | { kind: 'box'; x: number; y: number; width: number; height: number }
  | { kind: 'line'; x1: number; y1: number; x2: number; y2: number }
  /** Rules `pitch` mm apart across the area, its edges included (vertical: columns). */
  | { kind: 'rules'; x: number; y: number; width: number; height: number; pitch: number; vertical?: boolean }
  /** Squares of `cell` mm: `cols` × `rows`, with `gap` mm between lines (vertical: between columns). */
  | { kind: 'cells'; x: number; y: number; cols: number; rows: number; cell: number; gap: number; vertical?: boolean };

export interface Page {
  id: string;
  name?: string;
  width: number;
  height: number;
  margins: Margins;
  background: PageBackground;
  /** Editor guide lines in page mm (never plotted). */
  guides?: { x: number[]; y: number[] };
  /** Template guides: boxes, rules, manuscript squares (never plotted). */
  marks?: PageMark[];
  layers: Layer[];
}

/** Text areas a stationery template offers. `name`: the recipient's name where it has its own column (Japanese addresses). */
export type FrameRole = 'body' | 'recipient' | 'name' | 'sender' | 'date' | 'greeting';

/** How a letter was written, kept so it can be opened again and re-flowed. */
export interface LetterSpec {
  /** Template id (see `PAGE_TEMPLATES`). */
  template: string;
  /** Text per area; the body flows across as many pages as it needs. */
  fields: Partial<Record<FrameRole, string>>;
  font: FontRef;
  /** x-height of the body, mm (other areas scale from it). */
  xHeight: number;
  lineHeight: number;
  paragraphSpacing: number;
  indent: number;
  align: TextObject['align'];
  variation: TextObject['variation'];
  /** Ruled templates: write on the rules (default true). */
  followRuling?: boolean;
  /** A signature from the library, placed below the last line of the body, `width` mm wide. */
  signature?: { id: string; width: number };
}

export interface InkDocument {
  format: typeof DOCUMENT_FORMAT;
  version: typeof DOCUMENT_VERSION;
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  pens: Pen[];
  pages: Page[];
  /** Present when the document was made in the letter studio. */
  letter?: LetterSpec;
}

export interface DocumentSummary {
  id: string;
  name: string;
  updatedAt: string;
  pageCount: number;
  firstPage?: { width: number; height: number };
}
