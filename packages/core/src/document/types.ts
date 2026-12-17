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

export type InkPoint = [number, number] | [number, number, number] | [number, number, number, number];

/** One pen-down stroke: ordered points [x, y, t?, p?] in object-local mm. t = ms, p = 0..1. */
export interface InkStroke {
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
  source?: { kind: 'freehand' | 'goodnotes' | 'pdf' | 'svg' | 'capture'; exact: boolean; ref?: string };
}

export interface TextObject extends ObjectBase {
  type: 'text';
  text: string;
  font: FontRef;
  /** x-height in mm (the height of lowercase "x"). */
  xHeight: number;
  /** Box width in mm: horizontal text wraps at it (0 = no wrapping); vertical columns fill it from the right edge (0 = as wide as needed). */
  width: number;
  /** Start, centre or end of each line (for vertical text: top, middle, bottom of each column). */
  align: 'left' | 'center' | 'right';
  /** Horizontal lines (default) or vertical columns from right to left (縦書き). */
  writingMode?: 'horizontal' | 'vertical';
  /** Vertical text: column length in mm for wrapping; 0 or absent = no wrapping. */
  height?: number;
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

export interface Page {
  id: string;
  name?: string;
  width: number;
  height: number;
  margins: Margins;
  background: PageBackground;
  /** Editor guide lines in page mm (never plotted). */
  guides?: { x: number[]; y: number[] };
  layers: Layer[];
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
}

export interface DocumentSummary {
  id: string;
  name: string;
  updatedAt: string;
  pageCount: number;
  firstPage?: { width: number; height: number };
}
