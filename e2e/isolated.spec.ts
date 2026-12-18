// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect } from './fixtures.ts';
import { inspect } from './layout.ts';

test('languages, dark mode and checked restore', async ({ page }) => {
  await page.goto('/#/settings');
  async function choose(name: string) {
    const saved = page.waitForResponse(r => r.url().endsWith('/api/settings') && r.request().method() === 'PUT');
    await page.getByRole('button', { name, exact: true }).click();
    expect((await saved).ok()).toBeTruthy();
  }
  await choose('Dark');
  await choose('日本語');
  await page.reload();
  await expect(page.getByRole('heading', { name: '設定', exact: true })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'ja');
  await inspect(page, 'Japanese settings');
  await choose('Deutsch');
  await expect(page.getByRole('heading', { name: 'Einstellungen', exact: true })).toBeVisible();
  await choose('English');
  await page.getByTestId('backup-now').click();
  await expect(page.getByTestId('backup-row')).toBeVisible();
  await choose('Light');
  await page.getByTestId('restore-backup').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('settings');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await dialog.getByRole('button', { name: 'Restore from backup' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});
