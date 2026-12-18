// SPDX-License-Identifier: AGPL-3.0-only
import type { DefaultNames, GcodeCheckIssue, GcodeFindingCode, SafetyIssue } from '@inkplot/core';
import { formatNumber, type Lang, type MessageKey, type TFunc } from './i18n';

/** Human-readable labels for what calibration still needs: steps plus missing values, without duplicates. */
export function calibrationTodo(status: { missingSteps: readonly string[]; missingValues: readonly string[] }, t: TFunc): string[] {
  const valueStep: Record<string, string> = { 'pen.offset': 'xy-offset', 'pen.zDown': 'pen-contact', 'pen.zUp': 'pen-clearance', 'paper.origin': 'paper-origin' };
  const steps = new Set(status.missingSteps);
  for (const v of status.missingValues) steps.add(valueStep[v] ?? v);
  return [...steps].map((s) => translated(t, `cal.${s}`, s));
}

/** Names for the layers and pens the core creates, in the interface language (they are stored in documents). */
export function defaultNamesFor(t: TFunc): DefaultNames {
  return {
    layer: t('editor.layerName', { n: 1 }),
    pen: t('names.pen'),
    colourPen: (color) => t('names.colourPen', { color }),
    handwritingLayer: t('names.handwriting'),
    shapesLayer: t('names.shapes'),
  };
}

/** The name of a G-code finding such as "heating", in the interface language. */
export function gcodeFindingName(t: TFunc, code: GcodeFindingCode | string): string {
  return translated(t, `gcode.finding.${code}`, code);
}

const BLOCKS: Record<string, MessageKey> = { start: 'printers.start', end: 'printers.end', penChange: 'printers.penChange', sheetChange: 'printers.sheetChange' };
/** Counts and line numbers stay plain integers; measurements use the language's decimal separator. */
const PLAIN = new Set(['n', 'line']);

/** A safety issue from the core checks, in the interface language. */
export function safetyMessage(t: TFunc, lang: Lang, issue: SafetyIssue): string {
  const vars: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(issue.params ?? {})) vars[k] = typeof v === 'number' && !PLAIN.has(k) ? formatNumber(lang, v, 2) : v;
  if (typeof issue.params?.block === 'string' && BLOCKS[issue.params.block]) vars.block = t(BLOCKS[issue.params.block]!);
  if (typeof issue.params?.finding === 'string') vars.finding = gcodeFindingName(t, issue.params.finding);
  if (issue.missing) vars.missing = calibrationTodo({ missingSteps: issue.missing.steps, missingValues: issue.missing.values }, t).join(' · ');
  // A message this version of the interface does not know stays in English rather than showing its key.
  return translated(t, `safety.${issue.key}`, issue.message, vars);
}

/** Why the server refused to send a G-code file to a printer, in the interface language. */
export function gcodeCheckMessage(t: TFunc, issue: GcodeCheckIssue): string {
  const detail = issue.code === 'dangerous' && issue.detail ? gcodeFindingName(t, issue.detail) : (issue.detail ?? '');
  const text = translated(t, `link.issue.${issue.code}`, issue.code, { detail });
  return issue.line ? t('link.issueLine', { line: issue.line, text }) : text;
}

function translated(t: TFunc, key: string, fallback: string, vars?: Record<string, string | number>): string {
  const text = t(key as MessageKey, vars);
  return text === key ? fallback : text;
}
