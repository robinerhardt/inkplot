// SPDX-License-Identifier: AGPL-3.0-only
import { MARK, SMALL_MARK, wordmarkPath, WORDMARK_STROKE } from '../brand';

export function Logo({ size = 26 }: { size?: number }) {
  // Below 40 px the travel line turns to noise: use the simplified mark, as the favicon does.
  const small = size < 40;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${MARK.size} ${MARK.size}`} aria-hidden="true">
      <rect width={MARK.size} height={MARK.size} rx={MARK.cornerRadius} fill="var(--accent)" />
      <g fill="none" stroke="var(--accent-text)" strokeLinecap="round" strokeLinejoin="round">
        <path d={MARK.stroke} strokeWidth={small ? SMALL_MARK.strokeWidth : MARK.strokeWidth} />
        {!small && <path d={MARK.travel} strokeWidth={MARK.travelWidth} strokeOpacity={MARK.travelOpacity} strokeDasharray={MARK.travelDash} />}
      </g>
      <circle cx={MARK.dot.cx} cy={MARK.dot.cy} r={small ? SMALL_MARK.dotR : MARK.dot.r} fill="var(--accent-text)" />
    </svg>
  );
}

const WORDMARK = wordmarkPath();

/** The monoline "InkPlot" wordmark in the current text colour. */
export function Wordmark({ height = 16, className }: { height?: number; className?: string }) {
  const half = WORDMARK_STROKE / 2;
  const h = WORDMARK.bottom - WORDMARK.top;
  return (
    <svg className={className} height={height} width={(height * WORDMARK.width) / h} viewBox={`${-half} ${WORDMARK.top} ${WORDMARK.width} ${h}`} role="img" aria-label="InkPlot">
      <path d={WORDMARK.d} fill="none" stroke="currentColor" strokeWidth={WORDMARK_STROKE} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
