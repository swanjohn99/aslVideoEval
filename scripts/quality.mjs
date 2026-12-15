import {execFileSync, spawnSync} from 'node:child_process';
import {ESLint} from 'eslint';

const options = {encoding: 'utf8', maxBuffer: 64 * 1024 * 1024};
const git = (...args) => execFileSync('git', args, options);
const lintOnly = process.argv[2] === '--lint';
const base = git('rev-parse', '--verify', (process.argv[lintOnly ? 3 : 2] || 'HEAD') + '^{commit}').trim();

async function lint() {
  const changed = git('diff', '--no-renames', '--diff-filter=ACMT', '--name-only', '-z', base, '--');
  const added = git('ls-files', '-z', '--others', '--exclude-standard');
  const previous = new Set(git('ls-tree', '-rz', '--name-only', base).split('\0'));
  const eslint = new ESLint();
  const failures = [];
  let scanned = 0, existing = 0, resolved = 0;
  const key = (message, lines) => JSON.stringify([message.ruleId, message.message, lines[message.line - 1]?.trim()]);
  for (const file of new Set((changed + added).split('\0'))) {
    if (!/\.[cm]?[jt]sx?$/.test(file) || await eslint.isPathIgnored(file)) continue;
    const [result] = await eslint.lintFiles([file]);
    scanned++;
    const old = previous.has(file) ? git('show', base + ':' + file) : '';
    const [prior] = await eslint.lintText(old, {filePath: file});
    const oldKeys = prior.messages.map(message => key(message, old.split('\n')));
    const source = result.source || '';
    for (const message of result.messages) {
      const index = oldKeys.indexOf(key(message, source.split('\n')));
      if (!message.fatal && index >= 0) { oldKeys.splice(index, 1); existing++; }
      else failures.push(file + ':' + message.line + ':' + message.column + ' ' + message.message + ' ' + (message.ruleId || ''));
    }
    resolved += oldKeys.length;
  }
  console.log(JSON.stringify({tool: 'eslint', base, scope: 'changed and untracked JS/TS under shared ESLint configuration; renames treated as new files', scanned, new: failures, existing, resolved}, null, 2));
  return failures.length ? 1 : 0;
}

try {
  let status = await lint();
  if (!lintOnly) {
    for (const tool of ['complexity', 'architecture', 'types', 'duplication', 'dead-code', 'html', 'css', 'workflow', 'dependencies']) {
      const result = spawnSync(process.execPath, ['scripts/quality/' + tool + '.mjs', base], {stdio: 'inherit'});
      if (result.error || result.signal || result.status === null) throw result.error || new Error(tool + ' scanner terminated');
      status = Math.max(status, result.status);
    }
  }
  process.exitCode = status;
} catch (error) {
  console.error('Quality scanner failed:', error.message);
  process.exitCode = 2;
}
