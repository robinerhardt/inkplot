// SPDX-License-Identifier: AGPL-3.0-only
// Load synthetic demonstration data into a running InkPlot server (development only).
// Usage: npm run build -w @inkplot/core && node tools/demo/seed.mjs [http://127.0.0.1:8787]
import { syntheticProfile } from './synthetic-profile.mjs';

const base = (process.argv[2] ?? 'http://127.0.0.1:8787').replace(/\/$/, '');
const url = new URL(base);
if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw new Error('seed.mjs only talks to a local server');

async function put(path, body) {
  const res = await fetch(`${base}${path}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status} ${await res.text()}`);
}

const profile = syntheticProfile();
await put(`/api/profiles/${profile.id}`, profile);
console.log(`profile ${profile.id}: ${profile.styles[0].samples.length} synthetic samples`);
