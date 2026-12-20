// SPDX-License-Identifier: AGPL-3.0-only
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Printer } from 'lucide-react';
import { formatNumber, useLang, useT } from '../i18n';

type Axis = 'X' | 'Y' | 'Z';
interface Actions {
  enabled: (axis: Axis, amount: number) => boolean;
  move: (axis: Axis, amount: number) => void;
}

// Directions use the same front-left origin and upward positive Y as Bed.
const directions = [
  ['rear', 'Y', 1, ArrowUp],
  ['left', 'X', -1, ArrowLeft],
  ['right', 'X', 1, ArrowRight],
  ['front', 'Y', -1, ArrowDown],
] as const;

export function JogPad({ step, enabled, move }: Actions & { step: number }) {
  const t = useT();
  const lang = useLang();
  const distance = formatNumber(lang, step, 2) + ' mm';
  return <div className="jog-pad" role="group" aria-label={t('cal.planar')}>
    {directions.map(([direction, axis, sign, Icon]) => {
      const amount = sign * step;
      const label = t(`cal.${direction}`) + ' · ' + distance;
      return <button type="button" className="btn machine" key={direction} style={{ gridArea: direction }}
        aria-label={label} title={label} disabled={!enabled(axis, amount)}
        onKeyDown={e => { if (e.repeat) e.preventDefault(); }} onClick={() => move(axis, amount)}>
        <Icon size={24} aria-hidden />
      </button>;
    })}
    <span aria-hidden="true"><Printer size={16} />{distance}</span>
  </div>;
}

export function HeightButtons({ steps, enabled, move }: Actions & { steps: number[] }) {
  const t = useT();
  const lang = useLang();
  return <div className="setup-jog">
    {steps.map(amount => {
      const Icon = amount > 0 ? ArrowUp : ArrowDown;
      return <button type="button" className="btn machine" key={amount} disabled={!enabled('Z', amount)}
        onKeyDown={e => { if (e.repeat) e.preventDefault(); }} onClick={() => move('Z', amount)}>
        <Icon size={18} aria-hidden />
        <span>{t(amount > 0 ? 'cal.up' : 'cal.down')}<br />{formatNumber(lang, Math.abs(amount), 2)} mm</span>
      </button>;
    })}
  </div>;
}
