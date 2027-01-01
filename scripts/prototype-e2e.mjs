import {execFileSync, spawnSync} from 'node:child_process';
import {readdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {runBrowserCli} from './browser-test-runner.mjs';

const folders = ['tests/functional-sync/browser', 'tests/media-functional'];

export function selectFiles(mode, files, previous, path = '') {
  if (mode === 'one') {
    if (!files.includes(path)) throw Error('Specify an exact discovered E2E file path.');
    return [path];
  }
  if (path) throw Error('A path is allowed only for one mode.');
  if (mode !== 'new') throw Error('Unknown E2E selection.');
  const known = new Set(previous);
  const selected = files.filter(file => !known.has(file));
  if (!selected.length) throw Error('No new E2E files relative to main.');
  return selected;
}

function discover(folder) {
  return readdirSync(folder, {withFileTypes: true}).flatMap(entry => {
    if (!entry.name.endsWith('.test.js')) return [];
    if (!entry.isFile() || !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.test\.js$/.test(entry.name)) {
      throw Error('Expected a regular E2E file with a simple name: ' + entry.name);
    }
    return [folder + '/' + entry.name];
  });
}

function git(...args) {
  return execFileSync('git', args, {encoding: 'utf8'}).trim();
}

function main(args) {
  const [mode, path, ...extra] = args.filter(arg => arg !== '--headed');
  if (extra.length) throw Error('Unexpected E2E arguments.');
  if (args.includes('--headed')) process.env.HEADED = '1';
  const base = git('rev-parse', '--verify', (process.env.E2E_MAIN_SHA || 'origin/main') + '^{commit}');
  console.log('Main:', base, 'Application and tests:', git('rev-parse', 'HEAD'));
  if (mode === 'all' && !path) {
    return runBrowserCli(['--aggregate', '--target=local', '--continue-on-failure']);
  }
  const previous = git('ls-tree', '-rz', '--name-only', base, '--', ...folders).split('\0');
  const selected = selectFiles(mode, folders.flatMap(discover).sort(), previous, path);
  console.log('Selected E2E files:', selected);
  const result = spawnSync(process.execPath, ['--test', ...selected], {stdio: 'inherit'});
  if (result.error) throw result.error;
  return result.status ?? 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
