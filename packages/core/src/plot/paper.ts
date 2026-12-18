// SPDX-License-Identifier: AGPL-3.0-only
import { Checker, ValidationError } from '../validate.js';
import type { PrinterProfile } from '../printer/types.js';
import { PREVIEW_FEEDS } from './motion.js';

/** A kind of paper or card to plot on (kept with the settings, like the saved pens). */
export interface PaperType {
  id: string;
  name: string;
  /** Thickness in mm. */
  thickness: number;
  /** Highest drawing speed on this paper (mm/s). Absent: the printer's drawing speed. */
  drawSpeed?: number;
}

/** At most this many saved paper types. */
export const MAX_PAPER_TYPES = 32;
/** Thinnest and thickest paper accepted (mm). */
export const PAPER_THICKNESS = { min: 0.02, max: 5 } as const;
/**
 * Thickness assumed for the paper the pen contact height was found on, when the printer profile
 * does not say (80 g/m² office paper).
 */
export const DEFAULT_CONTACT_PAPER_MM = 0.1;

export function validatePaperTypes(data: unknown): PaperType[] {
  const c = new Checker();
  const out: PaperType[] = [];
  if (c.arr('$.papers', data, MAX_PAPER_TYPES)) {
    const ids = new Set<string>();
    data.forEach((p, i) => {
      const path = `$.papers[${i}]`;
      if (!c.obj(path, p)) return;
      if (c.id(`${path}.id`, p.id)) {
        if (ids.has(p.id)) c.fail(`${path}.id`, 'duplicate id');
        ids.add(p.id);
      }
      c.str(`${path}.name`, p.name, 100);
      c.num(`${path}.thickness`, p.thickness, PAPER_THICKNESS.min, PAPER_THICKNESS.max);
      if (p.drawSpeed !== undefined) c.num(`${path}.drawSpeed`, p.drawSpeed, 0.1, 1000);
      out.push({
        id: p.id as string,
        name: p.name as string,
        thickness: p.thickness as number,
        ...(p.drawSpeed !== undefined ? { drawSpeed: p.drawSpeed as number } : {}),
      });
    });
  }
  if (c.issues.length) throw new ValidationError(c.issues);
  return out;
}

/** How a paper type changes a plot on a printer. */
export interface PaperAdjustment {
  /** How much higher than calibrated the pen goes, down and up alike (mm, never negative). */
  lift: number;
  /** Drawing speed (mm/s): the printer's, or the paper's highest when that is slower. */
  draw: number;
  /** The paper is thinner than the one the contact height was found on. The pen is not lowered for it. */
  thinner: boolean;
}

/**
 * Thicker paper puts its surface higher, so the pen goes up by the difference to the paper the contact
 * height was found on: the same pressure when drawing, the same clearance when travelling. The pen is
 * never lowered below the calibrated heights: on thinner paper it may not reach the paper, and the
 * contact height has to be found again on that paper.
 */
export function paperAdjustment(paper: Pick<PaperType, 'thickness' | 'drawSpeed'> | null | undefined, profile: { pen: Pick<PrinterProfile['pen'], 'paperThickness'>; feeds: Pick<PrinterProfile['feeds'], 'draw'> } | null): PaperAdjustment {
  const draw = profile?.feeds.draw ?? PREVIEW_FEEDS.draw;
  if (!paper) return { lift: 0, draw, thinner: false };
  if (!(paper.thickness >= PAPER_THICKNESS.min && paper.thickness <= PAPER_THICKNESS.max)) throw new RangeError(`Paper thickness ${paper.thickness} mm is outside ${PAPER_THICKNESS.min}–${PAPER_THICKNESS.max} mm`);
  if (paper.drawSpeed !== undefined && !(paper.drawSpeed > 0)) throw new RangeError(`Drawing speed ${paper.drawSpeed} mm/s is not positive`);
  const diff = Math.round((paper.thickness - (profile?.pen.paperThickness ?? DEFAULT_CONTACT_PAPER_MM)) * 1000) / 1000;
  return { lift: Math.max(0, diff), draw: paper.drawSpeed !== undefined ? Math.min(draw, paper.drawSpeed) : draw, thinner: diff < 0 };
}
