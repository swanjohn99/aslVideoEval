import {execFileSync} from 'node:child_process';
import {ESLint} from 'eslint';

const options = {encoding: 'utf8', maxBuffer: 64 * 1024 * 1024};
const git = (...args) => execFileSync('git', args, options);
const base = git('rev-parse', '--verify', (process.argv[2] || 'HEAD') + '^{commit}').trim();
const changed = git('diff', '--no-renames', '--diff-filter=ACMT', '--name-only', '-z', base, '--');
const added = git('ls-files', '-z', '--others', '--exclude-standard');
const previous = new Set(git('ls-tree', '-rz', '--name-only', base).split('\0'));
const eslint = new ESLint();
const failures = [];

function key(message, lines) {
  return JSON.stringify([message.ruleId, message.message, lines[message.line - 1]?.trim()]);
}

for (const file of new Set((changed + added).split('\0'))) {
  if (!/\.[cm]?[jt]sx?$/.test(file) || await eslint.isPathIgnored(file)) continue;
  const [result] = await eslint.lintFiles([file]);
  if (!result.messages.length) continue;
  const old = previous.has(file) ? git('show', base + ':' + file) : '';
  const [prior] = await eslint.lintText(old, {filePath: file});
  const lines = old.split('\n');
  const existing = prior.messages.map(message => key(message, lines));
  const current = result.source.split('\n');
  for (const message of result.messages) {
    const index = existing.indexOf(key(message, current));
    if (!message.fatal && index >= 0) existing.splice(index, 1);
    else failures.push(file + ':' + message.line + ':' + message.column + ' ' + message.message + ' ' + (message.ruleId || ''));
  }
}

const graph = JSON.parse(execFileSync(process.execPath, [
  'node_modules/dependency-cruiser/bin/dependency-cruise.mjs',
  '--config', '.dependency-cruiser.json', '--output-type', 'json', 'web', 'cloudflare', 'shared',
], options));
const legacy = new Set([
  'cloudflare/library-description.js -> web/rich-text-attachment.js',
  'cloudflare/lifecycle-routes.js -> web/lifecycle-contracts.js',
  'cloudflare/lms.js -> web/lifecycle-contracts.js',
  'cloudflare/lms.js -> web/rich-text-attachment.js',
  'cloudflare/personal-worker.js -> web/lifecycle-contracts.js',
  'cloudflare/rich-text-attachments.js -> web/rich-text-attachment.js',
  'cloudflare/submission-defaults.js -> web/schedule-dates.js',
]);
for (const {rule, from, to} of graph.summary.violations) {
  const edge = from + ' -> ' + to;
  if (rule.name === 'worker-does-not-import-browser' && legacy.delete(edge)) continue;
  failures.push(rule.name + ': ' + edge);
}
for (const edge of legacy) failures.push('Remove obsolete exception: ' + edge);
if (failures.length) {
  console.error(failures.join('\n'));
  process.exitCode = 1;
} else console.log('Quality checks passed against ' + base);
