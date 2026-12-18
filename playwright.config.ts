// SPDX-License-Identifier: AGPL-3.0-only
// Browser tests (Playwright) against the production build: `npm run build`, then
// `npm run test:e2e`. Each run starts its own servers on new, empty data folders and fills
// them with synthetic data only (e2e/seed.setup.ts). See docs/testing.md.
import { randomBytes } from 'node:crypto';
import { defineConfig, devices } from '@playwright/test';

const PORT = 28797; // shared by the tests that run in parallel
const ISOLATED_PORT = 28798; // settings, backups and restores: one test at a time
const LOGIN_PORT = 28799; // with a password

// A throwaway password for the login tests' server, new for every run. Worker processes
// inherit it from the runner, so the config computes it only once.
process.env.INKPLOT_E2E_PASSWORD ??= randomBytes(18).toString('base64url');

const server = (port: number, env: Record<string, string> = {}) => ({
  command: 'node e2e/server.mjs',
  url: `http://127.0.0.1:${port}/api/health`,
  env: { INKPLOT_PORT: String(port), INKPLOT_LOG: 'off', INKPLOT_PASSWORD: '', ...env },
  reuseExistingServer: false,
  timeout: 30_000,
  // SIGTERM lets the server close and remove its data folder.
  gracefulShutdown: { signal: 'SIGTERM' as const, timeout: 5_000 },
});

const ci = !!process.env.CI;

export default defineConfig({
  testDir: 'e2e',
  outputDir: 'test-results',
  fullyParallel: true,
  forbidOnly: ci,
  retries: ci ? 1 : 0,
  workers: ci ? 3 : 4,
  reporter: ci ? [['list'], ['html', { open: 'never' }]] : [['list']],
  expect: { timeout: 10_000 },
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    locale: 'en-US',
    timezoneId: 'UTC',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'seed', testMatch: /seed\.setup\.ts/ },
    {
      name: 'desktop',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } },
      dependencies: ['seed'],
      testIgnore: /(isolated|login)\.spec\.ts/,
    },
    {
      name: 'tablet',
      use: { ...devices['iPad Pro 11 landscape'] },
      dependencies: ['seed'],
      testIgnore: /(isolated|login)\.spec\.ts/,
    },
    { name: 'tablet-portrait', use: { ...devices['iPad Pro 11'] }, dependencies: ['seed'], testMatch: /layout\.spec\.ts/ },
    { name: 'phone', use: { ...devices['Pixel 7'] }, dependencies: ['seed'], testMatch: /layout\.spec\.ts/ },
    {
      name: 'isolated',
      // Language, theme and restores affect every browser using this server.
      fullyParallel: false,
      workers: 1,
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 }, baseURL: `http://127.0.0.1:${ISOLATED_PORT}` },
      testMatch: /isolated\.spec\.ts/,
    },
    {
      name: 'login',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 }, baseURL: `http://127.0.0.1:${LOGIN_PORT}` },
      testMatch: /login\.spec\.ts/,
    },
  ],
  webServer: [server(PORT), server(ISOLATED_PORT), server(LOGIN_PORT, { INKPLOT_PASSWORD: process.env.INKPLOT_E2E_PASSWORD })],
});
