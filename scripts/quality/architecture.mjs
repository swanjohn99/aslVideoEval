import {removeSnapshot} from '../remove-snapshot.mjs';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, symlinkSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const options = {encoding: 'utf8', maxBuffer: 128 * 1024 * 1024};
// Concrete Classes I/O entry points, including names without service suffixes.
export const infrastructure = [
  'web/classes-data/preview.js', 'web/classes-data/preview-transport.js',
  'web/classes-data/workspace-store.js', 'web/classes-data/classes-adapter.js',
  'web/classes-data/class-blob-controller.js', 'web/classes-data/comment-controller.js',
  'web/classes-data/student-preferences-store.js', 'web/classes-data/student-response-store.js',
  'web/classes-data/student-studio-store.js', 'web/classes-data/teacher-studio-store.js',
  'web/classes-data/library-background-sync.js', 'web/classes-data/teacher-revision-sync.js',
  'web/cloudflare-storage.js', 'web/browser-storage.js', 'web/browser-media-store.js',
];

export function findings(graph) {
  const result = graph.summary.violations.map(({rule, from, to}) => ({rule: rule.name, from, to}));
  for (const module of graph.modules) {
    for (const dep of module.dependencies || []) {
      if (dep.couldNotResolve) result.push({rule: 'no-unresolved', from: module.source, to: dep.resolved});
    }
  }
  const modules = new Map(graph.modules.map(module => [module.source, module]));
  for (const module of graph.modules) {
    if (!/^(shared\/|web\/classes-data\/views\/)/.test(module.source)) continue;
    const seen = new Set([module.source]);
    const visit = source => {
      for (const dep of modules.get(source)?.dependencies || []) {
        const target = dep.resolved;
        if (seen.has(target)) continue;
        seen.add(target);
        if (infrastructure.includes(target) || /^(node:|cloudflare\/)/.test(target)) {
          result.push({rule: 'domain-uses-injected-infrastructure', from: module.source, to: target});
        }
        visit(target);
      }
    };
    visit(module.source);
  }
  return [...new Map(result.map(item => [JSON.stringify(item), item])).values()];
}

export function scan(cwd, config = join(root, '.dependency-cruiser.json')) {
  const paths = ['web', 'cloudflare', 'shared'].filter(path => existsSync(join(cwd, path)));
  if (!paths.length) throw new Error('Architecture scanner scope is empty');
  const output = execFileSync(process.execPath, [join(root, 'node_modules/dependency-cruiser/bin/dependency-cruise.mjs'),
    '--config', config, '--output-type', 'json', ...paths], {...options, cwd});
  const graph = JSON.parse(output);
  if (!Array.isArray(graph.modules) || !Array.isArray(graph.summary?.violations) || !graph.modules.length) throw new Error('Architecture scanner returned no usable modules');
  return {findings: findings(graph), modules: graph.modules.length};
}

export function compare(prior, current, renames = new Map()) {
  const key = item => JSON.stringify([item.rule, renames.get(item.from) || item.from, renames.get(item.to) || item.to]);
  const before = new Map(prior.map(item => [key(item), item]));
  const after = new Map(current.map(item => [JSON.stringify([item.rule, item.from, item.to]), item]));
  return {
    added: current.filter(item => !before.has(JSON.stringify([item.rule, item.from, item.to]))),
    existing: current.filter(item => before.has(JSON.stringify([item.rule, item.from, item.to]))),
    resolved: [...before].filter(([id]) => !after.has(id)).map(([, item]) => item),
  };
}

export function run(base = 'HEAD', cwd = process.cwd()) {
  const git = (...args) => execFileSync('git', args, {...options, cwd});
  const sha = git('rev-parse', '--verify', base + '^{commit}').trim();
  const snapshot = mkdtempSync(join(tmpdir(), 'architecture-base-'));
  try {
    execFileSync('tar', ['-x', '-C', snapshot], {input: execFileSync('git', ['-c', 'core.autocrlf=false', 'archive', sha], {cwd, maxBuffer: options.maxBuffer})});
    symlinkSync(join(root, 'node_modules'), join(snapshot, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
    const before = scan(snapshot);
    const after = scan(cwd);
    const names = git('diff', '--name-status', '-z', '-M', sha).split('\0');
    const renames = new Map();
    for (let index = 0; index < names.length;) {
      const status = names[index++];
      const from = names[index++];
      if (status?.startsWith('R')) renames.set(from, names[index++]);
    }
    const report = {...compare(before.findings, after.findings, renames), scope: {base: sha, modules: after.modules}};
    console.log(JSON.stringify(report, null, 2));
    return report.added.length || after.findings.some(item => item.rule === 'worker-does-not-import-browser') ? 1 : 0;
  } finally { removeSnapshot(snapshot); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = run(process.argv[2]); }
  catch (error) { console.error('Architecture scanner failed: ' + error.message); process.exitCode = 2; }
}
