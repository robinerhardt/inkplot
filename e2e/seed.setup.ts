// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect } from '@playwright/test';
import { createDocument, identityTransform, DEFAULT_FONT_ID, sidewinderX1Template, type TextObject } from '@inkplot/core';
import { syntheticProfile } from '../tools/demo/synthetic-profile.mjs';

test('seed a synthetic postcard and an uncalibrated printer', async ({ request }) => {
  const profile = syntheticProfile();
  const printer = { ...sidewinderX1Template(), id: 'printer_e2e' };
  const doc = createDocument('Postcard • Summer notes', 148, 100);
  doc.id = 'doc_e2e_sample';
  doc.pages[0]!.margins = { left: 5, right: 5, top: 5, bottom: 5 };
  doc.pens.push({ ...doc.pens[0]!, id: 'blue', name: 'Cobalt', color: '#315bcb', width: 0.6 });
  const title: TextObject = {
    type: 'text', id: 'print', transform: identityTransform(10, 25), text: 'Wish you were here!',
    font: { kind: 'single-line', fontId: DEFAULT_FONT_ID }, xHeight: 4, width: 128,
    lineHeight: 1, align: 'center', variation: { preset: 'natural', intensity: 1, seed: 42 },
  };
  doc.pages[0]!.layers[0]!.objects.push(
    { type: 'rect', id: 'frame', transform: identityTransform(8, 8), width: 132, height: 84, radius: 4, penId: 'blue' },
    { type: 'ellipse', id: 'sun', transform: identityTransform(74, 16), rx: 3, ry: 3, penId: 'blue' },
    title,
    { type: 'line', id: 'rule', transform: identityTransform(52, 48), x2: 44, y2: 0, penId: 'blue' },
    { ...title, id: 'script', transform: identityTransform(10, 58), penId: 'blue',
      font: { kind: 'handwriting', profileId: profile.id, styleId: profile.styles[0]!.id } },
  );
  for (const [collection, data] of Object.entries({ profiles: profile, printers: printer, documents: doc })) {
    await expect(await request.put('/api/' + collection + '/' + data.id, { data })).toBeOK();
  }
});
