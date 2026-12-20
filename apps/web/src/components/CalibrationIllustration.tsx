// SPDX-License-Identifier: AGPL-3.0-only
import { useState, useSyncExternalStore } from 'react';
import type { CalibrationStepId } from '@inkplot/core';
import { useT } from '../i18n';

const topView = new Set<CalibrationStepId>(['xy-offset', 'paper-origin', 'plot-area', 'test-lines', 'test-squares', 'test-handwriting']);

const reducedMotionQuery = '(prefers-reduced-motion: reduce)';
const prefersReducedMotion = () => window.matchMedia(reducedMotionQuery).matches;
function subscribeToMotionPreference(update: () => void) {
  const preference = window.matchMedia(reducedMotionQuery);
  preference.addEventListener('change', update);
  return () => preference.removeEventListener('change', update);
}

export function CalibrationIllustration({ step }: { step: CalibrationStepId }) {
  const t = useT();
  const [paused, setPaused] = useState(false);
  const reduceMotion = useSyncExternalStore(subscribeToMotionPreference, prefersReducedMotion, () => true);
  const className = 'cal-illustration cal-illustration-prominent';
  const illustration = (
      <svg viewBox="0 0 300 145" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
        {topView.has(step) ? (
          <>
            <rect x="37" y="12" width="226" height="120" rx="8" className="cal-frame" />
            <rect x="62" y="24" width="176" height="96" rx="2" className="cal-sheet" />
            <rect x="75" y="36" width="150" height="72" strokeDasharray="4 4" opacity=".45" />
            {step === 'xy-offset' && <>
              <circle cx="105" cy="72" r="3" className="cal-dot" />
              <path d="M108 72h49m-6-5 6 5-6 5" />
              <circle cx="105" cy="72" r="8" className="cal-dot cal-offset" />
            </>}
            {step === 'paper-origin' && <>
              <path d="M63 43V25h18" strokeWidth="4" />
              <circle cx="63" cy="25" r="6" className="cal-dot cal-corner" />
            </>}
            {step === 'plot-area' && <path d="M75 36H225V108H75Z" pathLength="1" className="cal-trace" />}
            {step === 'test-lines' && <path d="M89 46h122m-122 14h122m-122 15h33v26H89Zm62 23q18-20 19-25t-8 17t22-5t17-5t6 12" pathLength="1" className="cal-trace" />}
            {step === 'test-squares' && <path d="M101 42h60v60h-60Z" pathLength="1" className="cal-trace" />}
            {step === 'test-handwriting' && <path d="M87 85q18-20 21-38q-8-7-13 30t26 1q-3 15 7 11t17-20q-12-5-14 8t26-2q3-13-5-7t-1 18t34-13" pathLength="1" className="cal-trace" />}
          </>
        ) : (
          <>
            <path d="M46 118V28l14-10h194v98l-14 10H46" className="cal-sheet" opacity=".45" />
            <path d="M46 126V29H240V126M46 51h194" className="cal-frame" strokeWidth="6" />
            <path d="M46 29l14-11h194l-14 11M240 126l14-10V18" opacity=".55" />
            <path d="M61 117l14-11h177l-14 11" className="cal-sheet" />
            <path d="M61 117h178v12H61Z" className="cal-frame" />
            {(step === 'pen-contact' || step === 'pen-clearance') && <path d="M89 116h119" strokeWidth="3" />}
            <g className={step === 'home-without-pen' ? 'cal-home' : step === 'pen-contact' ? 'cal-contact' : step === 'pen-clearance' ? 'cal-lift' : undefined}>
              <path d="M130 42l8-6h36l-7 6v26h-37Z" className="cal-sheet" />
              <rect x="130" y="42" width="37" height="26" rx="4" className="cal-frame" />
              <path d="M137 49h17m-17 5h17m-17 5h17" opacity=".5" />
              <path d="M145 67h12l-6 9Z" />
              {step !== 'home-without-pen' && <g className={step === 'install-holder' ? 'cal-mount' : undefined}>
                <path d="M169 57h22v18h-22" className="cal-sheet" />
                {step !== 'install-holder' && <path className={step === 'insert-pen' ? 'cal-insert' : undefined}
                  d="M178 50h6v49l-3 6-3-6Z" fill="var(--accent)" />}
              </g>}
            </g>
          </>
        )}
      </svg>
  );
  if (reduceMotion) return <div className={className}>{illustration}</div>;
  const label = t(paused ? 'cal.resumeAnimation' : 'cal.pauseAnimation');
  return (
    <button type="button" className={className} data-paused={paused} aria-label={label} title={label} onClick={() => setPaused(!paused)}>
      {illustration}
    </button>
  );
}
