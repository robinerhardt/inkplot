// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { unzipSync } from 'fflate';
import { test, expect } from './fixtures.ts';
import { inspect } from './layout.ts';

test.use({ serviceWorkers: 'block' });
test('guided profile, local kit, review, refinement and recovery', async ({ page }, info) => {
  test.setTimeout(80000);
  const id = (s: string) => page.getByTestId(s);
  const next = () => id('guide-next').click();
  const name = 'Synthetic trial ' + info.project.name;
  await page.goto('/#/handwriting');
  await id('guided-profile').click();
  await next();
  await page.getByRole('dialog').getByText('日本語', { exact: true }).click();
  await next();
  await page.getByRole('dialog').getByText('Goodnotes', { exact: true }).click();
  await next();
  await next();
  await expect(id('prompt')).toHaveValue(/en, ja[\s\S]*Goodnotes/);
  await id('guide-copy').click();
  const download = page.waitForEvent('download');
  await id('guide-kit').click();
  const entries = unzipSync(readFileSync(await (await download).path()));
  expect(Object.keys(entries).sort()).toEqual(
    [
      'README.md',
      'PROFILE_GENERATION.md',
      'PROFILE_REFINEMENT.md',
      'example-kana.json',
      'example-latin.json',
      'profile.schema.json',
      'validate.mjs',
      'check.mjs',
      'request.txt',
      'worksheet.txt',
    ].sort(),
  );
  expect(new TextDecoder().decode(entries['request.txt'])).toEqual(await id('prompt').inputValue());
  await next();
  await next();
  await page.reload();
  await id('guided-profile').click();
  await id('guide-input').setInputFiles({ name: 'invalid.json', mimeType: 'application/json', buffer: Buffer.from('{"version":99}') });
  await expect(id('guide-next')).toBeDisabled();
  const file = 'ai-toolkit/example-latin.json';
  await id('guide-input').setInputFiles(file);
  await expect(id('profile-guide')).toContainText('a × 2');
  await id('profile-guide').locator('input[maxlength="300"]').fill('anna');
  await id('profile-guide').locator('summary').filter({ hasText: 'Plot simulation' }).click();
  await expect(id('profile-guide').locator('details svg path').first()).toHaveAttribute('d', /M/);
  await inspect(page, 'quality');
  await next();
  await id('guide-name').fill(name);
  const save = async () => {
    await page.getByRole('dialog').getByRole('checkbox').check();
    await id('guide-save').click();
    await expect(id('letter-body')).toBeVisible();
  };
  await save();
  const profiles = await (await page.request.get('/api/profiles')).json();
  const key = profiles.find((p: { name: string }) => p.name === name).id;
  const advance = async () =>
    (await (await page.request.get('/api/profiles/' + key)).json()).styles[0].samples.find((s: { grapheme: string }) => s.grapheme === 'a').advance;
  await page.goto('/#/handwriting/' + key);
  await id('refine-style').click();
  await page.getByLabel(/Characters or words/).fill('a');
  await expect(id('prompt')).toHaveValue(/Units: a/);
  const include = page.getByRole('dialog').getByRole('checkbox');
  await expect(include).not.toBeChecked();
  await include.check();
  const revision = page.waitForEvent('download');
  await id('guide-kit').click();
  const files = unzipSync(readFileSync(await (await revision).path()));
  const style = new TextDecoder().decode(files['selected-style.json']);
  expect(JSON.parse(style).style.samples).toHaveLength(3);
  expect(style).not.toContain(key);
  expect(style).not.toContain(name);
  await next();
  const data = JSON.parse(readFileSync(file, 'utf8'));
  data.styles[0].samples[0].advance = 3.25;
  await id('guide-input').setInputFiles({ name: 'revision.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)) });
  await next();
  await save();
  expect(await advance()).toBe(3.25);
  await page.goto('/#/handwriting/' + key);
  await id('open-history').click();
  await id('version').last().click();
  await id('restore-version').click();
  await expect.poll(advance).toBe(3);
});

test('physical pens and measured paper stay separate from the document', async ({ page }) => {
  const id = (s: string) => page.getByTestId(s);
  const path = '/api/printers/printer_e2e';
  const p = await (await page.request.get(path)).json();
  await page.route('**' + path, (r) =>
    r.fulfill({ json: { ...p, pen: { ...p.pen, offsetX: 0, offsetY: 0, zDown: 1, zUp: 3 }, paper: { ...p.paper, originX: 10, originY: 180 } } }),
  );
  await page.goto('/#/plot/doc_e2e_sample');
  await page.getByRole('combobox', { name: 'Printer', exact: true }).selectOption('printer_e2e');
  await expect(id('pen-mode')).toHaveValue('single');
  await id('pen-mode').selectOption('original');
  await id('pen-mode').selectOption('custom');
  await id('physical-red').selectOption('blue');
  await id('align').click();
  for (const x of [10, 158]) {
    await id('corner-X').fill(String(x));
    await id('corner-Y').fill('180');
    await id('corner-confirm').click();
  }
  await id('sheet-apply').click();
  await id('boundary').check();
  await expect(id('export-gcode')).toBeDisabled();
  await page.reload();
  await expect(id('pen-mode')).toHaveValue('single');
  await page.goto('/#/editor/doc_e2e_sample');
  await expect(id('canvas')).toBeVisible();
  await id('library').click();
  await expect(id('new-document')).toBeVisible();
  await page.goBack();
  await expect(id('canvas')).toBeVisible();
});

test('contact calibration requires an observed touch and respects the spring limit', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', (r) => {
    if (r.method() !== 'GET' && r.url().includes('/api/')) requests.push(r.url());
  });
  await page.goto('/#/printers/printer_e2e');
  await page.getByText('Open setup tools', { exact: true }).click();
  await page.getByTestId('height-guide').click();
  const d = page.getByRole('dialog');
  await d.getByText('Spring-loaded holder', { exact: true }).click();
  const next = d.getByRole('button', { name: 'Next', exact: true });
  await next.click();
  const fields = d.locator('input[type=number]');
  await fields.nth(0).fill('1');
  await fields.nth(1).fill('1.2');
  await expect(next).toBeDisabled();
  await fields.nth(1).fill('3');
  await fields.nth(2).fill('0.25');
  await expect(next).toBeDisabled();
  await fields.nth(2).fill('0.05');
  await next.click();
  await expect(d).toContainText('0.95 mm');
  const save = d.getByRole('button', { name: 'Save', exact: true });
  await expect(save).toBeDisabled();
  await d.getByRole('checkbox').check();
  await expect(save).toBeEnabled();
  await d.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(requests).toEqual([]);
});
