// SPDX-License-Identifier: AGPL-3.0-only
/** Personal handwriting profile format — see docs/handwriting-format.md. */

export const PROFILE_FORMAT = 'inkplot-profile';
export const PROFILE_VERSION = 1;
export const STYLE_FORMAT = 'inkplot-style';

/**
 * [x, y], [x, y, t(ms)], [x, y, t, pressure 0..1] or [x, y, t, pressure, tiltX°, tiltY°].
 * Style units (mm at capture size), baseline y = 0, y down. Tilt is as captured, in screen axes.
 */
export type SamplePoint = [number, number] | [number, number, number] | [number, number, number, number] | [number, number, number, number, number, number];

export interface SampleStroke {
  points: SamplePoint[];
}

export type SampleKind = 'glyph' | 'ligature' | 'word';
export type SamplePosition = 'any' | 'initial' | 'medial' | 'final' | 'isolated';
export type SampleSourceType = 'capture' | 'goodnotes' | 'pdf-vector' | 'scan' | 'import' | 'synthesized';

export interface HandwritingSample {
  id: string;
  grapheme: string;
  kind: SampleKind;
  strokes: SampleStroke[];
  advance: number;
  entry?: [number, number];
  exit?: [number, number];
  position: SamplePosition;
  weight: number;
  source: { type: SampleSourceType; exact: boolean; ref?: string };
  /** Neighbouring graphemes when the sample was cut from a word; preferred in the same context. */
  context?: { before?: string; after?: string };
  /** Manual override of the detected joins: does the entry / exit stroke connect to a neighbour? */
  joins?: { entry?: boolean; exit?: boolean };
  createdAt: string;
  extra?: Record<string, unknown>;
}

export interface StyleMetrics {
  xHeight: number;
  capHeight: number;
  ascender: number;
  descender: number;
  wordSpacing: number;
  letterSpacing: number;
  lineHeight: number;
  /** Size of the square writing cell for kanji and kana (default 2.1 × x-height). */
  cellSize?: number;
}

export interface HandwritingStyle {
  id: string;
  name: string;
  metrics: StyleMetrics;
  samples: HandwritingSample[];
  extra?: Record<string, unknown>;
}

export interface HandwritingProfile {
  format: typeof PROFILE_FORMAT;
  version: typeof PROFILE_VERSION;
  id: string;
  name: string;
  consent: { confirmed: boolean; date?: string; note?: string };
  createdAt: string;
  updatedAt: string;
  styles: HandwritingStyle[];
  /** Character collections the writer made for training (names, words they use, a word list). */
  collections?: CustomCollection[];
  extra?: Record<string, unknown>;
}

export interface CustomCollection {
  id: string;
  name: string;
  /** Graphemes, each once. */
  chars: string[];
}

/** Stand-alone style export (`.inkfont.json`). */
export interface StyleExport {
  format: typeof STYLE_FORMAT;
  version: typeof PROFILE_VERSION;
  exportedFrom?: { profileName: string };
  style: HandwritingStyle;
}

export interface ProfileSummary {
  id: string;
  name: string;
  updatedAt: string;
  styles: { id: string; name: string; sampleCount: number; graphemeCount: number }[];
}
