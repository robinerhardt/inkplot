// SPDX-License-Identifier: AGPL-3.0-only
// Only run via playwright.screenshots.ts, on the same throwaway seed as the browser tests.
import { test, expect } from './fixtures.ts';

for (const theme of ['light', 'dark'] as const) {
  test('studio screenshots ' + theme, async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-07-14T12:00:00Z'));
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    async function capture(name: string) {
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await page.mouse.move(0, 0);
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      await page.screenshot({ path: 'docs/assets/' + name + '-' + theme + '.png', animations: 'disabled' });
    }

    await page.goto('/#/editor/doc_e2e_sample');
    await expect(page.getByTestId('canvas')).toBeVisible();
    await capture('editor');

    await page.goto('/#/handwriting/prof_demo_synthetic');
    await page.getByRole('button', { name: 'Test text' }).click();
    await page.locator('textarea').fill('We saw Fuji at sunrise.\nまたいっしょにこようね。');
    await page.locator('textarea').blur();
    await expect(page.locator('.preview-paper svg path').first()).toHaveAttribute('d', /M/);
    await capture('handwriting');
    await page.getByTestId('guided-profile').click();
    await page.getByTestId('guide-next').click();
    await page.getByRole('dialog').getByText('日本語',{exact:true}).click();
    await page.getByTestId('guide-next').click();
    await page.getByRole('dialog').getByText('Goodnotes',{exact:true}).click();
    await capture('guide');
    await page.keyboard.press('Escape');

    await page.goto('/#/letter');
    // The Uniform preset ignores the per-letter random seed.
    await page.getByTestId('letter-advanced').locator('summary').click();
    await page.locator('select:has(option[value="exact"])').selectOption('exact');
    await page.getByTestId('letter-advanced').locator('summary').click();
    await page.getByTestId('letter-body').fill([
      'Dear Sam,', '',
      'We took the first bus to the lake. For an hour all we could see was fog.',
      'Just as we packed up our breakfast, the clouds lifted and there was Fuji, twice. Once in the sky and once in the lake.',
      '', 'Next time, bring your sketchbook.', '', 'Mika',
    ].join('\n'));
    await page.getByTestId('letter-body').blur();
    await page.getByRole('heading', { level: 1 }).scrollIntoViewIfNeeded();
    await expect(page.locator('figure svg path').first()).toBeAttached();
    await capture('letter');

    await page.setViewportSize({ width: 1440, height: 1180 });
    await page.goto('/#/plot/doc_e2e_sample');
    await expect(page.getByTestId('export-svg')).toBeEnabled();
    await page.getByLabel('Show travel moves').uncheck();
    await page.getByTestId('pen-mode').selectOption('original');
    await capture('plot');

    await page.setViewportSize({ width: 1440, height: 490 });
    await page.goto('/#/plot/doc_e2e_compare');
    await expect(page.locator('select:has(option[value=doc_e2e_compare])')).toHaveValue('doc_e2e_compare');
    await expect(page.getByTestId('export-svg')).toBeEnabled();
    await page.getByLabel('Show travel moves').uncheck();
    await page.locator('.plot-stage').screenshot({ path: 'docs/assets/comparison-' + theme + '.png', animations: 'disabled' });
  });
}

test.describe('Japanese interface', () => {
  test.use({ locale: 'ja-JP', colorScheme: 'light' });
  test('vertical Japanese stationery', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByText('Demo Writer (synthetic)', { exact: true })).toBeVisible();
    await page.goto('/#/letter');
    await expect(page.locator('html')).toHaveAttribute('lang', 'ja');
    await page.getByTestId('letter-template').selectOption('genko-vertical');
    // The Uniform preset ignores the per-letter random seed.
    await page.getByTestId('letter-advanced').locator('summary').click();
    await page.locator('select:has(option[value="exact"])').selectOption('exact');
    await page.getByTestId('letter-advanced').locator('summary').click();
    await page.getByTestId('letter-body').fill('なつのたより\nあさのうみは、しずかです。\nかもめが、そらをとんでいます。\nまた、ここであいましょう。');
    await page.getByTestId('letter-body').blur();
    await page.getByRole('heading', { level: 1 }).scrollIntoViewIfNeeded();
    await expect(page.locator('figure svg path').first()).toBeAttached();
    await page.screenshot({ path: 'docs/assets/letter-ja.png', animations: 'disabled' });
  });
});
