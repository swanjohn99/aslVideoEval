import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

// One browserless path; native Chromium checks remain independently runnable.
const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const functional = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).scripts['test:functional'].split(/\s+/).slice(1);
const commands = [
  functional,
  ['--test', 'tests/coverage/gate.test.js'],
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
