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
  await page.getByText('Open setup tools', { exact: true }).click();
  await page.getByTestId('calibration-page').click();
  const printer = page.getByRole('combobox', { name: 'Printer', exact: true });
  await expect(printer).toHaveValue('printer_e2e');
  await expect(page.getByText(/Calibration incomplete/).first()).toBeVisible();
  await expect(page.getByTestId('export-gcode')).toBeDisabled();
  await printer.selectOption('');
  await expect(page.getByText(/Calibration incomplete/)).toHaveCount(0);
  await expect(page.getByTestId('export-dryrun')).toBeDisabled();
});

test('guided setup keeps the current stage after reload and leaves heights pending', async ({ page }) => {
  const profile = await (await page.request.get('/api/printers/printer_e2e')).json();
  const id = 'printer_setup_' + test.info().project.name;
  expect((await page.request.put('/api/printers/' + id, { data: { ...profile, id } })).ok()).toBe(true);
  await page.goto('/#/printers/' + id);
  const task = page.getByTestId('setup-task');
  await expect(task.getByRole('heading')).toHaveText('Home the printer without a pen');
  await page.getByTestId('setup-confirm').click();
  await expect(task.getByRole('heading')).toHaveText('Mount the pen holder');
  await page.getByTestId('setup-confirm').click();
  await expect(task.getByRole('heading')).toHaveText('Raise Z, then insert the pen');
  await page.getByTestId('setup-confirm').click();
  await expect(task.getByRole('heading')).toHaveText('Find the pen contact height');
  await expect(page.getByTestId('setup-confirm')).toBeDisabled();
  await page.reload();
  await expect(task.getByRole('heading')).toHaveText('Find the pen contact height');
  const saved = await (await page.request.get('/api/printers/' + id)).json();
  expect(saved.calibration['install-holder'].done).toBe(true);
  expect(saved.calibration['insert-pen'].done).toBe(true);
  expect(saved.calibration['pen-contact']?.done).toBeFalsy();
});

test.describe('Simulated printer', () => {
  // Route all mock responses through Playwright, including after WebKit activates the service worker.
  test.use({ serviceWorkers: 'block' });
  test('profile connection can be switched off and back on without replacing the key', async ({ page }) => {
    const id = 'printer_e2e';
    const link = { kind: 'octoprint', url: 'https://sim.invalid/', hasKey: true, disabled: false };
    await page.route('**/api/links', route => route.fulfill({ json: { enabled: true, hosts: ['sim.invalid'], links: { [id]: link } } }));
    await page.route('**/api/links/' + id, route => {
      const body = route.request().postDataJSON();
      expect(body).toEqual({ kind: link.kind, url: link.url, disabled: !link.disabled });
      link.disabled = body.disabled;
      return route.fulfill({ json: link });
    });
    await page.goto('/#/printers/' + id);
    for (const disabled of [true, false]) {
      await page.getByTestId('link-enabled').setChecked(!disabled);
      await page.getByTestId('link-save').click();
      await expect.poll(() => link.disabled).toBe(disabled);
      await page.reload();
      await expect(page.getByTestId('link-enabled')).toBeChecked({ checked: !disabled });
      if (disabled) await expect(page.getByTestId('link-test')).toBeDisabled();
      else await expect(page.getByTestId('link-test')).toBeEnabled();
      await expect(page.getByTestId('link-url')).toHaveValue(link.url);
    }
  });

  test('bed centre and drag targets only move after confirmation', async ({ page }) => {
    const id = 'printer_e2e';
    const p = await (await page.request.get('/api/printers/' + id)).json();
    const done = { done: true };
    await page.route('**/api/printers/' + id, route => route.fulfill({ json: {
      ...p, firmware: 'klipper', pen: { offsetX: 10, offsetY: -5, zUp: 3, zDown: 1 },
      calibration: { 'install-holder': done, 'insert-pen': done, 'xy-offset': done, 'pen-clearance': done },
    } }));
    await page.route('**/api/links', route => route.fulfill({ json: { enabled: true, hosts: ['sim.invalid'],
      links: { [id]: { kind: 'moonraker', url: 'https://sim.invalid/', hasKey: false } } } }));
    let position = [0,0,0];
    await page.route('**/api/links/*/live', route => route.fulfill({ json: {
      state: 'idle', cameras: [], live: { klipper: 'ready', idle: true, homed: 'xyz', position,
        min: [0,0,0], max: [300,300,100], heaters: [], canMeasure: true, canJog: false, job: 'standby' },
    } }));
    const requests: unknown[] = [];
    await page.route('**/api/links/*/motion', route => {
      requests.push(route.request().postDataJSON());
      position = [150,150,5];
      return route.fulfill({ json: { ok: true } });
    });
    await page.goto('/#/printers/' + id);
    const task = page.getByTestId('setup-task');
    const dialog = page.getByRole('dialog');
    await expect(task).toContainText('XYZ homed.');
    await task.getByTestId('setup-confirm').click();
    await task.getByText('Move to bed centre', { exact: true }).click();
    expect(requests).toEqual([]);
    await dialog.getByText('Move to bed centre', { exact: true }).click();
    await expect.poll(() => requests.length).toBe(1);
    expect(requests[0]).toMatchObject({ stage: 'center', penRemoved: true, raiseTo: 5, x: 150, y: 150 });
    await expect(task).toContainText('Head at bed centre');
    await page.getByRole('button', { name: /Position paper/ }).click();
    await expect(task.getByTestId('pen-range')).toContainText('290 × 295 mm');
    await expect(task.getByTestId('pen-area')).toHaveAttribute('x', '10');
    await expect(task.getByTestId('pen-area')).toHaveAttribute('y', '0');
    const bed = task.getByTestId('target-bed');
    await bed.scrollIntoViewIfNeeded();
    const box = (await bed.boundingBox())!;
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x - 30, y + 20);
    await page.mouse.down();
    await page.mouse.move(x, y - 25, { steps: 4 });
    await page.mouse.up();
    const go = task.getByText('Move to target', { exact: true });
    await go.click();
    await dialog.getByText('Cancel', { exact: true }).click();
    expect(requests).toHaveLength(1);
    await go.click();
    await dialog.getByText('Move to target', { exact: true }).click();
    await expect.poll(() => requests.length).toBe(2);
    const request = requests[1] as { target: number[]; x: number; y: number };
    // WebKit dispatches integer CSS pixels even for a fractional SVG centre.
    expect(Math.abs(request.target[0]! - 150)).toBeLessThanOrEqual(310 / Math.min(box.width, box.height) + 0.05);
    expect(request.target[1]).toBeGreaterThan(170);
    expect(request.x).toBeCloseTo(request.target[0]! - 10);
    expect(request.y).toBeCloseTo(request.target[1]! + 5);
    for (const [label, axis, step] of [['Back edge','Y',0.1], ['Front edge','Y',-0.1], ['Left','X',-0.1], ['Right','X',0.1]] as const) {
      const before = requests.length;
      await task.getByRole('button', {name: label + ' · 0.1 mm', exact: true}).click();
      await expect.poll(() => requests.length).toBe(before + 1);
      expect(requests.at(-1)).toMatchObject({ action: 'setup-jog', stage: 'paper', axis, step });
    }
  });

  test('mark, check nozzle, and protect unrelated Klipper jobs', async ({ page }) => {
    const id = 'printer_e2e';
    const p = await (await page.request.get('/api/printers/' + id)).json();
    const done = { done: true };
    await page.route('**/api/printers/' + id, route => route.fulfill({ json: {
      ...p, firmware: 'klipper', pen: { offsetX: null, offsetY: null, zUp: 3, zDown: 1 },
      calibration: { 'home-without-pen': done, 'install-holder': done, 'insert-pen': done, 'pen-contact': done, 'pen-clearance': done },
    } }));
    await page.route('**/api/links', route => route.fulfill({ json: { enabled: true, hosts: ['sim.invalid'],
      links: { [id]: { kind: 'moonraker', url: 'https://sim.invalid/', hasKey: false } } } }));
    let owned = false, printing = false;
    await page.route('**/api/links/*/live', route => route.fulfill({ json: {
      owned, state: printing ? 'printing' : 'idle', cameras: [], live: { klipper: 'ready', idle: !printing, homed: 'xyz',
        position: [120,100,3], min: [0,0,0], max: [300,300,100], heaters: [], canMeasure: !printing, canDip: true,
        file: printing ? 'test.gcode' : '', elapsed: 0, remaining: null, progress: 0, controls: false, baseControls: true },
    } }));
    const requests: unknown[] = [];
    await page.route('**/api/links/*/motion', route => {
      requests.push(route.request().postDataJSON());
      return route.fulfill({ json: { ok: true } });
    });
    await page.goto('/#/printers/' + id);
    const task = page.getByTestId('setup-task');
    for (const name of ['Make dot and lift', 'Lower briefly to check']) {
      const button = task.getByRole('button', { name });
      await expect(button).toHaveClass(/machine/);
      await button.click();
      await page.getByRole('dialog').getByRole('button', { name }).click();
    }
    await expect.poll(() => requests.length).toBe(2);
    expect(requests).toMatchObject([{ stage: 'dot', top: 3, bottom: 1 }, { stage: 'inspect', top: 3, bottom: 1.4 }]);
    printing = true;
    await page.goto('/#/plot/doc_e2e_sample');
    await page.getByRole('combobox', { name: 'Printer', exact: true }).selectOption(id);
    await expect(page.getByTestId('paper-type')).toContainText('80 g/m²');
    await expect(page.getByTestId('link-pause')).toBeDisabled();
    await expect(page.getByTestId('link-cancel')).toBeDisabled();
    owned = true;
    await expect(page.getByTestId('link-pause')).toBeEnabled();
    await expect(page.getByTestId('link-cancel')).toBeEnabled();
  });

  test('Klipper dashboard shows simulated limits, blocks stale controls and confirms movement', async ({ page }) => {
    const id = 'printer_e2e';
    const p = await (await page.request.get('/api/printers/' + id)).json();
    let savedOffset: { offsetX: number; offsetY: number } | undefined;
    await page.route('**/api/printers/' + id, (route) => {
      if (route.request().method() === 'PUT') {
        const profile = route.request().postDataJSON();
        savedOffset = { offsetX: profile.pen.offsetX, offsetY: profile.pen.offsetY };
        return route.fulfill({ json: profile });
      }
      return route.fulfill({ json: { ...p, firmware: 'klipper', allowHoming: false } });
    });
    await page.route('**/api/links', (route) =>
      route.fulfill({ json: { enabled: true, hosts: ['sim.invalid'], links: { [id]: { kind: 'moonraker', url: 'https://sim.invalid/', hasKey: true } } } }),
    );
    let stale = false;
    let position = [16, 12, 8];
    await page.route('**/api/links/*/live', (route) =>
      route.fulfill({
        json: {
          state: 'idle',
          identity: 'Simulated Klipper',
          owned: false,
          cameras: [],
          live: stale
            ? null
            : {
                klipper: 'ready',
                job: 'standby',
                file: '',
                progress: 0,
                position,
                min: [0, 0, 0],
                max: [250, 260, 90],
                homed: 'xyz',
                idle: true,
                heaters: [{ name: 'extruder', temperature: 22, target: 0 }],
                controls: false,
                canHome: true,
                individual: true,
                canJog: true,
                canMeasure: true,
                reason: null,
              },
        },
      }),
    );
    const requests: unknown[] = [];
    await page.route('**/api/links/*/motion', (route) => {
      requests.push(route.request().postDataJSON());
      return route.fulfill({ json: { ok: true } });
    });
    await page.goto('/#/printers/' + id);
    const dashboard = page.getByTestId('moon-dashboard');
    await expect(dashboard).toContainText('Simulated Klipper');
    await expect(dashboard).toContainText('0 … 260');
    await expect(dashboard).toContainText('Custom or missing');
    const home = page.getByTestId('calibration-home');
    const illustratedStep = page.getByTestId('setup-task');
    const animation = illustratedStep.locator('.cal-home');
    await expect(animation).toHaveCSS('animation-iteration-count', 'infinite');
    await illustratedStep.getByRole('button', { name: 'Pause animation' }).click();
    await expect(animation).toHaveCSS('animation-play-state', 'paused');
    await illustratedStep.getByRole('button', { name: 'Resume animation' }).click();
    await expect(animation).toHaveCSS('animation-play-state', 'running');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(animation).toHaveCSS('animation-name', 'none');
    await expect(illustratedStep.getByRole('button', { name: 'Pause animation' })).toHaveCount(0);
    expect(requests).toEqual([]);
    await home.click();
    expect(requests).toEqual([]);
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
    expect(requests).toEqual([]);
    await home.click();
    await page.getByRole('dialog').getByRole('button', { name: 'Home XYZ', exact: true }).click();
    await expect.poll(() => requests.length).toBe(1);
    expect(requests[0]).toMatchObject({ action: 'home', axis: 'XYZ', holderRemoved: true });
    stale = true;
    await expect(dashboard).toHaveCount(0);
    await expect(home).toBeDisabled();
    await expect(page.getByTestId('printer-link').getByText(/No live data/)).toBeVisible();
    stale = false;
    await page.getByRole('button', { name: /Position paper/ }).click();
    await page.getByRole('button', { name: 'Record pen position' }).click();
    position = [25, 10, 8];
    await expect(dashboard).toContainText('X 25.00 mm');
    await expect(illustratedStep).toContainText('X 9 mm, Y -2 mm');
    await page.getByRole('button', { name: 'Record nozzle position' }).click();
    await expect.poll(() => savedOffset).toEqual({ offsetX: 9, offsetY: -2 });
    expect(requests).toHaveLength(1);
  });
});
