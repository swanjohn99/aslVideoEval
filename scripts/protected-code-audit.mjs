import {execFileSync} from 'node:child_process';
import {appendFileSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const TEST_FILE = /^tests\/.+\.test\.(?:js|mjs|cjs|ts|mts|cts)$/;
const PROTECTED_PATH = /^(?:tests\/|\.github\/|\.codex\/|\.cursor\/|scripts\/|config\/|docs\/|AGENTS\.md$|\.gitignore$)/;
const CONTROL_FILE = /(?:^|\/)(?:package(?:-lock)?\.json|npm-shrinkwrap\.json|\.npmrc|(?:eslint|playwright|vitest|jest|stylelint|knip|tsconfig|actionlint)(?:[.-][^/]*)?|\.eslintrc[^/]*|\.dependency-cruiser[^/]*|\.jscpd[^/]*|\.stylelintrc[^/]*|\.htmlvalidate[^/]*|\.nycrc[^/]*|AGENTS\.md)$/;
const ASSERTION = /\b(?:assert(?:\.[\w]+)?|expect)\s*\(/;
const TEST_DECLARATION = /\b(?:test|it|describe)\s*\(/;
const TEST_MODIFIER = /\b(?:test|it|describe)\s*\.\s*(?:skip|todo|only)\b|\bskip\s*:\s*true\b/;

export function protectedPath(path) {
  return typeof path === 'string' && (PROTECTED_PATH.test(path) || CONTROL_FILE.test(path));
}

function changedLines(patch, prefix) {
  return (patch ?? '').split('\n').filter(line => line.startsWith(prefix) &&
    !line.startsWith(prefix.repeat(3))).map(line => line.slice(1));
}

function patchSignals(file) {
  const removed = changedLines(file.patch, '-');
  const added = changedLines(file.patch, '+');
  const signals = [];
  if (!file.patch) signals.push('No text patch supplied by GitHub; inspect the full diff.');
  if (removed.some(line => ASSERTION.test(line))) signals.push('Assertion line removed or replaced.');
  if (removed.some(line => TEST_DECLARATION.test(line))) signals.push('Test declaration removed or replaced.');
  if (added.some(line => TEST_MODIFIER.test(line))) signals.push('Possible skip, todo or exclusive-test marker added.');
  return signals;
}

export function classify(file) {
  const paths = [file.filename, file.previous_filename].filter(Boolean);
  if (!paths.some(protectedPath)) return null;
  const isTest = paths.some(path => TEST_FILE.test(path));
  const signals = isTest ? patchSignals(file) : [];
  const isNewTest = file.status === 'added' && TEST_FILE.test(file.filename);
  if (isTest && file.status === 'removed') signals.push('Existing test file deleted.');
  const informational = isNewTest && signals.length === 0;
  return {...file, level: informational ? 'info' : 'review', signals};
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

const escapeHtml = value => String(value).replace(/[&<>"']/g, char =>
  ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'})[char]);
const escapeMarkdown = value => String(value).replace(/[^a-zA-Z0-9._/ -]/gu, char =>
  '&#' + char.codePointAt(0) + ';');
const pathLabel = file => file.previous_filename ? file.previous_filename + ' → ' + file.filename : file.filename;

function htmlRow(file) {
  const patch = file.patch ?? 'Patch unavailable; inspect the full PR diff.';
  const clipped = patch.length > 24000 ? patch.slice(0, 24000) + '\n[Display truncated]' : patch;
  return '<tr><td>' + escapeHtml(file.level) + '</td><td>' + escapeHtml(pathLabel(file)) +
    '</td><td>' + escapeHtml(file.status) + '</td><td>+' + file.additions + ' / −' + file.deletions +
    '</td><td>' + escapeHtml(file.signals.join(' ') || 'Protected path change; inspect as needed.') +
    '<details><summary>Patch excerpt</summary><pre>' + escapeHtml(clipped) + '</pre></details></td></tr>';
}

export function renderHtml(report, revision) {
  const status = report.review ? 'Review needed' : 'No protected changes requiring review';
  return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">' +
    '<title>Protected Code Integrity Audit</title><style>body{font:16px system-ui;margin:2rem;color:#182230}' +
    'table{border-collapse:collapse;width:100%}td,th{border:1px solid #cbd5e1;padding:.7rem;text-align:left;vertical-align:top}' +
    'pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f1f5f9;padding:1rem}td{overflow-wrap:anywhere}</style>' +
    '<h1>Protected Code Integrity Audit</h1><h2>' + status + '</h2><p>PR #' + escapeHtml(revision.number) +
    ' | Base: ' + escapeHtml(revision.base) + ' | Head: ' + escapeHtml(revision.head) + '</p><p>' +
    report.total + ' changed files · ' + report.findings.length + ' protected paths · ' + report.review +
    ' requiring review</p><p>Advisory only. Signals are textual heuristics, not proof of weaker assertions. ' +
    'GitHub may omit or truncate patches. Inspect the complete PR diff before accepting protected changes.</p>' +
    '<table><thead><tr><th>Level</th><th>Path</th><th>Change</th><th>Lines</th><th>Signals and evidence</th></tr></thead><tbody>' +
    report.findings.map(htmlRow).join('') + '</tbody></table></html>\n';
}

export function renderSummary(report, revision) {
  const rows = report.findings.slice(0, 100).map(file =>
    '| ' + escapeMarkdown(pathLabel(file)) + ' | ' + file.status + ' | +' + file.additions +
    ' / −' + file.deletions + ' | ' + file.level + ' | ' + file.signals.join(' ') + ' |');
  return ['## Protected Code Integrity Audit', '',
    report.review ? '**Review needed — advisory only.**' : '**No protected changes requiring review.**',
    '', 'PR #' + revision.number + ' — head: ' + revision.head + ', base: ' + revision.base,
    '', report.total + ' changed files; ' + report.findings.length + ' protected paths; ' +
    report.review + ' require review.', '',
    '| File | Change | Lines | Level | Signals |', '|---|---|---|---|---|', ...rows, '',
    report.findings.length > 100 ? 'Additional entries are in the HTML artifact.' : '',
    'Download the protected-code-audit HTML artifact for patch excerpts. GitHub patches may be omitted or truncated.',
    'Signals are heuristic; passing the audit does not certify test quality.', ''].join('\n');
}

function api(endpoint, paginate = false) {
  const args = ['api', endpoint];
  if (paginate) args.push('--paginate', '--slurp');
  return JSON.parse(execFileSync('gh', args, {encoding: 'utf8', maxBuffer: 64 * 1024 * 1024}));
}

function checkRevision(pr, revision) {
  if (pr.state !== 'open' || pr.head.sha !== revision.head || pr.base.sha !== revision.base ||
      pr.base.ref !== 'main') {
    throw Error('PR revision changed; audit evidence is stale. Run again for the current revision.');
  }
}

function main() {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const pr = event.pull_request;
  const revision = {number: pr.number, head: pr.head.sha, base: pr.base.sha};
  const repository = process.env.GITHUB_REPOSITORY;
  const endpoint = 'repos/' + repository + '/pulls/' + revision.number;
  const before = api(endpoint);
  checkRevision(before, revision);
  if (before.changed_files > 3000) throw Error('PR exceeds GitHub file-list API limit.');
  const files = api(endpoint + '/files?per_page=100', true).flat();
  const after = api(endpoint);
  checkRevision(after, revision);
  const report = auditFiles(files, after.changed_files);
  if (before.changed_files !== after.changed_files) throw Error('PR file count changed during audit.');
  const output = process.env.AUDIT_OUTPUT;
  mkdirSync(output, {recursive: true});
  writeFileSync(join(output, 'report.html'), renderHtml(report, revision));
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, renderSummary(report, revision));
  if (report.review) {
    const runUrl = process.env.GITHUB_SERVER_URL + '/' + repository + '/actions/runs/' + process.env.GITHUB_RUN_ID;
    writeFileSync(join(output, 'comment.md'), '@swanjohn99 **Protected code changes detected** — ' +
      report.review + ' file(s) require inspection. This is an advisory notification, not a merge block.\n\n' +
      'Head: ' + revision.head + '\n\n[View audit summary and HTML artifact](' + runUrl + ')\n');
  }
  console.log('Audited ' + report.total + ' files; ' + report.review + ' protected changes require review.');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
