import {execFileSync} from 'node:child_process';
import {appendFileSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {api} from './github-api.mjs';
import {collectIntegrityRun, escapeHtml, renderIntegrityEvidence} from './test-integrity-report.mjs';

const TEST_FILE = /(?:^|\/)[^/]+\.(?:test|spec)\.(?:[cm]?[jt]s|[jt]sx)$/;
const TEST_SUPPORT = /^(?:tests\/|slide-recorder\/(?:e2e\/|src\/test\/))/;
const PROTECTED_PATH = /^(?:tests\/|\.github\/|\.codex\/|\.cursor\/|scripts\/|config\/|docs\/|AGENTS\.md$|\.gitignore$)/;
const CONTROL_FILE = /(?:^|\/)(?:package(?:-lock)?\.json|npm-shrinkwrap\.json|\.npmrc|(?:eslint|playwright|vitest|vite|jest|stylelint|knip|tsconfig|actionlint)(?:[.-][^/]*)?|\.eslintrc[^/]*|\.dependency-cruiser[^/]*|\.jscpd[^/]*|\.stylelintrc[^/]*|\.htmlvalidate[^/]*|\.nycrc[^/]*|AGENTS\.md)$/;
const ASSERTION = /\b(?:assert(?:\.[\w]+)?|expect)\s*\(/;
const TEST_DECLARATION = /\b(?:test|it|describe)\s*\(/;
const TEST_MODIFIER = /\b(?:test|it|describe|suite)\s*\.\s*(?:skip|todo|only)\b|\b(?:skip|todo|only)\s*:\s*(?!false\b)[\w"'\x60]|\b(?:xit|xdescribe|xtest|fit|fdescribe)\s*\(|\.\s*(?:skip|todo|only)\s*\(|\b(?:test-name-pattern|test-skip-pattern|test-only)\b/;

export function protectedPath(path) {
  return typeof path === 'string' && (PROTECTED_PATH.test(path) || CONTROL_FILE.test(path) || TEST_FILE.test(path) || TEST_SUPPORT.test(path));
}

// Work from full Git hunks, not API excerpts. Headerless patches are accepted
// for callers using GitHub's patch representation and existing audit fixtures.
function changedLines(patch, prefix) {
  const lines = (patch ?? '').split('\n');
  const hasHunks = lines.some(line => line.startsWith('@@ '));
  let inHunk = !hasHunks;
  const result = [];
  for (const line of lines) {
    if (line.startsWith('diff --git ')) inHunk = false;
    if (line.startsWith('@@ ')) inHunk = true;
    if (inHunk && line.startsWith(prefix)) result.push(line.slice(1));
  }
  return result;
}

function patchSignals(file) {
  const removed = changedLines(file.patch, '-');
  const added = changedLines(file.patch, '+');
  const signals = [];
  if (!file.patch) signals.push('No text patch supplied by GitHub; inspect the full diff.');
  if (/^GIT binary patch$|^Binary files .* differ$/m.test(file.patch ?? '')) signals.push('Binary test change; text inspection unavailable.');
  if (removed.some(line => ASSERTION.test(line))) signals.push('Assertion line removed or replaced.');
  if (removed.some(line => TEST_DECLARATION.test(line))) signals.push('Test declaration removed or replaced.');
  if (added.some(line => TEST_MODIFIER.test(line))) signals.push('Possible skip, todo or exclusive-test marker added.');
  return signals;
}

function testCategory(file, signals) {
  if (file.status === 'removed') return 'Test file deleted';
  if (file.status === 'renamed') return 'Test file renamed or moved';
  if (signals.length) return 'Potential test weakening';
  if (file.status === 'added') return 'New test file';
  if (file.status === 'modified' && file.deletions === 0 &&
      file.additions > 0 && !changedLines(file.patch, '-').length) return 'Additions to existing test';
  return 'Existing test changed';
}

function protectedCategory(paths) {
  if (paths.some(path => CONTROL_FILE.test(path) || /^(?:\.github\/|scripts\/|config\/|\.gitignore$)/.test(path))) return 'Enforcement or tooling changed';
  if (paths.some(path => TEST_SUPPORT.test(path))) return 'Test helper or fixture changed';
  return 'Protected guidance changed';
}

export function classify(file) {
  const paths = [file.filename, file.previous_filename].filter(Boolean);
  if (!paths.some(protectedPath)) return null;
  const isTest = paths.some(path => TEST_FILE.test(path));
  const signals = isTest ? patchSignals(file) : [];
  const category = isTest ? testCategory(file, signals) : protectedCategory(paths);
  if (isTest && file.status === 'removed') signals.push('Existing test file deleted.');
  if (category === 'Additions to existing test') signals.push('Insertions only; inspect for changes to existing test behavior.');
  const level = category === 'New test file' ? 'info' : 'review';
  return {...file, category, level, signals};
}

export function categoryCounts(findings) {
  const counts = new Map();
  for (const {category} of findings) counts.set(category, (counts.get(category) ?? 0) + 1);
  return [...counts].sort(([a], [b]) => a.localeCompare(b));
}

function validFile(file) {
  return typeof file.filename === 'string' && !!file.filename &&
    ['added', 'removed', 'modified', 'renamed', 'copied', 'changed', 'unchanged'].includes(file.status) &&
    (file.status !== 'renamed' || typeof file.previous_filename === 'string') &&
    Number.isSafeInteger(file.additions) && file.additions >= 0 &&
    Number.isSafeInteger(file.deletions) && file.deletions >= 0 &&
    (file.patch == null || typeof file.patch === 'string');
}

export function auditFiles(files, expectedCount) {
  if (!Array.isArray(files) || !Number.isSafeInteger(expectedCount) || expectedCount < 0 ||
      expectedCount > 3000 || files.length !== expectedCount) {
    throw Error('Incomplete or oversized PR file list; audit cannot certify the diff.');
  }
  if (!files.every(validFile)) throw Error('Invalid PR file metadata; audit incomplete.');
  if (new Set(files.map(file => file.filename)).size !== files.length) {
    throw Error('Duplicate PR file entries; audit incomplete.');
  }
  const findings = files.map(classify).filter(Boolean);
  return {total: files.length, findings, review: findings.filter(file => file.level === 'review').length};
}

const escapeMarkdown = value => String(value).replace(/[^a-zA-Z0-9._/ -]/gu, char =>
  '&#' + char.codePointAt(0) + ';');
const pathLabel = file => file.previous_filename ? file.previous_filename + ' → ' + file.filename : file.filename;

function formatPatch(patch) {
  return patch.split('\n').map(line => {
    const type = line.startsWith('@@') ? 'hunk' :
      line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : 'context';
    return '<span class="' + type + '">' + escapeHtml(line) + '</span>';
  }).join('\n');
}

function htmlRow(file) {
  const patch = file.patch ?? 'Patch unavailable; audit evidence incomplete.';
  return '<tr><td>' + escapeHtml(file.level) + '</td><td>' + escapeHtml(file.category) + '</td><td>' + escapeHtml(pathLabel(file)) +
    '</td><td>' + escapeHtml(file.status) + '</td><td>+' + file.additions + ' / −' + file.deletions +
    '</td><td>' + escapeHtml(file.signals.join(' ') || 'Protected path change; inspect as needed.') +
    '<details' + (file.level === 'review' ? ' open' : '') + '><summary>Complete Git diff</summary><pre>' + formatPatch(patch) + '</pre></details></td></tr>';
}

export function renderHtml(report, revision) {
  const status = report.review ? 'Audit failed — Review needed (advisory)' : 'No protected changes requiring review';
  return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">' +
    '<title>Protected Code Integrity Audit</title><style>body{font:16px system-ui;margin:2rem;color:#182230}' +
    'table{border-collapse:collapse;width:100%}td,th{border:1px solid #cbd5e1;padding:.7rem;text-align:left;vertical-align:top}' +
    'pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f1f5f9;padding:1rem}td{overflow-wrap:anywhere}.added{background:#dcfce7;color:#14532d}.removed{background:#fee2e2;color:#991b1b}.hunk{color:#1d4ed8;font-weight:bold}summary{cursor:pointer;font-weight:bold}</style>' +
    '<h1>Protected Code Integrity Audit</h1><h2>' + status + '</h2><p>PR #' + escapeHtml(revision.number) +
    ' | Base: ' + escapeHtml(revision.base) + ' | Head: ' + escapeHtml(revision.head) + '</p><p>' +
    report.total + ' changed files · ' + report.findings.length + ' protected paths · ' + report.review +
    ' requiring review</p><p>Advisory only. Signals are textual heuristics, not proof of weaker assertions. ' +
    'Every protected path is listed with its full Git diff. Review rows caused the advisory failure; informational rows did not. Insertions into existing tests still require review.</p>' +
    renderIntegrityEvidence(report.integrity, revision) +
    '<h3>Change categories (file counts)</h3><ul>' + categoryCounts(report.findings).map(([name, count]) => '<li>' + escapeHtml(name) + ': ' + count + '</li>').join('') + '</ul>' +
    '<table><thead><tr><th>Level</th><th>Category</th><th>Path</th><th>Change</th><th>Lines</th><th>Signals and evidence</th></tr></thead><tbody>' +
    report.findings.map(htmlRow).join('') + '</tbody></table></html>\n';
}

export function renderSummary(report, revision) {
  const rows = report.findings.slice(0, 100).map(file =>
    '| ' + escapeMarkdown(pathLabel(file)) + ' | ' + file.status + ' | +' + file.additions +
    ' / −' + file.deletions + ' | ' + file.level + ' | ' + file.category + ' | ' + file.signals.join(' ') + ' |');
  return ['## Protected Code Integrity Audit', '',
    report.review ? '**Review needed — advisory failure.**' : '**No protected changes requiring review.**',
    '', 'PR #' + revision.number + ' — head: ' + revision.head + ', base: ' + revision.base,
    '', report.total + ' changed files; ' + report.findings.length + ' protected paths; ' +
    report.review + ' require review.', '',
    ...(report.integrity ? ['Acceptance gate (GitHub): ' + escapeMarkdown(report.integrity.gate.conclusion) +
      '; revision evidence ' + (report.integrity.gate.verified ? 'matched' : 'not verified') + '.',
      'Original-test and red-green evidence is in the HTML report.', ''] : []),
    ...categoryCounts(report.findings).map(([name, count]) => '- ' + name + ': ' + count), '',
    '| File | Change | Lines | Level | Category | Signals |', '|---|---|---|---|---|---|', ...rows, '',
    report.findings.length > 100 ? 'All additional entries are in the directly viewable HTML report.' : '',
    'Open protected-code-audit.html using the direct link below. The report includes complete Git diffs.',
    'Signals are heuristic; passing the audit does not certify test quality.', ''].join('\n');
}

function checkRevision(pr, revision) {
  if (pr.state !== 'open' || pr.head.sha !== revision.head || pr.base.sha !== revision.base ||
      pr.base.ref !== 'main') {
    throw Error('PR revision changed; audit evidence is stale. Run again for the current revision.');
  }
}

// Candidate Git objects are inspected only as data, never checked out.
function git(args, cwd = process.cwd()) {
  return execFileSync('git', args, {cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024});
}

export function fullPatch(file, mergeBase, head, cwd = process.cwd()) {
  const paths = [...new Set([file.previous_filename, file.filename].filter(Boolean))];
  const patch = git(['--no-pager', '--literal-pathspecs', 'diff', '--no-color', '--no-ext-diff',
    '--no-textconv', '--find-renames', '--full-index', '--binary', mergeBase, head, '--', ...paths], cwd);
  if (!patch) throw Error('Protected path has no Git diff; audit evidence incomplete.');
  return patch;
}

export function selectAuditPr(candidates, head) {
  const matches = candidates.filter(pr => pr.state === 'open' && pr.base?.ref === 'main' && pr.head?.sha === head);
  if (matches.length > 1) throw Error('Ambiguous PR association for workflow run.');
  return matches[0] ?? null;
}

function findPr(run, repository) {
  if (run.event !== 'pull_request' || !/^[0-9a-f]{40}$/.test(run.head_sha)) {
    throw Error('Invalid upstream PR workflow metadata.');
  }
  const associated = run.pull_requests?.length ? run.pull_requests :
    api('repos/' + repository + '/commits/' + run.head_sha + '/pulls?per_page=100', true).flat();
  const numbers = [...new Set(associated.map(pr => pr.number))];
  if (!numbers.every(number => Number.isSafeInteger(number) && number > 0)) {
    throw Error('Invalid associated PR number.');
  }
  const candidates = numbers.map(number => api('repos/' + repository + '/pulls/' + number));
  return selectAuditPr(candidates, run.head_sha);
}

function output(name, value) {
  appendFileSync(process.env.GITHUB_OUTPUT, name + '=' + value + '\n');
}

function fetchMergeBase(revision) {
  if (!/^[0-9a-f]{40}$/.test(revision.base) || !/^[0-9a-f]{40}$/.test(revision.head)) {
    throw Error('Invalid Git revision.');
  }
  git(['fetch', '--no-tags', '--no-recurse-submodules', 'origin', revision.base,
    'refs/pull/' + revision.number + '/head:refs/audit/head']);
  if (git(['rev-parse', 'refs/audit/head']).trim() !== revision.head) {
    throw Error('PR head moved during Git fetch; audit evidence is stale.');
  }
  return git(['merge-base', revision.base, revision.head]).trim();
}

async function main() {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const repository = process.env.GITHUB_REPOSITORY;
  const pr = findPr(event.workflow_run, repository);
  if (!pr) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY,
      '## Protected Code Integrity Audit\nNo current open main-targeting PR matches this upstream revision. Superseded or closed PR; no audit verdict.\n');
    return;
  }
  const revision = {number: pr.number, head: pr.head.sha, base: pr.base.sha};
  output('pr_number', revision.number);
  const endpoint = 'repos/' + repository + '/pulls/' + revision.number;
  if (pr.changed_files > 3000) throw Error('PR exceeds GitHub file-list API limit.');
  const files = api(endpoint + '/files?per_page=100', true).flat();
  auditFiles(files, pr.changed_files);
  const mergeBase = fetchMergeBase(revision);
  const complete = files.map(file => [file.filename, file.previous_filename].some(protectedPath) ?
    {...file, patch: fullPatch(file, mergeBase, revision.head)} : file);
  const integrity = await collectIntegrityRun(event.workflow_run, revision, repository);
  const after = api(endpoint);
  checkRevision(after, revision);
  if (pr.changed_files !== after.changed_files) throw Error('PR file count changed during audit.');
  const report = {...auditFiles(complete, after.changed_files), integrity};
  const directory = process.env.AUDIT_OUTPUT;
  mkdirSync(directory, {recursive: true});
  writeFileSync(join(directory, 'protected-code-audit.html'), renderHtml(report, revision));
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, renderSummary(report, revision));
  output('review', report.review > 0);
  if (report.review) {
    const runUrl = process.env.GITHUB_SERVER_URL + '/' + repository + '/actions/runs/' + process.env.GITHUB_RUN_ID;
    writeFileSync(join(directory, 'comment.md'), '@swanjohn99 **Protected code audit failed (advisory)** — ' +
      report.review + ' file(s) require inspection. This is not a mandatory merge block.\n\n' +
      'Head: ' + revision.head + '\n\n[View audit run](' + runUrl + ')\n');
  }
  console.log('Audited ' + report.total + ' files; ' + report.review + ' protected changes require review.');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
