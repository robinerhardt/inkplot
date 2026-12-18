// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync, statSync } from 'node:fs';
import { check } from './check.mjs';
import schema from './profile.schema.json' with { type: 'json' };
const file = process.argv[2];
if (!file || !statSync(file).isFile() || statSync(file).size > 8388608) throw Error('Expected one JSON file up to 8 MiB');
check(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(file))), schema);
console.log('Valid InkPlot exchange profile v1');
