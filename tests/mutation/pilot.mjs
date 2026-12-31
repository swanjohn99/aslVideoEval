import {cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {parse} from 'yaml';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

export const mutants = [
  {id: 'membership-inverted', file: 'shared/classes-data/model.js', from: '!membership ||', to: 'membership ||'},
  {id: 'eligibility-disabled', file: 'shared/classes-data/model.js', from: '!eligible ||', to: 'false ||'},
  {id: 'publication-disabled', file: 'shared/classes-data/model.js', from: '!isPublished(course, unit, item) ||', to: 'false ||'},
  {id: 'start-exclusive', file: 'shared/classes-data/model.js', from: 'now >= start', to: 'now > start'},
  {id: 'deadline-inclusive', file: 'shared/classes-data/model.js', from: 'now < cutoff', to: 'now <= cutoff'},
  {id: 'retained-work-protection-disabled', file: 'web/classes-data/assignment-splits.js', from: 'if(!retained){', to: 'if(true){'},
  {id: 'protected-change-disabled', file: 'shared/classes-data/protected-instructions.js', from: 'return canonicalJson(ordered(collect(before))) !== canonicalJson(ordered(collect(after)));', to: 'return false;'}
];

export function coveredAt(directory, sourcePath, offset) {
  const target = pathToFileURL(sourcePath).href;
  const counts = [];
  for (const name of readdirSync(directory).filter(name => name.endsWith('.json'))) {
    const report = JSON.parse(readFileSync(join(directory, name), 'utf8'));
    for (const source of report.result || []) {
      if (source.url !== target) continue;
      const ranges = source.functions.flatMap(fn => fn.ranges).filter(range => range.startOffset <= offset && offset < range.endOffset);
      ranges.sort((a, b) => (a.endOffset - a.startOffset) - (b.endOffset - b.startOffset));
      if (ranges.length) counts.push(ranges[0].count);
    }
  }
  return counts.some(count => count > 0);
}

function assertionFailure(output) {
  const blocks = [...output.matchAll(/^ {2}---\r?\n([\s\S]*?)^ {2}\.\.\.(?:\r?\n|$)/gm)];
  return blocks.some(([, text]) => {
    const failure = parse(text);
    return failure?.code === 'ERR_ASSERTION' && failure.name === 'AssertionError' && failure.failureType === 'testCodeFailure';
  });
}

function execute(root, testFile, coverage, timeout) {
  const env = {...process.env, NODE_V8_COVERAGE: coverage};
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ['--test-reporter=tap', testFile], {
    cwd: root, encoding: 'utf8', env, timeout, maxBuffer: 8 * 1024 * 1024
  });
  const output = (result.stdout || '') + (result.stderr || '');
  const tests = Number(output.match(/^# tests (\d+)$/m)?.[1] || 0);
  const skipped = Number(output.match(/^# skipped (\d+)$/m)?.[1] || 0);
  const todo = Number(output.match(/^# todo (\d+)$/m)?.[1] || 0);
  const cancelled = Number(output.match(/^# cancelled (\d+)$/m)?.[1] || 0);
  return {status: result.status, signal: result.signal, timedOut: result.error?.code === 'ETIMEDOUT', error: result.error?.message,
    tests, skipped, todo, cancelled, assertion: assertionFailure(output),
    diagnostics: output.split('\n').filter(line => /not ok|ERR_ASSERTION|error:|expected:|actual:/.test(line))};
}

export function runPilot({root = process.cwd(), catalog = mutants, testFile = 'tests/mutation/policy.test.js', timeout = 30000} = {}) {
  if (!Array.isArray(catalog) || !catalog.length) throw Error('Mutation catalog must contain at least one required mutant');
  root = resolve(root);
  const temporary = mkdtempSync(join(tmpdir(), 'policy-mutation-'));
  const started = Date.now();
  const report = {tool: 'critical-policy-source-mutation', version: 1, node: process.version,
    scope: 'explicit critical policy pilot; no broad operator or whole-application mutation score',
    counts: {killed: 0, surviving: 0, uncovered: 0, equivalent: 0, timed_out: 0, error: 0}, mutants: []};
  try {
    writeFileSync(join(temporary, 'package.json'), '{"type":"module"}\n');
    for (const directory of ['shared', 'web']) {
      if (existsSync(join(root, directory))) cpSync(join(root, directory), join(temporary, directory), {recursive: true});
    }
    mkdirSync(dirname(join(temporary, testFile)), {recursive: true});
    cpSync(join(root, testFile), join(temporary, testFile));
    const baselineCoverage = join(temporary, 'baseline-coverage');
    mkdirSync(baselineCoverage);
    report.baseline = execute(temporary, testFile, baselineCoverage, timeout);
    if (report.baseline.status !== 0 || report.baseline.tests === 0 || report.baseline.skipped || report.baseline.todo || report.baseline.cancelled) {
      throw Error('Mutation baseline must execute passing tests with no skips or todos: ' + JSON.stringify(report.baseline));
    }
    for (const mutant of catalog) {
      const file = join(temporary, mutant.file);
      const source = readFileSync(file, 'utf8');
      const offset = source.indexOf(mutant.from);
      if (offset < 0 || source.indexOf(mutant.from, offset + 1) >= 0) throw Error('Mutation must match exactly one source site: ' + mutant.id);
      const covered = coveredAt(baselineCoverage, file, offset);
      const coverage = join(temporary, 'mutant-coverage');
      mkdirSync(coverage, {recursive: true});
      let result;
      try {
        writeFileSync(file, source.slice(0, offset) + mutant.to + source.slice(offset + mutant.from.length));
        result = execute(temporary, testFile, coverage, timeout);
      } finally {writeFileSync(file, source);}
      let outcome;
      if (result.timedOut) outcome = 'timed_out';
      else if (result.error || result.signal || ![0, 1].includes(result.status) || !result.tests || result.skipped || result.todo || result.cancelled || (result.status !== 0 && !result.assertion)) outcome = 'error';
      else if (!covered) outcome = 'uncovered';
      else outcome = result.status === 0 ? 'surviving' : 'killed';
      report.counts[outcome]++;
      report.mutants.push({...mutant, covered, outcome, result});
    }
    report.durationMs = Date.now() - started;
    report.passed = Object.entries(report.counts).every(([outcome, count]) => outcome === 'killed' || outcome === 'equivalent' || count === 0);
    return report;
  } finally {rmSync(temporary, {recursive: true, force: true});}
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const report = runPilot();
    const output = resolve(process.argv[2] || 'test-results/mutation-pilot.json');
    mkdirSync(dirname(output), {recursive: true});
    writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify({...report, output}, null, 2));
    process.exitCode = report.passed ? 0 : 1;
  } catch (error) {console.error('Mutation pilot failed:', error.message); process.exitCode = 2;}
}
