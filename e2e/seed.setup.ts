// SPDX-License-Identifier: AGPL-3.0-only
import { test, expect } from '@playwright/test';
import { createDocument, identityTransform, DEFAULT_FONT_ID, sidewinderX1Template, type TextObject } from '@inkplot/core';
import { syntheticProfile } from '../tools/demo/synthetic-profile.mjs';

test('seed a synthetic postcard and an uncalibrated printer', async ({ request }) => {
  const profile = syntheticProfile();
  const printer = { ...sidewinderX1Template(), id: 'printer_e2e' };
  const doc = createDocument('Sunrise at Lake Kawaguchi', 148, 100);
  doc.id = 'doc_e2e_sample';
  doc.pages[0]!.margins = { left: 5, right: 5, top: 5, bottom: 5 };
  doc.pens.push(
    { ...doc.pens[0]!, id: 'blue', name: 'Cobalt', color: '#264fac', width: 0.55 },
    { ...doc.pens[0]!, id: 'red', name: 'Vermilion', color: '#dc5236', width: 0.55 },
  );
  const script: TextObject = {
    type: 'text', id: 'script', transform: identityTransform(10, 52), text: 'We saw Fuji at sunrise.',
    font: { kind: 'handwriting', profileId: profile.id, styleId: profile.styles[0]!.id },
    xHeight: 3.6, width: 128, lineHeight: 1, align: 'center',
    variation: { preset: 'natural', intensity: 1, seed: 42 },
  };
  // Parallel pen strokes inside a disc, leaving the foreground slope clear.
  const sun = Array.from({ length: 19 }, (_, i) => {
    const y = (i - 9) * 0.72;
    const x = Math.sqrt(7 ** 2 - y ** 2);
    return `M${101 - x} ${24 + y} H${101 + x}`;
  });
  doc.pages[0]!.layers[0]!.objects.push(
    { type: 'rect', id: 'frame', transform: identityTransform(8, 8), width: 132, height: 84, radius: 3, penId: 'blue' },
    { type: 'path', id: 'sun', name: 'Sunrise', transform: identityTransform(), penId: 'red', d: sun.join(' ') },
    {
      type: 'path', id: 'fuji', name: 'Mount Fuji', transform: identityTransform(), penId: 'blue',
      d: [
        'M22 40 C42 37 53 29 63 18 L67 18.5 L70 17.8 L76 18 C87 30 100 37 126 40',
        'M54 26.7 L61 24 L60 28 L67 22 L69 25 L72 23 L78 28 L77 24 L84 26',
        'M20 40 H128 M29 43 H55 M60 43 H86 M94 43 H118 M48 46 H71 M77 46 H96',
        'M33 23 Q36 23 37 25 Q39 22 42 22 M42 18 Q44 18 45 19.5 Q46 17.5 48 17.5',
      ].join(' '),
    },
    script,
    { ...script, id: 'kana', transform: identityTransform(10, 71), xHeight: 3, penId: 'blue', text: 'またいっしょにこようね。' },
  );
  const comparison = createDocument('One sentence, two styles', 148, 60);
  comparison.id = 'doc_e2e_compare';
  comparison.pages[0]!.margins = doc.pages[0]!.margins;
  comparison.pens = doc.pens;
  comparison.pages[0]!.layers[0]!.objects.push(
    { ...script, id: 'print', transform: identityTransform(10, 9), font: { kind: 'single-line', fontId: DEFAULT_FONT_ID } },
    { ...script, transform: identityTransform(10, 34), penId: 'blue' },
  );
  await expect(await request.put('/api/documents/' + comparison.id, { data: comparison })).toBeOK();
  for (const [collection, data] of Object.entries({ profiles: profile, printers: printer, documents: doc })) {
    await expect(await request.put('/api/' + collection + '/' + data.id, { data })).toBeOK();
  }
});
