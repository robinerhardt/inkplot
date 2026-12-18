// SPDX-License-Identifier: AGPL-3.0-only
import { AxeBuilder } from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures.ts';

export async function inspect(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await test.info().attach(name, { body: await page.screenshot(), contentType: 'image/png' });
  const errors = await page.evaluate(() => {
    const root = document.querySelector('[role=dialog]') ?? document.body;
    const issues: string[] = [];
    if (document.documentElement.scrollWidth > innerWidth) issues.push('horizontal overflow');
    for (const el of root.querySelectorAll<HTMLElement>('button,a[href],input,select,textarea,[tabindex="0"]')) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || getComputedStyle(el).visibility === 'hidden') continue;
      const label = el.getAttribute('aria-label') || el.title || el.textContent?.trim().slice(0,40) || el.outerHTML.slice(0,60);
      let scrollX = false, scrollY = false, clipped = false;
      const x = r.x + r.width / 2, y = r.y + r.height / 2;
      for (let p = el.parentElement; p; p = p.parentElement) {
        const s = getComputedStyle(p), b = p.getBoundingClientRect();
        const outsideX = r.left < b.left - 2 || r.right > b.right + 2;
        const outsideY = r.top < b.top - 2 || r.bottom > b.bottom + 2;
        if (!scrollX && outsideX && (/hidden|clip/.test(s.overflowX) || p === root)) issues.push(label + ' clipped horizontally by ' + p.className);
        if (!scrollY && outsideY && (/hidden|clip/.test(s.overflowY) || p === root)) issues.push(label + ' clipped vertically by ' + p.className);
        if (/auto|scroll/.test(s.overflowX)) {
          scrollX = true;
          clipped ||= x < b.left || x > b.right;
        }
        if (/auto|scroll/.test(s.overflowY)) {
          scrollY = true;
          clipped ||= y < b.top || y > b.bottom;
        }
        if (p === root || s.position === 'fixed') break;
      }
      if ((!scrollX && (r.left < -2 || r.right > innerWidth + 2)) ||
          (!scrollY && (r.top < -2 || r.bottom > innerHeight + 2))) issues.push(label + ' outside viewport');
      if (clipped || el.matches(':disabled') || getComputedStyle(el).pointerEvents === 'none') continue;
      const hit = document.elementFromPoint(x,y);
      if (!el.contains(hit)) issues.push(label + ' covered by ' + hit?.outerHTML.slice(0,70));
    }
    return issues;
  });
  expect.soft(errors, name).toEqual([]);
  const audit = new AxeBuilder({ page }).withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa','best-practice']);
  if (await page.getByRole('dialog').count()) audit.include('[role=dialog]');
  const { violations } = await audit.analyze();
  expect.soft(violations.map(v => [v.id, v.nodes.slice(0,3).map(n => n.target.join() + ' ' + n.failureSummary)]), name).toEqual([]);
}
