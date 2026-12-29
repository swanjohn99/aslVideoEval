import {execFileSync} from 'node:child_process';
import {posix} from 'node:path';

function git(...args) {
  return execFileSync('git', ['--no-replace-objects', ...args], {
    encoding: 'utf8', maxBuffer: 32 * 1024 * 1024
  });
}

// README uses inline and reference links. Ignore examples in Markdown code.
function prose(markdown) {
  let fence = '';
  return markdown.split(/\r?\n/).filter(line => {
    const mark = /^ {0,3}(\x60{3,}|~{3,})/.exec(line)?.[1];
    if (!fence && mark) fence = mark;
    else if (fence && mark?.startsWith(fence) && line.trim() === mark) {
      fence = '';
      return false;
    }
    return !fence && !line.startsWith('    ');
  }).join('\n');
}

function targets(markdown) {
  const text = prose(markdown).replace(/(\x60+)[^\x60\n]*\1/g, '');
  const links = /\]\(\s*(?:<([^>\n]+)>|((?:[^\s()<>]|\([^()\n]*\))+))/g;
  const definitions = /^ {0,3}\[[^\]\n]+\]:[ \t]*(?:<([^>\n]+)>|(\S+))/gm;
  return [links, definitions].flatMap(pattern =>
    Array.from(text.matchAll(pattern), match => match[1] || match[2]));
}

function anchors(markdown) {
  const ids = new Set();
  for (const match of prose(markdown).matchAll(/^ {0,3}#{1,6}[ \t]+(.+)$/gm)) {
    const slug = match[1].trim().toLowerCase().replace(/[^\p{L}\p{N}\p{M} _-]/gu, '').replaceAll(' ', '-');
    let id = slug;
    for (let n = 1; ids.has(id); n++) id = slug + '-' + n;
    ids.add(id);
  }
  return ids;
}

function checkTarget(head, path, href) {
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href)) return;
  const [url, fragment] = href.split('#');
  const file = decodeURIComponent(url.split('?')[0]);
  const target = file ? posix.normalize(posix.join(posix.dirname(path), file)).replace(/\/$/, '') : path;
  if (/^(?:\.\.(?:\/|$)|\/)/.test(target) || target.includes('\\')) throw Error('outside repository');
  const object = head + ':' + (target === '.' ? '' : target);
  git('cat-file', '-e', object);
  if (fragment && /\.md$/i.test(target) && !anchors(git('show', object)).has(decodeURIComponent(fragment))) {
    throw Error('missing Markdown heading');
  }
}

function checkDocs({head, mergeBase, paths}) {
  for (const entry of paths.filter(item => item.checks.includes('docs'))) {
    const {path, after} = entry;
    git('-c', 'core.whitespace=trailing-space,space-before-tab', 'diff', '--check', mergeBase, head, '--', path);
    if (after === '000000') continue;
    for (const href of targets(git('show', head + ':' + path))) {
      try {
        checkTarget(head, path, href);
      } catch {
        throw Error('Broken local link in ' + path + ': ' + JSON.stringify(href));
      }
    }
  }
}

function checkHelp() {
  const env = {...process.env};
  delete env.NODE_TEST_CONTEXT;
  const options = {stdio: 'inherit', env};
  if (env.npm_execpath) execFileSync(process.execPath, [env.npm_execpath, 'run', 'help:check'], options);
  else execFileSync('npm', ['run', 'help:check'], options);
  execFileSync(process.execPath, ['--test', 'tests/functional-domain/help-center.test.js'], options);
}

export function checkContent(report) {
  if (git('rev-parse', 'HEAD').trim() !== report.head) throw Error('Content check requires the candidate checkout');
  if (report.checks.includes('docs')) checkDocs(report);
  if (report.checks.includes('help')) checkHelp();
  console.log('PR content checks passed');
}
