import {readdir, readFile, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {compileHelpDocument} from '../shared/help-center.js';

export async function buildHelpContent({
  sourceDir = 'help-articles',
  outputFile = 'web/help-content.json',
  check = false
} = {}) {
  const entries = (await readdir(sourceDir, {withFileTypes: true}))
    .filter(entry => entry.isFile() && entry.name.endsWith('.md'))
    .map(entry => entry.name)
    .sort();
  const files = await Promise.all(entries.map(async name => ({
    name,
    content: await readFile(join(sourceDir, name), 'utf8')
  })));
  const doc = compileHelpDocument(files);
  const json = JSON.stringify(doc, null, 2) + '\n';
  if (check) {
    const existing = await readFile(outputFile, 'utf8').catch(() => '');
    if (existing !== json) {
      throw Error('Stale help content in ' + outputFile + '; run npm run help:build');
    }
    return doc;
  }
  await writeFile(outputFile, json, 'utf8');
  return doc;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 1 || args[0] !== '--check')) {
    throw Error('Usage: node scripts/build-help.mjs [--check]');
  }
  await buildHelpContent({check: args.includes('--check')});
}
