import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

// Functional aggregate includes native Chromium coverage; policy and Node fixture commands remain browserless.
const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const functional = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).scripts['test:functional'].split(/\s+/).slice(1);
const commands = [
  functional,
  ['--test', 'tests/coverage/gate.test.js', 'tests/coverage/refactor.test.js', 'tests/coverage/reporting.test.js', 'tests/coverage/aggregation.test.js', 'tests/coverage/range-correspondence.test.js', 'tests/coverage/source-identity.test.js', 'tests/coverage/runtime-union.test.js', 'tests/coverage/nonexecutable-ranges.test.js', 'tests/coverage/native-line-ranges.test.js', 'tests/coverage/native-network.test.js', 'tests/coverage/native-source-cache.test.js', 'tests/coverage/native-source-hash.test.js', 'tests/coverage/native-function-ranges.test.js'],
  ['--test', 'tests/mutation/policy.test.js', 'tests/mutation/pilot.test.js'],
  ['tests/mutation/pilot.mjs', 'test-results/mutation/report.json'],
  ['scripts/coverage/run.mjs', process.argv[2] || 'origin/main']
];
for (const args of commands) {
  const result = spawnSync(process.execPath, args, {cwd: root, stdio: 'inherit'});
  if (result.error || result.signal || result.status !== 0) {
    console.error('Functional acceptance failed:', args.join(' '), result.error?.message || result.signal || result.status);
    process.exitCode = result.status || 1;
    break;
  }
}
