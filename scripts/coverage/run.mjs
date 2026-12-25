import {removeSnapshot} from '../remove-snapshot.mjs';
import {requireModuleCoverage} from '../quality/module-scope.mjs';
import {spawnSync, execFileSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, readFileSync, writeFileSync, readdirSync, symlinkSync} from 'node:fs';
import {resolve, join, relative, dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
import {inventory, roots, exclusions, planSelection, eligible} from './scope.mjs';
import {normalize, summary, compare, readReport} from './report.mjs';
import {readClassifications} from './browser-only.mjs';

const ownRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(import.meta.url);
function c8Binary() {
  return process.env.COVERAGE_C8_BIN || require.resolve('c8/bin/c8.js');
}
export function parseTestResults(output) {
  const counts = Object.fromEntries([...output.matchAll(/^# (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms)\s+([\d.]+)\s*$/gm)].map(match => [match[1], Number(match[2])]));
  const complete = ['tests', 'suites', 'pass', 'fail', 'cancelled', 'skipped', 'todo'].every(key => Number.isInteger(counts[key]) && counts[key] >= 0);
  if (!complete || !Number.isFinite(counts.duration_ms) || !counts.tests || counts.pass !== counts.tests || counts.fail || counts.cancelled || counts.skipped || counts.todo) throw Error('Coverage run requires a complete passing, unskipped test result: ' + JSON.stringify(counts));
  return counts;
}
export function measure(root, output, tests) {
  mkdirSync(output, {recursive: true});
  if (!tests.length) throw Error('No coverage tests selected');
  const binary = c8Binary();
  const version = JSON.parse(readFileSync(resolve(dirname(binary), '../package.json'), 'utf8')).version;
  const args = [binary, '--all', '--clean=true', '--exclude-after-remap=true', '--reporter=json', '--reporter=json-summary', '--reports-dir=' + output, '--temp-directory=' + join(output, 'raw'), '--exclude-node-modules=true'];
  for (const dir of roots) args.push('--src=' + resolve(root, dir));
  for (const ext of ['.js', '.mjs', '.cjs', '.ts', '.tsx']) args.push('--extension=' + ext);
  args.push('--exclude=**/node_modules/**');
  for (const exclusion of exclusions) args.push('--exclude=' + exclusion);
  args.push(process.execPath, '--test', '--test-reporter=tap', ...tests);
  const env = {...process.env};
  delete env.NODE_V8_COVERAGE;
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, args, {cwd: root, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024, env});
  writeFileSync(join(output, 'tests.log'), (result.stdout || '') + (result.stderr || ''));
  if (result.error || result.status !== 0) throw Error('Coverage tests failed; see ' + join(output, 'tests.log') + ': ' + (result.error?.message || result.status));
  const testResults = parseTestResults(result.stdout || '');
  const rawFiles = readdirSync(join(output, 'raw')).filter(file => /^coverage.*\.json$/.test(file));
  const modules = new Set();
  for (const file of rawFiles) {
    const raw = JSON.parse(readFileSync(join(output, 'raw', file), 'utf8'));
    if (!Array.isArray(raw.result)) throw Error('Invalid raw V8 collection');
    for (const script of raw.result) {
      if (!script.url.startsWith('file:')) continue;
      const name = relative(root, fileURLToPath(script.url)).replaceAll('\\', '/');
      if (eligible(name)) modules.add(name);
    }
  }
  if (!rawFiles.length || !modules.size) throw Error('Empty V8 collection; refusing synthetic all-zero report');
  const entries = inventory(root);
  const report = normalize(root, entries, JSON.parse(readFileSync(join(output, 'coverage-final.json'), 'utf8')), {version, tests, testResults, collection: {rawFiles: rawFiles.length, executedModules: modules.size}, inventory: entries.map(entry => entry.file)});
  writeFileSync(join(output, 'report.json'), JSON.stringify(report, null, 2));
  writeFileSync(join(output, 'summary.json'), JSON.stringify(summary(report), null, 2));
  return readReport(join(output, 'report.json'), entries.map(entry => entry.file));
}
export function run(base = 'origin/main', output = resolve(ownRoot, 'test-results/functional-coverage')) {
  output = resolve(output);
  const git = (...args) => execFileSync('git', args, {cwd: ownRoot, maxBuffer: 128 * 1024 * 1024});
  const sha = git('rev-parse', '--verify', base + '^{commit}').toString().trim();
  const tempRoot = resolve(tmpdir());
  const disposable = mkdtempSync(join(tempRoot, 'functional-coverage-base-'));
  if (dirname(disposable) !== tempRoot) throw Error('Refusing cleanup outside the disposable base directory');
  try {
    execFileSync('tar', ['-x', '-C', disposable], {input: git('-c', 'core.autocrlf=false', 'archive', sha)});
    symlinkSync(resolve(ownRoot, 'node_modules'), resolve(disposable, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
    const selected = planSelection(disposable, ownRoot);
    const tests = selected.commonTests;
    const candidates = selected.supplementalTests;
    const omitted = selected.newFiles;
    mkdirSync(output, {recursive: true});
    writeFileSync(join(output, 'comparison.json'), JSON.stringify({base: sha, candidate: git('rev-parse', 'HEAD').toString().trim(), tests, excludedNewTests: omitted, selectionChanges: selected, baseCheckout: 'disposable archive removed after measurement', tooling: 'candidate pinned c8/config on both revisions', selection: 'expanded from initial 120-test baseline: baseline plus camera-recorder/playback-manager/cached-player/teacher-feedback-timestamp; supplemental domain/authorization/sync and media lifecycle unit only', caveat: 'native browser, Worker, extension and recorder execution is unmeasured; all eligible source remains in zero-inclusive inventory'}, null, 2));
    if (selected.missingFromBase.length || selected.missingFromHead.length) throw Error('Previously selected or required test files are missing: ' + JSON.stringify({base: selected.missingFromBase, head: selected.missingFromHead}));
    const before = measure(disposable, join(output, 'base'), tests);
    const after = measure(ownRoot, join(output, 'head'), tests);
    const comparable = compare(before, after);
    writeFileSync(join(output, 'comparable-gate.json'), JSON.stringify(comparable, null, 2));
    const supplemental = omitted.length ? measure(ownRoot, join(output, 'supplemental-head'), candidates) : after;
    requireModuleCoverage(supplemental);
    const classifications = readClassifications(ownRoot);
    const result = {...compare(before, supplemental, after, classifications), classifications, evidence: omitted.length ? 'baseline versus supplemental head (new candidate tests included)' : 'identical comparative test list'};
    writeFileSync(join(output, 'gate.json'), JSON.stringify(result, null, 2));
    console.log(JSON.stringify({base: sha, output, baseSummary: summary(before), headSummary: summary(after), supplementalHeadSummary: summary(supplemental), ...result}, null, 2));
    return result.failures.length ? 1 : 0;
  } finally {
    removeSnapshot(disposable);
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { process.exitCode = run(process.argv[2], process.argv[3]); }
  catch (error) { console.error('Functional coverage failed: ' + error.message); process.exitCode = 2; }
}
