import {readdirSync, readFileSync, existsSync} from 'node:fs';
import {resolve, relative} from 'node:path';

export const roots = ['shared', 'web', 'cloudflare', 'extension', 'slide-recorder/src', 'slide-recorder/scripts'];
export const exclusions = ['**/vendor/**', '**/dist/**', '**/*.min.js', '**/*.test.*', '**/*.spec.*', '**/test/**'];
export const critical = new Set(['shared/classes-data/model.js', 'shared/classes-data/scheduling.js', 'shared/classes-data/protected-instructions.js', 'web/classes-data/assignment-splits.js']);
export function eligible(file) {
  return roots.some(root => file.startsWith(root + '/')) && /\.(?:[cm]?js|tsx?)$/.test(file) && !/(?:\/(?:vendor|dist|test)\/|\.min\.js$|\.(?:test|spec)\.)/.test(file);
}
export function inventory(root) {
  function walk(dir) {
    try {
      return readdirSync(dir, {withFileTypes: true}).flatMap(entry => {
        const path = resolve(dir, entry.name);
        return entry.isDirectory() ? walk(path) : entry.isFile() ? [relative(root, path).replaceAll('\\', '/')] : [];
      });
    } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  }
  return roots.flatMap(dir => walk(resolve(root, dir))).filter(eligible).sort().map(file => ({
    file,
    runtime: file.startsWith('cloudflare/') ? 'Worker' : file.startsWith('slide-recorder/') ? 'recorder' : file.split('/')[0],
    source: readFileSync(resolve(root, file), 'utf8'),
  }));
}
export function baselineTests(root) {
  const command = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).scripts['test:baseline'];
  const files = command.match(/(?:tests\/[^\s]+\.(?:js|mjs|cjs))/g);
  if (!files?.length) throw Error('No explicit baseline test files found');
  return files;
}
export const additionalExistingTests = ['tests/camera-recorder.test.js', 'tests/playback-manager.test.js', 'tests/cached-player.test.js', 'tests/teacher-feedback-timestamp.test.js'];
export function selectedTests(root) {
  const files = [...baselineTests(root), ...additionalExistingTests];
  function walk(dir) {
    try {
      for (const entry of readdirSync(dir, {withFileTypes: true})) {
        const path = resolve(dir, entry.name);
        // Native IndexedDB cases run in the separate Chromium job.
        if (path === resolve(root, 'tests/functional-sync/browser')) continue;
        if (entry.isDirectory()) walk(path);
        else if (entry.isFile() && /\.test\.[cm]?js$/.test(entry.name)) files.push(relative(root, path).replaceAll('\\', '/'));
      }
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  for (const dir of ['tests/functional-domain', 'tests/functional-authorization', 'tests/functional-sync']) walk(resolve(root, dir));
  const mediaUnit = 'tests/media-functional/lifecycle.test.js';
  if (existsSync(resolve(root, mediaUnit))) files.push(mediaUnit);
  return [...new Set(files)].sort();
}


export function planSelection(baseRoot, headRoot) {
  const baseSelected = selectedTests(baseRoot);
  const headSelected = selectedTests(headRoot);
  const union = [...new Set([...baseSelected, ...headSelected])].sort();
  const inBase = file => existsSync(resolve(baseRoot, file));
  const inHead = file => existsSync(resolve(headRoot, file));
  return {
    baseSelected, headSelected,
    addedSelection: headSelected.filter(file => !baseSelected.includes(file)),
    removedSelection: baseSelected.filter(file => !headSelected.includes(file)),
    missingFromBase: baseSelected.filter(file => !inBase(file)),
    missingFromHead: union.filter(file => !inHead(file)),
    commonTests: union.filter(file => inBase(file) && inHead(file)),
    newFiles: headSelected.filter(file => !inBase(file)),
    supplementalTests: union.filter(inHead),
  };
}
