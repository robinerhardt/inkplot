// SPDX-License-Identifier: AGPL-3.0-only
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app.js';
import { parseTrustProxy, readPassword } from './auth.js';
import { parsePrinterHosts } from './links.js';

const here = path.dirname(fileURLToPath(import.meta.url));

function envInt(name: string, fallback: number): number {
  const v = process.env[name];
  if (!v) return fallback;
  const n = Number.parseInt(v, 10);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${name} must be a positive integer`);
  return n;
}

const config = {
  host: process.env.INKPLOT_HOST ?? '127.0.0.1', // no login: localhost unless explicitly exposed
  port: envInt('INKPLOT_PORT', envInt('PORT', 8787)),
  dataDir: path.resolve(process.env.INKPLOT_DATA_DIR ?? path.join(process.cwd(), 'data')),
  backupDir: process.env.INKPLOT_BACKUP_DIR ? path.resolve(process.env.INKPLOT_BACKUP_DIR) : undefined,
  webDir: path.resolve(process.env.INKPLOT_WEB_DIR ?? path.join(here, '../../web/dist')),
  bodyLimit: envInt('INKPLOT_MAX_UPLOAD_MB', 64) * 1024 * 1024,
  sourceUrl: process.env.INKPLOT_SOURCE_URL || undefined,
  printerHosts: parsePrinterHosts(process.env.INKPLOT_PRINTER_HOSTS),
  password: await readPassword(process.env),
  trustProxy: parseTrustProxy(process.env.INKPLOT_TRUST_PROXY),
};

let app: Awaited<ReturnType<typeof buildApp>>;
try {
  app = await buildApp({
    dataDir: config.dataDir,
    ...(config.backupDir ? { backupDir: config.backupDir } : {}),
    webDir: config.webDir,
    bodyLimit: config.bodyLimit,
    sourceUrl: config.sourceUrl,
    printerHosts: config.printerHosts,
    password: config.password,
    trustProxy: config.trustProxy,
    logger: process.env.INKPLOT_LOG !== 'off',
  });
} catch (e) {
  const code = (e as NodeJS.ErrnoException).code;
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
    const uid = typeof process.getuid === 'function' ? process.getuid() : '?';
    const dirs = [config.dataDir, ...(config.backupDir ? [config.backupDir] : [])];
    console.error(
      `InkPlot cannot write to its data directory ${dirs.join(' or backup folder ')} (${code}).\n` +
        `The server runs as uid ${uid}. Make the directory writable for that user, e.g.\n` +
        `  sudo chown -R ${uid}:${uid} <host folder mounted at ${dirs[0]}>\n` +
        `or run the container with a matching user (docker run --user / compose "user:").`,
    );
    process.exit(1);
  }
  throw e;
}

const shutdown = async (signal: string) => {
  app.log.info(`${signal} received, shutting down`);
  await app.close();
  process.exit(0);
};
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

await app.listen({ host: config.host, port: config.port });
app.log.info(`InkPlot data directory: ${config.dataDir}`);
app.log.info(`Backup folder: ${app.backups.dir}`);
// Scheduled backups (Settings → Backups): a first look a minute after start, then every 15 minutes.
app.backups.start();
if (config.printerHosts.length) app.log.info(`Printer connections allowed to: ${config.printerHosts.join(', ')}`);
if (config.password) app.log.info('Login required (INKPLOT_PASSWORD).');
else if (!['127.0.0.1', '::1', 'localhost'].includes(config.host)) {
  app.log.warn(`No login, and listening on ${config.host}: anyone who can reach this port can use InkPlot. Set INKPLOT_PASSWORD, or put InkPlot behind a reverse proxy that asks for a login (docs/security.md).`);
}
