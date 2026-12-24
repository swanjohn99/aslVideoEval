import {execFileSync} from 'node:child_process';

// Git reports the effective attributes and classifies binary data separately
// for the index and worktree. Keep filenames intact, including tabs and LF.
const inventory = execFileSync('git', ['ls-files', '--eol', '-z'], {encoding: 'utf8'});
for (const row of inventory.split('\0')) {
  if (!row) continue;
  const tab = row.indexOf('\t');
  const [index, worktree, ...attributes] = row.slice(0, tab).trim().split(/\s+/);
  if (attributes.includes('attr/-text')) continue;
  const badIndex = index === 'i/crlf' || index === 'i/mixed';
  const badCheckout = worktree === 'w/mixed' ||
    (worktree === 'w/crlf' && !attributes.includes('eol=crlf'));
  if (badIndex || badCheckout) {
    console.error('Expected LF:', JSON.stringify(row.slice(tab + 1)), index, worktree);
    process.exitCode = 1;
  }
}
