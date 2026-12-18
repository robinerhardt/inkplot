// SPDX-License-Identifier: AGPL-3.0-only
import type { GcodeCheckIssue } from '@inkplot/core';
/** An error for the user: a code the app translates, with values for the message. */
export class LinkError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    public readonly params: Record<string, string | number> = {},
    public readonly issues?: GcodeCheckIssue[],
  ) {
    super(`${code}${Object.keys(params).length ? ` ${JSON.stringify(params)}` : ''}`);
    this.name = 'LinkError';
  }
}
