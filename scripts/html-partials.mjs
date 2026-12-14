import {readFile, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

export const HTML_PARTIAL_PAGES = ['classes.html', 'library.html', 'index.html'];

export async function expandHtmlPartials(html, readPartial) {
  const pattern = /<!-- html-partial: ([a-z0-9][a-z0-9-]*\.html) -->[\s\S]*?<!-- \/html-partial -->/g;
  const marker = /<!--\s*\/?html-partial\b/;
  const blocks = [...html.matchAll(pattern)];
  if (marker.test(html.replace(pattern, ''))) throw Error('Malformed HTML partial marker');
  let output = '', end = 0;
  for (const block of blocks) {
    if (marker.test(block[0].slice(block[0].indexOf('-->') + 3, block[0].lastIndexOf('<!--')))) {
      throw Error('Nested HTML partial markers are not supported');
    }
    const fragment = (await readPartial(block[1])).trimEnd();
    if (!fragment || marker.test(fragment)) throw Error('Empty or nested HTML partial: ' + block[1]);
    output += html.slice(end, block.index) + '<!-- html-partial: ' + block[1] + ' -->' + fragment + '<!-- /html-partial -->';
    end = block.index + block[0].length;
  }
  return output + html.slice(end);
}

// Snapshots keep web/ usable by static servers and existing browser fixtures.
// The fragment is authoritative; generated blocks are never edited by hand.
export async function assembleHtmlPages({sourceRoot = 'web', outputRoot = sourceRoot, check = false} = {}) {
  for (const page of HTML_PARTIAL_PAGES) {
    const source = await readFile(join(sourceRoot, page), 'utf8');
    const expanded = await expandHtmlPartials(source, name => readFile(join(sourceRoot, 'templates', name), 'utf8'));
    if (check) {
      if (expanded !== source) throw Error('Stale HTML partial in ' + page + '; run npm run html:sync');
    } else if (resolve(sourceRoot) !== resolve(outputRoot) || source !== expanded) {
      await writeFile(join(outputRoot, page), expanded);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 1 || args[0] !== '--check')) throw Error('Usage: node scripts/html-partials.mjs [--check]');
  await assembleHtmlPages({check: args.includes('--check')});
}
