// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect } from './fixtures.ts';
import { inspect } from './layout.ts';

for (const [route, ready, dialogs] of [
  ['', 'new-document', ['new-document']],
  ['editor/doc_e2e_sample', 'canvas', ['open-history', 'open-insert-signature']],
  ['handwriting/prof_demo_synthetic', 'capture-pad', ['new-profile','open-history','guided-profile']],
  ['handwriting/signatures', 'new-signature', ['new-signature']],
  ['letter', 'save-letter', []],
  ['plot/doc_e2e_sample', 'export-svg', []],
  ['printers/printer_e2e', 'new-sidewinder', ['height-guide','setup-paper']],
  ['settings', 'backup-now', []],
] as const) {
  test('layout ' + (route || 'home'), async ({ page }) => {
    test.setTimeout(90000);
    await page.goto('/#/' + route);
    await expect(page.getByTestId(ready)).toBeVisible();
    if (ready === 'export-svg') await expect(page.getByTestId(ready)).toBeEnabled();
    await inspect(page, ready);
    if (ready === 'new-sidewinder') await page.getByText('Open setup tools', { exact: true }).click();
    for (const id of dialogs) {
      await page.getByTestId(id).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await inspect(page, id);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
    }
  });
}
