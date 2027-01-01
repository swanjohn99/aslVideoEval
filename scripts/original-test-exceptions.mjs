import {execFileSync} from 'node:child_process';
import {readFileSync, appendFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {api} from './github-api.mjs';

const marker = 'ORIGINAL-TEST-EXCEPTION ';
const shaPattern = /^[a-f0-9]{40}$/;
const testPath = /^tests\/(?:[\w.-]+\/)*[\w.-]+\.test\.(?:js|mjs|cjs)$/;
const skipMarker = /\b(?:test|it|describe|suite)\s*\.\s*(?:skip|todo|only)\b|\b(?:skip|todo|only)\s*:\s*(?!false\b)|\b(?:xit|xdescribe|xtest|fit|fdescribe)\s*\(|\.\s*(?:skip|todo|only)\s*\(|\b(?:test-name-pattern|test-skip-pattern|test-only)\b/;

function git(cwd, args) {
  return execFileSync('git', args, {cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024}).trimEnd();
}

function ownerComment(comment, ownerId) {
  return comment.user?.id === ownerId && comment.user?.type === 'User' &&
    comment.author_association === 'OWNER' && typeof comment.body === 'string' &&
    comment.body.startsWith(marker);
}

function parseApproval(body) {
  const value = JSON.parse(body.slice(marker.length));
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).sort().join(',') !== 'base,head,paths,reason' ||
      !shaPattern.test(value.head) || !shaPattern.test(value.base) ||
      !Array.isArray(value.paths) || !value.paths.length || value.paths.length > 200 ||
      value.paths.some(path => typeof path !== 'string' || !testPath.test(path) ||
        path.split('/').some(segment => segment === '.' || segment === '..')) ||
      new Set(value.paths).size !== value.paths.length ||
      typeof value.reason !== 'string' || !value.reason.trim() || value.reason.length > 2000) {
    throw Error('Invalid original-test exception; use exact head/base, modified test paths and a reason.');
  }
  return value;
}

export function selectApproval(comments, {ownerId, head, base}) {
  if (!Array.isArray(comments) || !Number.isSafeInteger(ownerId) || ownerId <= 0 ||
      !shaPattern.test(head) || !shaPattern.test(base)) throw Error('Invalid approval context');
  const matching = comments.filter(comment => ownerComment(comment, ownerId));
  if (!matching.length) return null;
  if (matching.some(comment => !Number.isSafeInteger(comment.id) || comment.id <= 0)) {
    throw Error('Invalid approval comment identifier');
  }
  const latest = matching.reduce((a, b) => a.id > b.id ? a : b);
  if (latest.body === marker + 'REVOKE') return null;
  const value = parseApproval(latest.body);
  if (value.head !== head || value.base !== base)
    throw Error('Stale ORIGINAL-TEST-EXCEPTION: expected base ' + base + ' head ' + head +
      ', received base ' + value.base + ' head ' + value.head + '. Regenerate with npm run pr:exception or REVOKE.');
  return {...value, commentId: latest.id};
}

function validatePath(repo, base, candidate, path) {
  const status = git(repo, ['--literal-pathspecs', 'diff', '--no-renames', '--name-status', base, candidate, '--', path]);
  if (status !== 'M\t' + path) throw Error('Exception requires an existing modified test file: ' + path);
  for (const revision of [base, candidate]) {
    const entry = git(repo, ['--literal-pathspecs', 'ls-tree', revision, '--', path]);
    if (!/^100644 blob [a-f0-9]{40}\t/.test(entry)) throw Error('Exception requires a regular test file: ' + path);
  }
  const patch = git(repo, ['--literal-pathspecs', 'diff', '--no-ext-diff', '--no-textconv', '--unified=0', base, candidate, '--', path]);
  if (!patch.includes('\n@@ ') || /^Binary files .* differ$/m.test(patch) ||
      patch.split('\n').some(line => line.startsWith('+') && !line.startsWith('+++ ') && skipMarker.test(line.slice(1)))) {
    throw Error('Exception cannot introduce skip/todo/only markers or replace binary tests: ' + path);
  }
}

export function draftException(repo, base, reason) {
  const head = git(repo, ['rev-parse', 'HEAD']);
  git(repo, ['merge-base', '--is-ancestor', base, head]);
  const paths = git(repo, ['diff', '--no-renames', '--diff-filter=M', '--name-only', '-z', base, head, '--', 'tests/'])
    .split('\0').filter(path => testPath.test(path)).sort();
  const draft = parseApproval(marker + JSON.stringify({base, head, paths, reason}));
  for (const path of paths) validatePath(repo, base, head, path);
  return draft;
}

export function applyApproval(repo, base, destination, approval) {
  if (!approval) return [];
  // Validate again at the boundary before making any changes.
  const value = parseApproval(marker + JSON.stringify({head: approval.head, base: approval.base,
    paths: approval.paths, reason: approval.reason}));
  const candidate = git(repo, ['rev-parse', 'HEAD']);
  if (value.base !== base || git(repo, ['rev-parse', 'HEAD^1']) !== base ||
      git(repo, ['rev-parse', 'HEAD^2']) !== value.head ||
      git(destination, ['rev-parse', 'HEAD']) !== base) {
    throw Error('Exception does not match the checked-out merge candidate and original base.');
  }
  for (const path of value.paths) validatePath(repo, base, candidate, path);
  git(destination, ['--literal-pathspecs', 'restore', '--source=' + candidate,
    '--staged', '--worktree', '--', ...value.paths]);
  return value.paths;
}

function main(base, destination) {
  if (process.env.GITHUB_EVENT_NAME !== 'pull_request') {
    console.log('No PR-scoped original-test exceptions applied to this event.');
    return;
  }
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const pr = event.pull_request;
  const repo = process.env.GITHUB_REPOSITORY;
  const ownerId = event.repository?.owner?.id;
  if (!pr || !Number.isSafeInteger(pr.number) || pr.number <= 0 || !repo ||
      pr.base?.sha !== base || pr.base?.repo?.full_name !== repo) {
    throw Error('Invalid PR exception context');
  }
  const current = api('repos/' + repo + '/pulls/' + pr.number);
  if (current.state !== 'open' || current.head.sha !== pr.head.sha || current.base.sha !== base) {
    throw Error('PR revision changed; rerun on the current candidate.');
  }
  const comments = api('repos/' + repo + '/issues/' + pr.number + '/comments?per_page=100', true);
  if (!Array.isArray(comments) || !comments.every(Array.isArray)) throw Error('Incomplete approval comments');
  const approval = selectApproval(comments.flat(), {ownerId, head: pr.head.sha, base});
  const applied = applyApproval(process.cwd(), base, resolve(destination), approval);
  const result = {head: pr.head.sha, base, approvalComment: approval?.commentId ?? null,
    reason: approval?.reason ?? null, replacedOriginalTestFiles: applied};
  console.log(JSON.stringify(result, null, 2));
  if (process.env.GITHUB_STEP_SUMMARY) {
    const escaped = JSON.stringify(result, null, 2).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, '\n## Original-test exception evidence\n<pre>' + escaped + '</pre>\n');
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [base, destination] = process.argv.slice(2);
  if (!shaPattern.test(base) || !destination) throw Error('Usage: original-test-exceptions.mjs BASE DESTINATION');
  main(base, destination);
}
