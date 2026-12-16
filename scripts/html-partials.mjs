import {readFile, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

export const HTML_PARTIAL_PAGES = ['classes.html', 'library.html', 'index.html'];

function partialBlocks(html) {
  const pattern = /<!-- html-partial: ([a-z0-9][a-z0-9-]*\.html) -->[\s\S]*?<!-- \/html-partial -->/g;
  const marker = /<!--\s*\/?html-partial\b/;
  const blocks = [...html.matchAll(pattern)];
  if (marker.test(html.replace(pattern, ''))) throw Error('Malformed HTML partial marker');
  for (const block of blocks) {
    if (marker.test(block[0].slice(block[0].indexOf('-->') + 3, block[0].lastIndexOf('<!--')))) {
      throw Error('Nested HTML partial markers are not supported');
    }
  }
  return blocks;
}

function renderPartialBlock(name, source) {
  const fragment = source.trimEnd();
  if (!fragment || /<!--\s*\/?html-partial\b/.test(fragment)) throw Error('Empty or nested HTML partial: ' + name);
  return '<!-- html-partial: ' + name + ' -->' + fragment + '<!-- /html-partial -->';
}

export async function expandHtmlPartials(html, readPartial) {
  let output = '', end = 0;
  for (const block of partialBlocks(html)) {
    output += html.slice(end, block.index) + renderPartialBlock(block[1], await readPartial(block[1]));
    end = block.index + block[0].length;
  }
  return output + html.slice(end);
}

// Source-only scanner view: validate every snapshot before masking it.
// Preserve line/column positions; never write the masked view into a real page.
export function verifiedHtmlSource(html, readPartial) {
  const blocks = partialBlocks(html);
  for (const block of blocks) {
    if (block[0] !== renderPartialBlock(block[1], readPartial(block[1]))) {
      throw Error('Stale HTML partial: ' + block[1] + '; run npm run html:sync');
    }
  }
  let source = html;
  for (const block of blocks.reverse()) {
    const masked = block[0].replace(/[^\r\n]/g, ' ');
    source = source.slice(0, block.index) + masked + source.slice(block.index + block[0].length);
  }
  return source;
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
