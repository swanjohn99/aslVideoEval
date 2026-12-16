import {execFileSync, spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, existsSync, cpSync, mkdirSync, writeFileSync, lstatSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve, join, dirname, relative, isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {HTML_PARTIAL_PAGES, verifiedHtmlSource} from '../html-partials.mjs';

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

function sourceProjection(root, destination, paths) {
  for (const path of paths) {
    const original = join(root, path), target = join(destination, path);
    if (!lstatSync(original).isDirectory()) throw Error('Expected regular duplication root: ' + path);
    mkdirSync(dirname(target), {recursive: true});
    cpSync(original, target, {recursive: true});
  }
  const templates = join(destination, 'web', 'templates');
  for (const page of HTML_PARTIAL_PAGES) {
    const path = join(destination, 'web', page);
    if (!existsSync(path)) continue;
    if (!lstatSync(path).isFile()) throw Error('Expected regular HTML page: ' + page);
    const html = readFileSync(path, 'utf8');
    const source = verifiedHtmlSource(html, name => {
      const template = join(templates, name);
      if (!lstatSync(templates).isDirectory() || !lstatSync(template).isFile()) {
        throw Error('Expected authoritative HTML template: ' + name);
      }
      return readFileSync(template, 'utf8');
    });
    writeFileSync(path, source);
  }
}

export function scanDuplicationReport(root, installation = process.cwd()) {
  const temporary = mkdtempSync(join(tmpdir(), 'jscpd-'));
  const source = join(temporary, 'source'), output = join(temporary, 'report');
  try {
    const paths = ['web', 'cloudflare', 'shared', 'slide-recorder/src', 'scripts', 'extension'].filter(path => existsSync(join(root, path)));
    if (!paths.length) throw new Error('Duplication scope is empty');
    mkdirSync(source);
    sourceProjection(root, source, paths);
    const args = ['node_modules/jscpd/bin/jscpd', ...paths, '--config', join(installation, 'config/quality/duplication.json'), '--reporters', 'json', '--output', output, '--silent'];
    args[0] = join(installation, args[0]);
    execFileSync(process.execPath, args, {cwd: source, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024});
    const report = JSON.parse(readFileSync(join(output, 'jscpd-report.json'), 'utf8'));
    cloneIdentities(report, source);
    for (const clone of report.duplicates) {
      for (const file of [clone.firstFile, clone.secondFile]) {
        file.name = (isAbsolute(file.name) ? relative(source, file.name) : file.name).replaceAll('\\', '/');
      }
    }
    return report;
  } finally { rmSync(temporary, {recursive: true, force: true}); }
}

export function scanDuplicates(root, installation = process.cwd()) {
  return cloneIdentities(scanDuplicationReport(root, installation), root);
}

export function reportResult(tool, result) {
  console.log(JSON.stringify({tool, ...result}, null, 2));
  if (result.new.length) process.exitCode = 1;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv[2] === '--report') {
      if (!process.argv[3] || process.argv.length !== 4) throw Error('Usage: duplication.mjs --report <output-directory>');
      const report = scanDuplicationReport(process.cwd());
      mkdirSync(process.argv[3], {recursive: true});
      writeFileSync(join(process.argv[3], 'jscpd-report.json'), JSON.stringify(report, null, 2));
    } else reportResult('duplication', compareTrees(process.argv[2] || 'HEAD', root => scanDuplicates(root)));
  }
  catch (error) { console.error('Duplication scanner failed: ' + error.message); process.exitCode = 2; }
}
