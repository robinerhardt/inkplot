// SPDX-License-Identifier: AGPL-3.0-only
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures.ts';

// Two different paper sizes, selectable text with a Unicode map, a line and a drawing-only page.
function fixturePdf() {
  const stream = (s: string) => '<< /Length ' + s.length + ' >>\nstream\n' + s + '\nendstream';
  const page = (width: number, content: number) => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} 600] /Resources << /Font << /F1 3 0 R >> >> /Contents ${content} 0 R >>`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 3 /Kids [4 0 R 6 0 R 8 0 R] >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding /ToUnicode 10 0 R >>',
    page(400, 5), stream('BT /F1 12 Tf 40 530 Td (Gruesse) Tj ET 10 10 m 90 90 l S'),
    page(500, 7), stream('BT /F1 12 Tf 40 530 Td (AB) Tj ET'),
    page(450, 9), stream('40 40 m 90 40 l S'),
    stream('/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapType 2 def 1 begincodespacerange <00> <FF> endcodespacerange 2 beginbfchar <41> <65E5> <42> <672C> endbfchar endcmap end end'),
  ];
  let pdf = '%PDF-1.6\n';
  const offsets = objects.map((obj, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${obj}\nendobj\n`;
    return String(offset).padStart(10, '0') + ' 00000 n \n';
  });
  const xref = pdf.length;
  pdf += `xref\n0 11\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size 11 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(pdf);
}

async function openFile(page: Page, name: string, mimeType: string, buffer: Buffer) {
  await page.goto('/');
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Import file' }).click();
  await (await chooser).setFiles({ name, mimeType, buffer });
}

async function openText(page: Page) {
  await openFile(page, 'Synthetic.pdf', 'application/pdf', fixturePdf());
  await page.getByRole('button', { name: 'Editable text' }).click();
  await expect(page.getByTestId('pdf-page').locator('img')).toHaveCount(3);
  await expect(page.getByTestId('pdf-text').nth(1)).toHaveValue('日本');
  await expect(page.getByText(/No readable text/)).toBeVisible();
  await page.getByTestId('pdf-page').last().click();
  await page.getByRole('dialog').locator('select').selectOption('hw:prof_demo_synthetic:style_demo_everyday');
}

test('PDF text with picture and paths keeps physical page sizes and separate editable layers', async ({ page }) => {
  await openText(page);
  await page.getByLabel('Reference picture').check();
  await page.getByLabel('Plottable lines').check();
  await page.getByTestId('pdf-new-document').click();
  await expect(page.getByTestId('canvas')).toBeVisible();
  const doc = await (await page.request.get('/api/documents/' + page.url().split('/').pop())).json();
  expect(doc.pages).toHaveLength(2);
  expect(doc.pages[0].width).toBeCloseTo(400 * 25.4 / 72, 1);
  expect(doc.pages[1].width).toBeCloseTo(500 * 25.4 / 72, 1);
  expect(doc.pages[0].layers[0]).toMatchObject({ locked: true, objects: [{ type: 'image', plot: false }, { type: 'group' }] });
  expect(doc.pages[1].layers[1]).toMatchObject({ locked: false, objects: [{ type: 'text', text: '日本', font: { kind: 'handwriting' } }] });
});

test('selected PDF text opens as an unsaved editable letter', async ({ page }) => {
  await openText(page);
  await page.getByTestId('pdf-letter').click();
  await expect(page.getByTestId('letter-body')).toHaveValue('Gruesse\n\n日本');
  await page.getByTestId('save-letter').click();
  await expect(page).toHaveURL(/#\/letter\/.+/);
  await page.reload();
  await expect(page.getByTestId('letter-body')).toHaveValue('Gruesse\n\n日本');
});
