import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, readFile, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expandHtmlPartials, verifiedHtmlSource, assembleHtmlPages, HTML_PARTIAL_PAGES} from '../../../scripts/html-partials.mjs';

const block = (name, body) => '<!-- html-partial: ' + name + ' -->' + body + '<!-- /html-partial -->';

test('HTML partials replace only named blocks, preserve surrounding HTML, and are idempotent', async () => {
  const input = '<main>' + block('menu.html','old') + block('menu.html','old') + '</main>';
  const read = async name => { assert.equal(name,'menu.html'); return '<div>new</div>\n'; };
  const expected = '<main>' + block('menu.html','<div>new</div>') + block('menu.html','<div>new</div>') + '</main>';
  assert.equal(await expandHtmlPartials(input,read),expected);
  assert.equal(await expandHtmlPartials(expected,read),expected);
  assert.equal(await expandHtmlPartials('<main>unchanged</main>',()=>{throw Error('unexpected read');}),'<main>unchanged</main>');
});

test('HTML partials reject invalid paths, incomplete, nested and missing fragments', async () => {
  for (const source of [
    block('../secret.html','old'), '<!-- html-partial: menu.html -->',
    '<!-- /html-partial -->', block('outer.html',block('menu.html','old'))
  ]) await assert.rejects(expandHtmlPartials(source,async()=>'<p>ok</p>'),/marker/i);
  await assert.rejects(expandHtmlPartials(block('menu.html','old'),async()=>''),/Empty/);
  await assert.rejects(expandHtmlPartials(block('menu.html','old'),async()=>block('nested.html','x')),/nested/);
  await assert.rejects(expandHtmlPartials(block('menu.html','old'),async()=>{throw Error('missing');}),/missing/);
});

test('checked-in snapshots are synchronized with their single HTML source', async () => {
  await assembleHtmlPages({check:true});
});

test('build expansion updates output without changing sources; stale snapshots fail CI', async t => {
  const root = await mkdtemp(join(tmpdir(),'html-partials-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const sourceRoot=join(root,'web'), outputRoot=join(root,'dist');
  await mkdir(join(sourceRoot,'templates'),{recursive:true});
  await mkdir(outputRoot);
  for(const page of HTML_PARTIAL_PAGES) await writeFile(join(sourceRoot,page),block('menu.html','old'));
  await writeFile(join(sourceRoot,'templates','menu.html'),'<div>new</div>');
  await assert.rejects(assembleHtmlPages({sourceRoot,check:true}),/Stale HTML partial/);
  await assembleHtmlPages({sourceRoot,outputRoot});
  for(const page of HTML_PARTIAL_PAGES) {
    assert.equal(await readFile(join(outputRoot,page),'utf8'),block('menu.html','<div>new</div>'));
    assert.equal(await readFile(join(sourceRoot,page),'utf8'),block('menu.html','old'));
  }
  await assembleHtmlPages({sourceRoot});
  await assembleHtmlPages({sourceRoot,check:true});
});

test('verified source preserves manual HTML and exact positions, masking only synchronized blocks', () => {
  const fragment = '<div>one</div>\r\n<p>two</p>';
  const generated = block('menu.html', fragment);
  const prefix = '<main>\n', suffix = '\n<footer>Manual markup</footer></main>';
  const html = prefix + generated + suffix;
  const read = name => { assert.equal(name, 'menu.html'); return fragment + '\n'; };
  const projected = verifiedHtmlSource(html, read);
  assert.equal(projected, prefix + generated.replace(/[^\r\n]/g, ' ') + suffix);
  assert.equal(projected.length, html.length);
  assert.equal(verifiedHtmlSource(prefix + suffix, read), prefix + suffix);
  assert.throws(() => verifiedHtmlSource(html.replace('one', 'changed'), read), /Stale HTML partial/);
  assert.throws(() => verifiedHtmlSource(block('outer.html', generated), read), /Nested/);
});
