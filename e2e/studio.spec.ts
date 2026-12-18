// SPDX-License-Identifier: AGPL-3.0-only
import type { Locator, Page } from '@playwright/test';
import { test, expect } from './fixtures.ts';

async function stroke(page: Page, target: Locator) {
  await target.scrollIntoViewIfNeeded();
  const box = (await target.boundingBox())!;
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x - 40, y - 25);
  await page.mouse.down();
  await page.mouse.move(x + 40, y + 25, { steps: 12 });
  await page.mouse.up();
}

async function newDocument(page: Page) {
  await page.goto('/');
  await page.getByTestId('new-document').click();
  await page.getByTestId('create-document').click();
  await expect(page.getByTestId('canvas')).toBeVisible();
  return '/api/documents/' + page.url().split('/').pop();
}

test('rectangle, undo, redo, reload and restore', async ({ page }) => {
  const path = await newDocument(page);
  await page.getByRole('button', { name: 'Rectangle (R)' }).click();
  await stroke(page, page.getByTestId('canvas'));
  const undo = page.getByRole('button', { name: 'Undo', exact: true });
  await undo.click();
  await expect(undo).toBeDisabled();
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(page.getByTestId('save-state')).toHaveText('Saved');
  const objects = async () => (await (await page.request.get(path)).json()).pages[0].layers[0].objects;
  await expect.poll(objects).toMatchObject([{ type: 'rect' }]);
  await page.reload();
  await page.getByTestId('open-history').click();
  await page.getByTestId('version').last().click();
  await page.getByTestId('restore-version').click();
  await expect.poll(objects).toEqual([]);
});

test('consent and kana capture', async ({ page }) => {
  await page.goto('/#/handwriting');
  await page.getByTestId('new-profile').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill('Synthetic kana');
  await expect(page.getByTestId('create-profile')).toBeDisabled();
  await dialog.getByRole('checkbox').check();
  await page.getByTestId('create-profile').click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('main').getByLabel('Name', { exact: true })).toHaveValue('Synthetic kana');
  await page.getByPlaceholder('Character, pair or word').fill('ノ');
  await stroke(page, page.getByTestId('capture-pad').locator('canvas'));
  await page.getByTestId('save-sample').click();
  const path = '/api/profiles/' + page.url().split('/').pop();
  await expect.poll(async () => (await (await page.request.get(path)).json()).styles[0].samples)
    .toMatchObject([{ grapheme: 'ノ', strokes: [{ points: expect.any(Array) }] }]);
  await page.getByRole('button', { name: 'Samples', exact: true }).click();
  const cell = page.locator('.sample-cell');
  await cell.getByLabel('Exclude from generation').click();
  await cell.getByLabel('Include in generation').click();
  await cell.getByLabel('Delete').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await expect(cell).toHaveCount(1);
  await page.getByRole('button', { name: 'Test text' }).click();
  await page.locator('textarea').fill('ノあ鬱');
  await expect(page.locator('.issue-group.fallback')).toContainText('あ');
  await expect(page.locator('.issue-group.missing')).toContainText('鬱');
  await expect(page.locator('.issue-list')).not.toContainText('ノ');
});

test('vertical Japanese letter with ruby survives reopening', async ({ page }) => {
  await page.goto('/#/letter');
  await page.getByTestId('letter-template').selectOption('genko-vertical');
  const text = '日本《にほん》のはがき。カタカナ 12';
  await page.getByTestId('letter-body').fill(text);
  await page.getByTestId('save-letter').click();
  await expect(page).toHaveURL(/#\/letter\/.+/);
  await page.reload();
  await expect(page.getByTestId('letter-body')).toHaveValue(text);
  await expect(page.getByTestId('letter-template')).toHaveValue('genko-vertical');
});

test('SVG download with machine exports locked', async ({ page }) => {
  await page.goto('/#/plot/doc_e2e_sample');
  await page.getByRole('combobox', { name: 'Printer', exact: true }).selectOption('printer_e2e');
  await expect(page.getByText(/Calibration incomplete/).first()).toBeVisible();
  await expect(page.getByTestId('export-gcode')).toBeDisabled();
  await expect(page.getByTestId('export-dryrun')).toBeDisabled();
  const download = page.waitForEvent('download');
  await page.getByTestId('export-svg').click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/\.svg$/);
  expect(await file.failure()).toBeNull();
});

test('offline sync', async ({ page, context, browserName }) => {
  test.skip(browserName !== 'chromium', 'Network emulation in Chromium');
  const path = await newDocument(page);
  await context.setOffline(true);
  await page.getByRole('textbox', { name: 'Name', exact: true }).first().fill('Offline draft');
  await expect(page.getByTestId('save-state')).toHaveText('Saved on this device');
  await context.setOffline(false);
  await expect.poll(async () => (await (await page.request.get(path)).json()).name).toBe('Offline draft');
});

test('keyboard layer rename and dialog dismissal', async ({ page }) => {
  await newDocument(page);
  const layer = page.getByRole('button', { name: 'Layer 1', exact: true });
  await layer.press('F2');
  const input = page.getByRole('textbox', { name: 'Rename', exact: true });
  await input.fill('下書き');
  await input.press('Enter');
  await expect(page.getByRole('button', { name: '下書き', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('open-history').press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('train from a horizontal Japanese letter', async ({ page }) => {
  await page.goto('/#/letter');
  await page.getByTestId('letter-template').selectOption('genko-horizontal');
  await page.getByTestId('letter-body').fill('ぬぬ');
  await page.getByTestId('save-letter').click();
  await expect(page).toHaveURL(/#\/letter\/.+/);
  const id = page.url().split('/').pop();
  await page.goto('/#/handwriting/prof_demo_synthetic');
  await page.getByRole('combobox', { name: 'Character set', exact: true }).selectOption('doc:' + id);
  await expect(page.locator('.target-glyph')).toHaveText('ぬ');
  await expect(page.getByTestId('capture-pad')).toBeVisible();
});

test('calibration page retains its printer and respects the export lock', async ({ page }) => {
  await page.goto('/#/printers/printer_e2e');
  await page.getByTestId('calibration-page').click();
  const printer = page.getByRole('combobox', { name: 'Printer', exact: true });
  await expect(printer).toHaveValue('printer_e2e');
  await expect(page.getByText(/Calibration incomplete/).first()).toBeVisible();
  await expect(page.getByTestId('export-gcode')).toBeDisabled();
  await printer.selectOption('');
  await expect(page.getByText(/Calibration incomplete/)).toHaveCount(0);
  await expect(page.getByTestId('export-dryrun')).toBeDisabled();
});
