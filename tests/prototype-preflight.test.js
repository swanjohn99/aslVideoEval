import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {execFileSync, spawnSync} from 'node:child_process';

const git = (cwd, ...args) => execFileSync('git', args, {cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trim();
const cleanEnvironment = () => Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(GITHUB_|CI$|NODE_TEST_CONTEXT$|NODE_V8_COVERAGE$|NODE_OPTIONS$)/.test(key)));

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'prototype-preflight-'));
  t.after(() => rmSync(cwd, {recursive: true, force: true}));
  mkdirSync(join(cwd, 'scripts'));
  copyFileSync(resolve('scripts/preflight-setup.mjs'), join(cwd, 'scripts/preflight-setup.mjs'));
  try { copyFileSync(resolve('scripts/prototype-policy.mjs'), join(cwd, 'scripts/prototype-policy.mjs')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  writeFileSync(join(cwd, 'package.json'), '{"type":"module","scripts":{"preflight":"node scripts/preflight.mjs","preflight:setup":"node scripts/preflight-setup.mjs"}}');
  writeFileSync(join(cwd, 'package-lock.json'), '{}');
  writeFileSync(join(cwd, '.gitignore'), 'node_modules/\ncommands.log\n');
  writeFileSync(join(cwd, 'fake-npm.mjs'), `
    import {appendFileSync, mkdirSync, writeFileSync, existsSync} from 'node:fs';
    import {dirname} from 'node:path';
    const args = process.argv.slice(2);
    appendFileSync('commands.log', JSON.stringify(args) + '\\n');
    if (args[0] === 'ls') process.exit(existsSync('node_modules/eslint/lib/api.js') ? 0 : 1);
    if (args[0] !== 'ci' || process.env.FAIL_INSTALL === '1') process.exit(99);
    const files = ['eslint/lib/api.js','typescript/lib/typescript.js','dependency-cruiser/bin/dependency-cruise.mjs','jscpd/bin/jscpd'];
    for (const file of files) {
      mkdirSync(dirname('node_modules/'+file), {recursive:true}); writeFileSync('node_modules/'+file,'');
    }
    mkdirSync('node_modules/playwright', {recursive:true});
    writeFileSync('node_modules/playwright/package.json', '{"type":"module","exports":"./index.js"}');
    writeFileSync('node_modules/playwright/index.js', "import {appendFileSync} from 'node:fs'; const engine = {executablePath:()=>'/fake', launch:async()=>{appendFileSync('commands.log', 'BROWSER'); return {close:async()=>{}}}}; export const chromium=engine, firefox=engine, webkit=engine;");
  `);
  git(cwd, 'init', '-b', 'main');
  git(cwd, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'add', '.');
  git(cwd, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'fixture');
  git(cwd, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  git(cwd, 'switch', '-c', 'prototype');
  const run = (args = [], env = {}) => spawnSync(process.execPath, ['scripts/preflight-setup.mjs', ...args], {
    cwd, encoding: 'utf8', env: {...cleanEnvironment(), npm_execpath: join(cwd, 'fake-npm.mjs'), ...env}
  });
  return {cwd, run, log: () => readFileSync(join(cwd, 'commands.log'), 'utf8')};
}

test('prototype setup installs locked dependencies without launching or installing browsers', t => {
  const {run, log} = fixture(t);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(log(), /BROWSER|playwright|install-deps/, 'prototype must never launch or install browsers');
  assert.match(log(), /--ignore-scripts/, 'prototype npm install must disable lifecycle hooks');
});

test('prototype setup reuses valid installs, repairs partial installs and fails explicitly', t => {
  const {cwd, run, log} = fixture(t);
  assert.equal(run().status, 0);
  assert.equal(run().status, 0);
  const installs = () => log().split('\n').filter(line => line.startsWith('["ci"')).length;
  assert.equal(installs(), 1);
  rmSync(join(cwd, 'node_modules/typescript/lib/typescript.js'));
  assert.equal(run().status, 0);
  assert.equal(installs(), 2);
  writeFileSync(join(cwd, 'package-lock.json'), '{"lockfileVersion":3}');
  const failure = run([], {FAIL_INSTALL:'1'});
  assert.notEqual(failure.status, 0);
  assert.match(failure.stderr, /dependencies|npm ci/i);
  assert.equal(run().status, 0);
  assert.equal(installs(), 4);
});

test('only exact local branch or consistent Actions prototype push selects reduced mode', async () => {
  const {selectMode} = await import('../scripts/prototype-policy.mjs');
  const ref = 'refs/heads/prototype', head = 'a'.repeat(40);
  const push = {
    GITHUB_ACTIONS:'true', CI:'true', GITHUB_EVENT_NAME:'push',
    GITHUB_REF:ref, GITHUB_SHA:head,
    GITHUB_WORKFLOW_REF:'swanjohn99/aslVideoEval/.github/workflows/prototype-preflight.yml@'+ref,
    GITHUB_REPOSITORY:'swanjohn99/aslVideoEval'
  };
  const event = {ref, after:head};
  for (const [branch, env, payload, expected] of [
    ['prototype', {}, null, 'prototype'],
    ['main', {}, null, 'full'],
    ['prototype-other', {}, null, 'full'],
    ['', {}, null, 'full'],
    ['prototype', {CI:'true'}, null, 'full'],
    ['', push, event, 'prototype'],
    ['prototype', {...push,GITHUB_EVENT_NAME:'pull_request'}, event, 'full'],
    ['prototype', {...push,GITHUB_EVENT_NAME:'merge_group'}, event, 'full'],
    ['prototype', {...push,GITHUB_REF:'refs/heads/main'}, event, 'full'],
    ['prototype', push, {...event,after:'b'.repeat(40)}, 'full'],
    ['main', {PREFLIGHT_MODE:'prototype'}, null, 'full']
  ]) assert.equal(selectMode({branch,env,event:payload,head}), expected, JSON.stringify({branch,env,payload}));
});

test('trusted policy fixes browser-free argv and rejects modified control files and npm hooks', async t => {
  const {prototypeCommands, verifyControls} = await import('../scripts/prototype-policy.mjs');
  const {cwd} = fixture(t);
  const commands = prototypeCommands('abc', ['web/new.js','web/new.html','--bad.js']);
  assert.deepEqual(commands.map(item => item.name), [
    'whitespace','html','syntax-1','lint','architecture','types','duplication','units'
  ]);
  assert.ok(commands.every(item => !/playwright|coverage|mutation|acceptance|deploy|npm run/.test(item.args.join(' '))));
  assert.deepEqual(commands.find(item => item.name === 'syntax-1').args, ['--check','./web/new.js']);
  verifyControls(cwd);
  writeFileSync(join(cwd, 'scripts/unauthorized.mjs'), '/* changed checks */');
  assert.throws(() => verifyControls(cwd), /protected prototype control/i);
  rmSync(join(cwd, 'scripts/unauthorized.mjs'));
  const manifest = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8'));
  manifest.scripts.prepreflight = 'npm run test:browser';
  writeFileSync(join(cwd, 'package.json'), JSON.stringify(manifest));
  assert.throws(() => verifyControls(cwd), /lifecycle hook/i);
});

test('production gate rejects a direct prototype-to-main PR without skipping any required jobs', t => {
  const workflow = readFileSync('.github/workflows/pr-acceptance.yml', 'utf8');
  const script = workflow.match(/node --input-type=module <<'NODE'\r?\n([\s\S]+?)\r?\n {10}NODE/)?.[1]?.replace(/^ {10}/gm, '');
  assert.ok(script, 'production gate executable script');
  const cwd = mkdtempSync(join(tmpdir(), 'prototype-gate-'));
  t.after(() => rmSync(cwd,{recursive:true,force:true}));
  const path = join(cwd,'event.json');
  const required = ['acceptance','lint-architecture','static','fixtures','policies','coverage','mutation','media','offline','classroom','accessibility','tests','browser','comment-sync','build','original-tests','red-green'];
  const results = Object.fromEntries(required.map(id => [id,{result:'success'}]));
  const execute = (head, base) => {
    writeFileSync(path, JSON.stringify({pull_request:{head:{ref:head},base:{ref:base}}}));
    return spawnSync(process.execPath,['--input-type=module','-e',script],{
      env:{...cleanEnvironment(),GITHUB_EVENT_NAME:'pull_request',GITHUB_EVENT_PATH:path,PR_JOB_RESULTS:JSON.stringify(results)},encoding:'utf8'
    });
  };
  const rejected = execute('prototype','main');
  assert.equal(rejected.status,1, rejected.stdout + rejected.stderr);
  assert.match(rejected.stderr,/prototype.*main/i);
  assert.equal(execute('codex/feature','main').status,0);
});
