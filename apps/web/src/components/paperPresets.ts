// SPDX-License-Identifier: AGPL-3.0-only
import type { PaperType } from '@inkplot/core';
import type { TFunc } from '../i18n';

export function paperPresets(t: TFunc): PaperType[] {
  return [
    { id: 'preset-office', name: t('cal.office'), thickness: 0.1 },
    { id: 'preset-heavy', name: t('cal.heavy'), thickness: 0.15 },
    { id: 'preset-card', name: t('cal.card'), thickness: 0.35 },
  ];
}
