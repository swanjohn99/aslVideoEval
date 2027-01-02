// Reviewed on main. Direct argv only: never run candidate npm script chains.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync, existsSync, realpathSync, statSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {isDeepStrictEqual} from 'node:util';

const ref = 'refs/heads/prototype';
export const prototypeTools = Object.freeze([
  'eslint/lib/api.js', 'typescript/lib/typescript.js',
  'dependency-cruiser/bin/dependency-cruise.mjs', 'jscpd/bin/jscpd'
]);
const controls = ['scripts', 'config', '.github/workflows', '.npmrc', '.gitignore',
  'eslint.config.js', '.dependency-cruiser.json', 'tests/quiz-core.test.js'];
const browserEvidence = 'scripts/coverage/browser-only.json';
const git = (cwd, ...args) => execFileSync('git', args, {cwd, encoding:'utf8', stdio:['ignore','pipe','pipe']}).trim();

export function selectMode({branch, env, event, head}) {
  if (env.GITHUB_ACTIONS || env.GITHUB_EVENT_NAME || env.GITHUB_REF || env.GITHUB_EVENT_PATH || env.CI) {
    const workflow = env.GITHUB_REPOSITORY + '/.github/workflows/prototype-preflight.yml@' + ref;
    return env.GITHUB_ACTIONS === 'true' && env.GITHUB_EVENT_NAME === 'push' &&
      env.GITHUB_REF === ref && env.GITHUB_WORKFLOW_REF === workflow &&
      env.GITHUB_SHA === head && event?.ref === ref && event.after === head &&
      !event.deleted && /^[a-f0-9]{40}$/.test(head) &&
      (!branch || branch === 'prototype') ? 'prototype' : 'full';
  }
  return branch === 'prototype' ? 'prototype' : 'full';
}

export function currentMode(cwd = process.cwd(), env = process.env) {
  let branch = '', head, event;
  try { head = git(cwd, 'rev-parse', 'HEAD'); } catch { return 'full'; }
  try { branch = git(cwd, 'symbolic-ref', '--quiet', '--short', 'HEAD'); } catch { /* Detached. */ }
  try {
    if (env.GITHUB_EVENT_PATH) event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
  } catch { return 'full'; }
  return selectMode({branch,env,event,head});
}

function evidenceFile(cwd, path) {
  const absolute = resolve(cwd, path);
  if (realpathSync(absolute) !== absolute || !statSync(absolute).isFile()) {
    throw Error('Invalid browser evidence path: ' + path);
  }
  return readFileSync(absolute, 'utf8');
}

function remapBrowserLines(cwd, base, file, lines) {
  const diff = git(cwd, 'diff', '--no-ext-diff', '--no-textconv', '--no-color', '--text',
    '--diff-algorithm=myers', '--no-indent-heuristic', '--unified=0', base, '--', file);
  const hunks = [...diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+\d+(?:,(\d+))? @@/gm)];
  return lines.flatMap(line => {
    let offset = 0;
    for (const [,oldStart,oldCount='1',newCount='1'] of hunks) {
      const removed = Number(oldCount);
      const start = Number(oldStart) + (removed === 0 ? 1 : 0);
      if (line < start) break;
      if (line < start + removed) return [];
      offset += Number(newCount) - removed;
    }
    return [line + offset];
  });
}

function verifyBrowserEvidence(cwd, base) {
  const reviewed = JSON.parse(git(cwd, 'show', base + ':' + browserEvidence));
  const candidate = JSON.parse(evidenceFile(cwd, browserEvidence));
  if (!Array.isArray(candidate) || candidate.length !== reviewed.length) {
    throw Error('Prototype cannot add or remove reviewed browser evidence classifications.');
  }
  for (const [index, entry] of reviewed.entries()) {
    const source = evidenceFile(cwd, entry.file);
    const sha256 = createHash('sha256').update(source).digest('hex');
    if (candidate[index]?.sha256 !== sha256) throw Error('Stale browser evidence for ' + entry.file + '.');
    const lines = sha256 === entry.sha256 ? entry.lines : remapBrowserLines(cwd, base, entry.file, entry.lines);
    if (!lines.length || !isDeepStrictEqual(candidate[index], {...entry, sha256, lines})) {
      throw Error('Prototype browser evidence may only remap unchanged reviewed lines: ' + entry.file + '.');
    }
  }
}

export function verifyControls(cwd = process.cwd()) {
  // Fail closed if main has changed any of the control paths: merge main first.
  const base = git(cwd, 'rev-parse', '--verify', 'origin/main^{commit}');
  const changed = git(cwd, 'diff', '--name-only', base, '--', ...controls).split('\n').filter(Boolean);
  const protectedChanges = changed.filter(path => path !== browserEvidence).join('\n');
  const untracked = git(cwd, 'ls-files', '--others', '--exclude-standard', '--', ...controls);
  if (protectedChanges || untracked) throw Error('Protected prototype control changed; restore reviewed controls or merge latest main: ' + [protectedChanges,untracked].filter(Boolean).join(', '));
  if (changed.includes(browserEvidence) || existsSync(resolve(cwd, browserEvidence))) verifyBrowserEvidence(cwd, base);
  const manifest = JSON.parse(readFileSync(resolve(cwd, 'package.json'), 'utf8'));
  const reviewed = JSON.parse(git(cwd,'show',base+':package.json'));
  const start = 'prototype:start';
  if (reviewed.scripts?.[start] !== manifest.scripts?.[start] ||
      ['pre','post'].some(prefix => Object.hasOwn(manifest.scripts, prefix+start)))
    throw Error('Protected prototype startup command changed.');
  for (const [name, command] of [
    ['preflight','node scripts/preflight.mjs'],
    ['preflight:setup','node scripts/preflight-setup.mjs']
  ]) {
    if (manifest.scripts?.[name] !== command) throw Error('Protected prototype command changed: ' + name);
    for (const prefix of ['pre','post']) {
      if (Object.hasOwn(manifest.scripts, prefix+name)) throw Error('Unapproved lifecycle hook: ' + prefix+name);
    }
  }
  return base;
}

export function changedSyntaxFiles(base, cwd = process.cwd()) {
  const paths = git(cwd, 'diff', '--name-only', '--diff-filter=ACMT', '-z', base, '--') + '\0' +
    git(cwd, 'ls-files', '--others', '--exclude-standard', '-z');
  const files = [...new Set(paths.split('\0'))].filter(path => /\.[cm]?js$/.test(path) && existsSync(resolve(cwd,path))).sort();
  for (const file of files) {
    if (!/^[\w./-]+\.[cm]?js$/.test(file) || file.startsWith('-')) throw Error('Unsupported syntax check path: ' + file);
  }
  return files;
}

export function prototypeCommands(base, files) {
  const node = (name, ...args) => ({name, command:process.execPath, args});
  return [
    {name:'whitespace', command:'git', args:['diff','--check',base,'--']},
    node('html','scripts/html-partials.mjs','--check'),
    ...files.filter(path => /^[\w./-]+\.[cm]?js$/.test(path) && !path.startsWith('-') &&
      !path.startsWith('/') && !path.split('/').includes('..')).map((path,index) =>
      node('syntax-'+(index+1),'--check','./'+path)),
    node('lint','scripts/quality.mjs','--lint',base),
    node('architecture','scripts/quality/architecture.mjs',base),
    node('types','scripts/quality/types.mjs',base),
    node('duplication','scripts/quality/duplication.mjs',base),
    node('units','--test','tests/quiz-core.test.js')
  ];
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 3 || process.argv[2] !== '--verify') throw Error('Usage: prototype-policy.mjs --verify');
  if (currentMode() !== 'prototype') throw Error('Not a verified prototype push or checkout');
  const base = verifyControls();
  git(process.cwd(),'merge-base','--is-ancestor',base,'HEAD');
  if (process.env.GITHUB_ACTIONS) {
    const tip = git(process.cwd(),'rev-parse','HEAD');
    const previous = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH,'utf8')).before;
    if (!/^[a-f0-9]{40}$/.test(previous) ||
        git(process.cwd(),'rev-parse','origin/prototype') !== tip ||
        git(process.cwd(),'tag','--list','prototype-accepted/'+tip))
      throw Error('Prototype push is stale or frozen.');
    const accepted = 'prototype-accepted/' + previous;
    if (git(process.cwd(),'tag','--list',accepted) &&
        (!git(process.cwd(),'tag','--points-at',previous,'--list',accepted) ||
         !git(process.cwd(),'tag','--points-at',previous,'--list','prototype-retired/'+previous)))
      throw Error('Previous prototype tip is frozen.');
  }
}
