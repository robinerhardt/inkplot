// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest';
import { SAFETY_MESSAGES, safetyIssue } from '@inkplot/core';
import { makeT, type MessageKey } from './i18n';
import { calibrationTodo, gcodeFindingName, safetyMessage } from './messages';

describe('translated core messages', () => {
  it('has a translation for every safety message', () => {
    const t = makeT('en');
    for (const key of Object.keys(SAFETY_MESSAGES)) expect(t(`safety.${key}` as MessageKey), key).not.toBe(`safety.${key}`);
  });

  it('shows safety issues in Japanese with local names and numbers', () => {
    const t = makeT('ja');
    const heating = safetyIssue('error', 'gcode-danger', 'gcode-danger', { block: 'start', line: 1, finding: 'heating', text: 'M104 S200' });
    expect(safetyMessage(t, 'ja', heating)).toBe('「開始」のGコード 1行目: 加熱（M104 S200）');
    const z = safetyIssue('error', 'z-range', 'z-range.down', { z: 0.1, min: 0.5, max: 50 });
    expect(safetyMessage(t, 'ja', z)).toBe('ペンを下ろしたZ（0.1）が許容範囲 0.5〜50 の外にあります');
    expect(safetyMessage(makeT('de'), 'de', z)).toBe('Z für den abgesenkten Stift (0,1) liegt außerhalb des erlaubten Bereichs 0,5–50');
  });

  it('names missing calibration steps', () => {
    const t = makeT('ja');
    const issue = safetyIssue('error', 'calibration-incomplete', 'calibration-incomplete', { missing: 'pen-contact, paper.origin' }, { missing: { steps: ['pen-contact'], values: ['paper.origin'] } });
    expect(safetyMessage(t, 'ja', issue)).toBe('キャリブレーションが完了していません: ペンが紙に触れる高さを探す · 用紙の原点を決める');
    expect(calibrationTodo({ missingSteps: [], missingValues: ['pen.zDown', 'pen.zUp'] }, makeT('en'))).toEqual(['Find the pen contact height', 'Set the pen-up height']);
  });

  it('falls back to English for unknown messages and findings', () => {
    const t = makeT('ja');
    expect(gcodeFindingName(t, 'something-new')).toBe('something-new');
    const issue = { ...safetyIssue('warning', 'empty', 'empty'), key: 'not-yet-translated' as 'empty', message: 'Plain English' };
    expect(safetyMessage(t, 'ja', issue)).toBe('Plain English');
  });

  it('uses the singular when one motion command is found', () => {
    const issue = safetyIssue('warning', 'gcode-warning', 'gcode-motion', { block: 'penChange', n: 1 });
    expect(safetyMessage(makeT('en'), 'en', issue)).toBe('Pen change G-code contains a motion command; it is not bounds-checked');
    expect(safetyMessage(makeT('ja'), 'ja', issue)).toBe('「ペン交換」のGコードに移動コマンドが1個あります。範囲のチェックは行われません');
  });
});
