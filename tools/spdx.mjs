// SPDX-License-Identifier: AGPL-3.0-only
// Checks (or with --fix, adds) SPDX license headers on source files.
// Hershey-derived font data and Unihan-derived kanji lists carry their own identifiers; see THIRD_PARTY_NOTICES.md.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const roots = ['ai-toolkit', 'packages', 'apps', 'tools', 'eslint.config.js', 'vitest.config.ts', 'e2e', 'playwright.config.ts', 'playwright.screenshots.ts'];
const skipDirs = new Set(['node_modules', 'dist', 'data', '.vite', 'coverage']);
const exts = /\.(ts|tsx|mjs|js|css)$/;
const fix = process.argv.includes('--fix');

function idFor(rel) {
  if (rel.startsWith('packages/core/src/fonts/data/')) return 'LicenseRef-Hershey-Fonts';
  if (rel.startsWith('packages/core/src/handwriting/data/')) return 'Unicode-3.0';
  return 'AGPL-3.0-only';
}

function* walk(p) {
  const s = statSync(p);
  if (s.isDirectory()) {
    for (const e of readdirSync(p)) if (!skipDirs.has(e)) yield* walk(join(p, e));
  } else if (exts.test(p)) yield p;
}

let missing = 0;
for (const r of roots) {
  for (const file of walk(join(root, r))) {
    const rel = relative(root, file);
    const id = idFor(rel);
    const text = readFileSync(file, 'utf8');
    const head = text.split('\n', 3).join('\n');
    if (head.includes(`SPDX-License-Identifier: ${id}`)) continue;
    if (head.includes('SPDX-License-Identifier:')) {
      console.error(`wrong SPDX identifier: ${rel} (expected ${id})`);
      missing++;
      continue;
    }
    if (!fix) {
      console.error(`missing SPDX header: ${rel}`);
      missing++;
      continue;
    }
    const line = file.endsWith('.css') ? `/* SPDX-License-Identifier: ${id} */` : `// SPDX-License-Identifier: ${id}`;
    writeFileSync(file, text.startsWith('#!') ? text.replace(/^(#![^\n]*\n)/, `$1${line}\n`) : `${line}\n${text}`);
    console.log(`added: ${rel}`);
  }
}
if (missing) {
  console.error(`${missing} file(s) need attention. Run: node tools/spdx.mjs --fix`);
  process.exit(1);
}
