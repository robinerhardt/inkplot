// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect } from './fixtures.ts';
import { inspect } from './layout.ts';

test('languages, dark mode and checked restore', async ({ page }) => {
  await page.goto('/');
  await page.locator('a[href="#/handwriting/guide"]').click();
  await expect(page.getByTestId('profile-guide')).toBeVisible();
  await page.keyboard.press('Escape');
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

test('embedded German PDF text is editable on a narrow screen', async ({ page }) => {
  await page.setContent('<meta charset="UTF-8"><p>Grüße aus Köln</p><p>Für dich.</p>');
  const buffer = await page.pdf({ format: 'A4' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Import file' }).click();
  await (await chooser).setFiles({ name: 'Synthetic.pdf', mimeType: 'application/pdf', buffer });
  await page.getByRole('button', { name: 'Editable text' }).click();
  await expect(page.getByTestId('pdf-text')).toHaveValue(/Grüße aus Köln\s+Für dich\./);
  await inspect(page, 'mobile PDF import');
  await page.getByTestId('pdf-letter').click();
  await expect(page.getByTestId('letter-body')).toHaveValue(/Grüße aus Köln/);
});
