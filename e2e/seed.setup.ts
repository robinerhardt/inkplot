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
    type: 'text', id: 'print', transform: identityTransform(10, 39), text: 'Wish you were here!',
    font: { kind: 'single-line', fontId: DEFAULT_FONT_ID }, xHeight: 4, width: 128,
    lineHeight: 1, align: 'center', variation: { preset: 'natural', intensity: 1, seed: 42 },
  };
  doc.pages[0]!.layers[0]!.objects.push(
    { type: 'rect', id: 'frame', transform: identityTransform(8, 8), width: 132, height: 84, radius: 4, penId: 'blue' },
    { type: 'ellipse', id: 'sun', transform: identityTransform(82, 15), rx: 3, ry: 3, penId: 'blue' },
    {
      type: 'path', id: 'shore', name: 'Mountain lake', transform: identityTransform(), penId: 'blue',
      d: [
        'M27 30 H121 M31 30 L44 24 L49 26 L64 14 L83 30 M44 30 L49 26',
        'M56 20.4 L61 20 L63 22 L66 19 L72 20.74 M76 24 L79 22 L85 26 L96 20 L116 30',
        'M81 28 L85 26 M92 22.2 L96 24 L100 22 M38 33 H56 M61 33 H80 M88 33 H110',
        'M50 36 H68 M74 36 H98 M99 15 Q101 15 102 17 Q103 15 105 15 M107 18 Q109 18 110 20 Q111 18 113 18',
      ].join(' '),
    },
    title,
    { type: 'line', id: 'rule', transform: identityTransform(58, 57), x2: 32, y2: 0, penId: 'blue' },
    { ...title, id: 'script', transform: identityTransform(10, 64), penId: 'blue',
      font: { kind: 'handwriting', profileId: profile.id, styleId: profile.styles[0]!.id } },
  );
  for (const [collection, data] of Object.entries({ profiles: profile, printers: printer, documents: doc })) {
    await expect(await request.put('/api/' + collection + '/' + data.id, { data })).toBeOK();
  }
});
