// SPDX-License-Identifier: AGPL-3.0-only
import { createReadStream, readdirSync, readFileSync } from 'node:fs';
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

export default defineConfig({
  // Relative asset URLs so the app also works behind a reverse proxy under a sub-path.
  base: './',
  plugins: [react(), pdfjsData()],
  resolve: {
    alias: { '@inkplot/core': fileURLToPath(new URL('../../packages/core/src/index.ts', import.meta.url)) },
  },
  server: {
    port: 5173,
    proxy: { '/api': 'http://localhost:8787' },
  },
  build: { outDir: 'dist', sourcemap: true, chunkSizeWarningLimit: 1500 },
});
