// SPDX-License-Identifier: AGPL-3.0-only
import { test as base, expect } from '@playwright/test';

export { expect };
export const test = base.extend({
  page: async ({ page, baseURL }, use, info) => {
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('request', r => {
      if (/^https?:/.test(r.url()) && new URL(r.url()).origin !== baseURL) errors.push(r.url());
    });
    page.on('console', m => {
      if (m.type() !== 'error') return;
      const url = m.location().url;
      if (url.endsWith('/api/kanjivg') && /404/.test(m.text())) return;
      if (info.project.name === 'login' && /401/.test(m.text()) && url.includes('/api/')) return;
      if (info.title === 'offline sync' && /ERR_INTERNET_DISCONNECTED/.test(m.text())) return;
      errors.push(url + ' ' + m.text());
    });
    await use(page);
    expect(errors).toEqual([]);
  },
});
