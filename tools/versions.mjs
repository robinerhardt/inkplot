// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const { version } = JSON.parse(read('package.json'));
assert.match(version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
const lock = JSON.parse(read('package-lock.json'));
assert.equal(lock.version, version);
for (const dir of ['', 'apps/server', 'apps/web', 'packages/core']) {
  const pkg = JSON.parse(read(dir ? dir + '/package.json' : 'package.json'));
  assert.equal(pkg.version, version, dir);
  assert.equal(lock.packages[dir].version, version, dir);
  if (dir.startsWith('apps/')) {
    assert.equal(pkg.dependencies['@inkplot/core'], version);
    assert.equal(lock.packages[dir].dependencies['@inkplot/core'], version);
  }
}
assert.ok(read('CHANGELOG.md').split('\n').includes('## ' + version + ' (unreleased)'), 'Missing development changelog entry');
