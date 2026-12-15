import {execFileSync, spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve, join} from 'node:path';
import {fileURLToPath} from 'node:url';

export function difference(before, after) {
  const remaining = [...before];
  const added = after.filter(item => {
    const index = remaining.indexOf(item);
    if (index < 0) return true;
    remaining.splice(index, 1);
    return false;
  });
  return {new: added, existing: after.length - added.length, resolved: remaining.length};
}

// Always use candidate configuration and installed tools on both source trees.
export function compareTrees(base, scan, root = process.cwd()) {
  const temporary = mkdtempSync(join(tmpdir(), 'quality-compare-'));
  try {
    const archive = execFileSync('git', ['archive', '--format=tar', base], {cwd: root, maxBuffer: 128 * 1024 * 1024});
    const extracted = spawnSync('tar', ['-xf', '-', '-C', temporary], {input: archive});
    if (extracted.status !== 0) throw new Error('Cannot extract comparison revision');
    const before = scan(temporary);
    const after = scan(root);
    return difference(before, after);
  } finally { rmSync(temporary, {recursive: true, force: true}); }
}

export function cloneIdentities(report, root) {
  if (!Array.isArray(report.duplicates) || !report.statistics?.total) throw new Error('Invalid jscpd report');
  return report.duplicates.map(clone => JSON.stringify([
    [clone.firstFile.name, clone.secondFile.name].map(name => name.replace(root + '/', '')).sort(),
    clone.format, clone.fragment.replace(/\s+/g, ' ').trim(),
  ]));
}

export function scanDuplicates(root, installation = process.cwd()) {
  const output = mkdtempSync(join(tmpdir(), 'jscpd-'));
  try {
    const paths = ['web', 'cloudflare', 'shared', 'slide-recorder/src', 'scripts', 'extension'].filter(path => existsSync(join(root, path)));
    if (!paths.length) throw new Error('Duplication scope is empty');
    const args = ['node_modules/jscpd/bin/jscpd', ...paths, '--config', join(installation, 'config/quality/duplication.json'), '--reporters', 'json', '--output', output, '--silent'];
    args[0] = join(installation, args[0]);
    execFileSync(process.execPath, args, {cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024});
    return cloneIdentities(JSON.parse(readFileSync(join(output, 'jscpd-report.json'), 'utf8')), root);
  } finally { rmSync(output, {recursive: true, force: true}); }
}

export function reportResult(tool, result) {
  console.log(JSON.stringify({tool, ...result}, null, 2));
  if (result.new.length) process.exitCode = 1;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { reportResult('duplication', compareTrees(process.argv[2] || 'HEAD', root => scanDuplicates(root))); }
  catch (error) { console.error('Duplication scanner failed: ' + error.message); process.exitCode = 2; }
}
