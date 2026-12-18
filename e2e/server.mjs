// SPDX-License-Identifier: AGPL-3.0-only
// Starts the built InkPlot server for the browser tests on a new, empty data folder, which
// is deleted again when the server stops. Port and password come from the environment
// (playwright.config.ts). Never point this at a real data folder.
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(os.tmpdir(), 'inkplot-e2e-'));
process.env.INKPLOT_DATA_DIR = dir;
delete process.env.INKPLOT_BACKUP_DIR;
delete process.env.INKPLOT_PASSWORD_FILE;
delete process.env.INKPLOT_PRINTER_HOSTS;
delete process.env.INKPLOT_WEB_DIR;
delete process.env.INKPLOT_TRUST_PROXY;
process.env.INKPLOT_HOST = '127.0.0.1';
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));

await import('../apps/server/dist/main.js');
