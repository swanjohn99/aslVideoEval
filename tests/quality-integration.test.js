import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, writeFileSync, cpSync, symlinkSync, rmSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {parse} from 'yaml';

const root = resolve('.');
test('lint compares individual findings and refuses renames, reintroductions and failed scanners', () => {
  const dir = mkdtempSync(join(tmpdir(), 'quality-lint-'));
  const git = (...args) => execFileSync('git', args, {cwd: dir, encoding: 'utf8'});
  const commit = () => {git('add', '.'); git('-c', 'user.name=Quality Fixture', '-c', 'user.email=quality@example.invalid', 'commit', '-qm', 'fixture');};
  const lint = () => spawnSync(process.execPath, [join(root, 'scripts/quality.mjs'), '--lint', 'HEAD'], {cwd: dir, encoding: 'utf8'});
  try {
    git('init', '-q');
    mkdirSync(join(dir, 'web'));
    cpSync(join(root, 'eslint.config.js'), join(dir, 'eslint.config.js'));
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
    symlinkSync(join(root, 'node_modules'), join(dir, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
    writeFileSync(join(dir,'.gitignore'),'node_modules/\n');
    writeFileSync(join(dir, 'web/legacy.js'), 'missing();\n');
    commit();
    assert.equal(lint().status, 0, 'unchanged legacy finding passes');
    writeFileSync(join(dir, 'web/legacy.js'), 'export const clean = true;\n');
    writeFileSync(join(dir, 'web/new.js'), 'missing();\n');
    assert.equal(lint().status, 1, 'a resolved issue cannot offset a new issue');
    rmSync(join(dir, 'web/new.js'));
    assert.equal(lint().status, 0, 'removal passes');
    commit();
    writeFileSync(join(dir, 'web/legacy.js'), 'missing();\n');
    assert.equal(lint().status, 1, 'fixed issue fails when reintroduced');
    commit();
    git('mv', 'web/legacy.js', 'web/renamed.js');
    assert.equal(lint().status, 1, 'renamed files must meet current rules');
    writeFileSync(join(dir, 'eslint.config.js'), 'throw new Error("scanner unavailable");\n');
    const failure = lint();
    assert.equal(failure.status, 2);
    assert.match(failure.stderr, /scanner unavailable/);
  } finally {rmSync(dir, {recursive: true, force: true});}
});

test('CI runs scanners once, preserves independent browserless and browser coverage', () => {
  const workflow = parse(readFileSync('.github/workflows/quality.yml', 'utf8'));
  for (const event of ['pull_request', 'merge_group']) assert.equal(workflow.on[event], null);
  assert.ok(workflow.jobs.acceptance.steps.some(s => s.run === 'npm run test:baseline'));
  const commands = Object.values(workflow.jobs).flatMap(j => j.steps.map(s => s.run || '')).join('\n');
  assert.ok(!commands.includes('npm run acceptance'), 'do not run aggregated scanners a second time');
  assert.ok(!commands.includes('playwright'), 'static workflow has no browser prerequisites');
  for (const tool of ['complexity','types','duplication','dead-code','html','css','workflow','dependencies']) assert.ok(workflow.jobs.static.strategy.matrix.tool.includes(tool));
  const browser = parse(readFileSync('.github/workflows/test-classroom-lifecycle.yml', 'utf8'));
  assert.ok(browser.jobs.accessibility.steps.some(s => s.run === 'npm run test:quality:accessibility'));
});
