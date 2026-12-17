import {spawnSync} from 'node:child_process';
import {mkdirSync, writeFileSync, realpathSync, existsSync, readdirSync, readFileSync} from 'node:fs';
import {resolve, join} from 'node:path';
import {inventory} from './scope.mjs';
import {browserReport} from './browser-report.mjs';

// Native Chromium suites already enforced by the independent browser jobs.
// Keep the cross-engine scale journey in its existing job, and the remote
// Studio-tabs exception outside isolated acceptance. #431 owns launcher policy.
export function browserTests(root) {
  const files = [
    'tests/classroom-lifecycle-browser.test.js', 'tests/classroom-functional-browser.test.js',
    'tests/quality-accessibility.test.js', 'tests/studio-tab-browser.test.js',
    'tests/shared-library-browser.test.js', 'tests/teaching-library-browser.test.js',
    'tests/classes-offline-navigation-browser.test.js', 'tests/classes-editor-html-browser.test.js',
    'tests/media-fingerprint-runtime.test.js', 'tests/image-optimization-worker.test.js',
    'tests/media-functional/lifecycle-browser.test.js',
    'tests/functional-sync/browser/indexed-recovery.test.js',
    'tests/functional-sync/browser/storage-recovery.test.js', 'tests/functional-sync/browser/sessions.test.js',
  ];
  for (const scenario of ['tests/coverage/studio-lock-browser.test.js', 'tests/coverage/teacher-transport-browser.test.js', 'tests/coverage/studio-race-browser.test.js', 'tests/coverage/playback-error-browser.test.js', 'tests/coverage/studio-departure-browser.test.js']) {
    if (existsSync(resolve(root, scenario))) files.push(scenario);
  }
  const proofs = resolve(root, 'tests/red-green');
  if (existsSync(proofs)) for (const name of readdirSync(proofs)) {
    if (name.endsWith('.json') && JSON.parse(requireText(join(proofs, name))).browser === 'chromium') files.push('tests/red-green/' + name.replace(/\.json$/, '.test.js'));
  }
  return files;
}
const requireText = file => readFileSync(file, 'utf8');
export function browserSelection(base, head) {
  const baseTests = browserTests(base), headTests = browserTests(head);
  const union = [...new Set([...baseTests, ...headTests])].sort();
  const missing = union.filter(file => !existsSync(resolve(head, file)) || (baseTests.includes(file) && !existsSync(resolve(base, file))));
  if (missing.length) throw Error('Missing required native browser suites: ' + missing.join(', '));
  return {common: union.filter(file => existsSync(resolve(base, file))), supplemental: union, newFiles: union.filter(file => !existsSync(resolve(base, file)))};
}
export async function measureBrowser(root, output, tests, metadata, parseResults) {
  root = realpathSync(root);
  mkdirSync(output, {recursive: true});
  if (!tests.length) throw Error('Missing required native browser scenarios');
  const startingInventory = inventory(root);
  const raw = join(output, 'raw');
  mkdirSync(raw, {recursive: true});
  if (readdirSync(raw).length) throw Error('Native coverage output must be empty: ' + raw);
  const preload = resolve(import.meta.dirname, '../coverage-preload.mjs');
  const result = spawnSync(process.execPath, ['--import', preload, '--test', '--test-reporter=tap', '--test-concurrency=1', ...tests], {
    cwd: root, env: {...process.env, CHROMIUM_COVERAGE_DIR: raw}, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024,
  });
  writeFileSync(join(output, 'tests.log'), (result.stdout || '') + (result.stderr || ''));
  if (result.error || result.status !== 0) throw Error('Native Chromium tests/collection failed: ' + join(output, 'tests.log') + ': ' + (result.error?.message || result.status));
  const entries = inventory(root);
  if (JSON.stringify(entries) !== JSON.stringify(startingInventory)) throw Error('Source revision changed during Chromium collection');
  const report = await browserReport(root, entries, raw, {...metadata, tests, testResults: parseResults(result.stdout || ''), inventory: entries.map(entry => entry.file)});
  writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2));
  return report;
}
