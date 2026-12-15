import {execFileSync} from 'node:child_process';
import {resolve, join, dirname} from 'node:path';
import {readFileSync, writeFileSync, readdirSync, mkdtempSync, rmSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {compareTrees, reportResult} from './duplication.mjs';

export function unusedIdentities(report, root) {
  if (!Array.isArray(report.issues)) throw new Error('Invalid Knip report');
  const relative = path => path.replace(root + '/', '');
  const findings = [];
  for (const issue of report.issues) {
    for (const file of issue.files || []) findings.push(JSON.stringify(['file', relative(issue.file), file.name]));
    for (const symbol of issue.exports || []) findings.push(JSON.stringify(['export', relative(issue.file), symbol.name]));
  }
  return findings;
}
export function scanDeadCode(root, installation = process.cwd()) {
  if (!['web', 'cloudflare', 'shared', 'slide-recorder', 'extension', 'scripts', 'tests'].some(path => existsSync(join(root, path)))) throw new Error('Dead-code scope is empty');
  const temporary = mkdtempSync(join(tmpdir(), 'knip-config-'));
  const config = JSON.parse(readFileSync(join(installation, 'config/quality/dead-code.json'), 'utf8'));
  // Knip does not discover standalone HTML script entries. Resolve real pages,
  // including hosted web-root paths, rather than marking every module public.
  for (const directory of ['web', 'slide-recorder', 'extension']) {
    if (!existsSync(join(root, directory))) continue;
    for (const file of readdirSync(join(root, directory)).filter(file => file.endsWith('.html'))) {
      const page = join(root, directory, file);
      for (const match of readFileSync(page, 'utf8').matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi)) {
        const src = match[1].split(/[?#]/)[0];
        if (/^(https?:)?\/\//.test(src)) continue;
        config.entry.push(src.startsWith('/') ? join(root, directory, src.slice(1)) : resolve(dirname(page), src));
      }
    }
  }
  const configPath = join(temporary, 'knip.json');
  writeFileSync(configPath, JSON.stringify(config));
  let stdout;
  try {
    try {
      stdout = execFileSync(process.execPath, [join(installation, 'node_modules/knip/bin/knip.js'), '--directory', root, '--config', configPath, '--reporter', 'json', '--no-progress'], {cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024});
    } catch (error) {
      if (error.status !== 1 || !error.stdout) throw error;
      stdout = error.stdout;
    }
    return unusedIdentities(JSON.parse(stdout), root);
  } finally { rmSync(temporary, {recursive: true, force: true}); }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { reportResult('dead-code', compareTrees(process.argv[2] || 'HEAD', root => scanDeadCode(root))); }
  catch (error) { console.error('Dead-code scanner failed: ' + error.message); process.exitCode = 2; }
}
