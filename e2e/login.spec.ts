// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect } from './fixtures.ts';

test('wrong password, login and logout', async ({ page }) => {
  await page.goto('/#/settings');
  const password = page.getByTestId('login-password');
  await password.fill('deliberately incorrect');
  await page.getByTestId('login-submit').click();
  await expect(page.getByText('Wrong password.')).toBeVisible();
  await password.fill(process.env.INKPLOT_E2E_PASSWORD!);
  await page.getByTestId('login-submit').click();
  await page.getByTestId('logout').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Log out' }).click();
  await expect(password).toBeVisible();
  expect((await page.request.get('/api/documents')).status()).toBe(401);
});
