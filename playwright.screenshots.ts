// SPDX-License-Identifier: AGPL-3.0-only
import { defineConfig } from '@playwright/test';
import base from './playwright.config.ts';

export default defineConfig({
  ...base,
  testDir: 'e2e',
  projects: [
    { name: 'seed', testMatch: /seed\.setup\.ts/ },
    { name: 'screenshots', dependencies: ['seed'], testMatch: /screenshots\.ts$/,
      use: { viewport: { width: 1440, height: 960 }, deviceScaleFactor: 1 } },
  ],
});
