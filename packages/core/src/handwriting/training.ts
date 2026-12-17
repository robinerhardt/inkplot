// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Training recommendations: which characters to capture next, how many variants each
 * should have, and short phrases from the writer's own text that cover what is missing.
 * All rule-based and deterministic.
 */
import { graphemeCoverage, handwritingProvider, parseRuby, textGraphemes } from '../text/layout.js';
import { charClass, isCellClass } from '../text/script.js';
import { rubyNotation, textUsage } from './collections.js';
import { captureTarget } from './targets.js';
import type { HandwritingStyle } from './types.js';

export { captureTarget } from './targets.js';

/** Why a character should be captured, most important first. */
export type SuggestionReason = 'missing' | 'composed' | 'approximate' | 'few';
const RANK: Record<SuggestionReason, number> = { missing: 0, composed: 1, approximate: 2, few: 3 };

export interface CaptureSuggestion {
  grapheme: string;
  reason: SuggestionReason;
  /** Samples of this character in the style (exact or not). */
  count: number;
  target: number;
  /** Times the text uses it (0 for a collection). */
  uses: number;
}

/**
 * What to capture next for a collection or a text: characters the style cannot draw
 * at all, then those it only composes (が from か and ゛), then those with only
 * approximate samples, then those with fewer variants than their target. Characters
 * that differ only in width or typography from a captured one (Ａ / A, ’ / ') count as
 * covered. Ties go to the characters a text uses most.
 */
export function suggestCaptures(style: HandwritingStyle, source: { chars: readonly string[] } | { text: string }, limit = Infinity): CaptureSuggestion[] {
  const uses = 'text' in source ? textUsage(source.text) : new Map(source.chars.map((c) => [c, 0]));
  const provider = handwritingProvider(style);
  const counts = new Map<string, { all: number; exact: number }>();
  for (const s of style.samples) {
    const c = counts.get(s.grapheme) ?? { all: 0, exact: 0 };
    c.all++;
    if (s.source.exact) c.exact++;
    counts.set(s.grapheme, c);
  }
  const out: (CaptureSuggestion & { order: number })[] = [];
  let order = 0;
  for (const [g, n] of uses) {
    order++;
    const c = counts.get(g) ?? { all: 0, exact: 0 };
    const target = captureTarget(g, n);
    let reason: SuggestionReason | null = null;
    if (c.all === 0) {
      const cov = graphemeCoverage(provider, g);
      reason = cov === 'missing' ? 'missing' : cov === 'composed' ? 'composed' : null;
    } else if (c.exact === 0) reason = 'approximate';
    else if (c.all < target) reason = 'few';
    if (reason) out.push({ grapheme: g, reason, count: c.all, target, uses: n, order });
  }
  out.sort((a, b) => RANK[a.reason] - RANK[b.reason] || b.uses - a.uses || b.target - b.count - (a.target - a.count) || a.order - b.order);
  return out.slice(0, limit).map(({ order: _o, ...s }) => s);
}

/** Weight of a suggestion when choosing phrases. */
function need(s: CaptureSuggestion): number {
  return s.reason === 'missing' ? 3 : s.reason === 'composed' ? 2 : s.reason === 'approximate' ? 1.5 : (s.target - s.count) / s.target;
}

/**
 * Short phrases from a text that hold the most characters still to capture: Latin
 * words, and Japanese runs between punctuation of at most eight characters. Writing
 * them as a whole and splitting them afterwards gives samples in their real context.
 */
export function suggestPhrases(style: HandwritingStyle, text: string, n = 5): string[] {
  const weights = new Map(suggestCaptures(style, { text }).map((s) => [s.grapheme, need(s)]));
  if (!weights.size) return [];
  const gs = textGraphemes(text.normalize('NFC'));
  const notation = rubyNotation(gs);
  const { spans } = parseRuby(gs);
  const readingEdges = new Set(spans.flatMap((sp) => [sp.rubyStart, sp.rubyEnd + 1]));
  // Runs of one script between spaces, punctuation and furigana (written apart).
  const runs: { gs: string[]; cell: boolean }[] = [];
  let cur: { gs: string[]; cell: boolean } | null = null;
  gs.forEach((g, i) => {
    if (notation.has(i)) {
      cur = null;
      return;
    }
    const cls = charClass(g);
    const cell = isCellClass(cls);
    const word = cell ? cls === 'han' || cls === 'kana' : /^[\p{L}\p{M}\p{N}'’-]+$/u.test(g);
    if (!word || readingEdges.has(i) || (cur && cur.cell !== cell)) cur = null;
    if (!word) return;
    if (!cur) runs.push((cur = { gs: [], cell }));
    cur.gs.push(g);
  });
  // Japanese runs longer than eight characters are cut into even pieces.
  const phrases: string[] = [];
  for (const r of runs) {
    const pieces = r.cell ? Math.ceil(r.gs.length / 8) : 1;
    const size = Math.ceil(r.gs.length / pieces);
    for (let q = 0; q < r.gs.length; q += size) phrases.push(r.gs.slice(q, q + size).join(''));
  }
  // Greedy cover: each pick lowers the weight of what it already practises.
  const candidates = [...new Set(phrases)].map((p) => ({ p, gs: textGraphemes(p) }));
  const picked: string[] = [];
  while (picked.length < n) {
    let best: { p: string; gs: string[] } | null = null;
    let bestScore = 0;
    for (const c of candidates) {
      if (picked.includes(c.p)) continue;
      let score = 0;
      for (const g of new Set(c.gs)) score += weights.get(g) ?? 0;
      score /= Math.sqrt(c.gs.length);
      if (score > bestScore + 1e-9) {
        best = c;
        bestScore = score;
      }
    }
    if (!best) break;
    picked.push(best.p);
    for (const g of new Set(best.gs)) if (weights.has(g)) weights.set(g, weights.get(g)! * 0.3);
  }
  return picked;
}
