// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';
import { createReadStream, readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * pdf.js data for PDF import, served by InkPlot itself under ./pdfjs/: character maps (needed for
 * Japanese and other CJK text) and the JavaScript decoders for JPEG 2000 and JBIG2 images (scans).
 * The WebAssembly versions are left out: the CSP allows no WebAssembly.
 */
function pdfjsData(): Plugin {
  const root = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
  const decoders = ['openjpeg_nowasm_fallback.js', 'jbig2_nowasm_fallback.js', 'LICENSE_OPENJPEG', 'LICENSE_PDFJS_OPENJPEG', 'LICENSE_JBIG2', 'LICENSE_PDFJS_JBIG2'];
  const files = () =>
    new Map<string, string>([
      ...readdirSync(path.join(root, 'cmaps'))
        .filter((f) => f.endsWith('.bcmap') || f === 'LICENSE')
        .map((f): [string, string] => [`cmaps/${f}`, path.join(root, 'cmaps', f)]),
      ...decoders.map((f): [string, string] => [`wasm/${f}`, path.join(root, 'wasm', f)]),
    ]);
  return {
    name: 'inkplot-pdfjs-data',
    configureServer(server) {
      const map = files();
      server.middlewares.use('/pdfjs/', (req, res, next) => {
        const file = map.get(decodeURIComponent((req.url ?? '').split('?')[0]!.replace(/^\/+/, '')));
        if (!file) return next();
        res.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.bcmap') ? 'application/octet-stream' : 'text/plain');
        createReadStream(file).pipe(res);
      });
    },
    generateBundle() {
      for (const [name, file] of files()) this.emitFile({ type: 'asset', fileName: `pdfjs/${name}`, source: readFileSync(file) });
    },
  };
}

/**
 * The service worker (sw/service-worker.js) with the list of files that make up this build, so
 * that the installed app opens without the server. pdf.js data is left to the worker's runtime
 * cache, source maps are not cached. The version changes whenever any file does.
 */
function serviceWorker(): Plugin {
  const publicDir = fileURLToPath(new URL('./public', import.meta.url));
  const publicFiles = (dir = publicDir, prefix = ''): string[] =>
    readdirSync(dir).flatMap((f) => (statSync(path.join(dir, f)).isDirectory() ? publicFiles(path.join(dir, f), `${prefix}${f}/`) : [`${prefix}${f}`]));
  return {
    name: 'inkplot-service-worker',
    apply: 'build',
    // After Vite has added index.html to the bundle.
    enforce: 'post',
    generateBundle(_options, bundle) {
      const files = [...Object.keys(bundle), ...publicFiles()].filter((f) => !f.endsWith('.map') && !f.startsWith('pdfjs/')).sort();
      const hash = createHash('sha256');
      for (const f of files) {
        hash.update(f);
        const out = bundle[f];
        if (out?.type === 'asset') hash.update(typeof out.source === 'string' ? out.source : Buffer.from(out.source));
        else if (out?.type === 'chunk') hash.update(out.code);
        else hash.update(readFileSync(path.join(publicDir, f)));
      }
      let source = readFileSync(fileURLToPath(new URL('./sw/service-worker.js', import.meta.url)), 'utf8');
      const fill = (line: string, value: string) => {
        // Exactly one such line, or the worker would ship with a placeholder and never install.
        if (source.split(line).length !== 2) this.error(`sw/service-worker.js must contain "${line}" exactly once`);
        source = source.replace(line, () => value);
      };
      fill("const VERSION = '__INKPLOT_VERSION__';", `const VERSION = ${JSON.stringify(hash.digest('hex').slice(0, 16))};`);
      fill('const PRECACHE = __INKPLOT_PRECACHE__;', `const PRECACHE = ${JSON.stringify(files)};`);
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}

export default defineConfig({
  // Relative asset URLs so the app also works behind a reverse proxy under a sub-path.
  base: './',
  plugins: [react(), pdfjsData(), serviceWorker()],
  resolve: {
    alias: { '@inkplot/core': fileURLToPath(new URL('../../packages/core/src/index.ts', import.meta.url)) },
  },
  server: {
    port: 5173,
    proxy: { '/api': 'http://localhost:8787' },
  },
  build: { outDir: 'dist', sourcemap: true, chunkSizeWarningLimit: 1500 },
});
