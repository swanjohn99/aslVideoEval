import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

test('Teacher Help explains the saved class version and separate Library source',()=>{
  const help=JSON.parse(readFileSync('web/help-content.json','utf8'));
  const article=help.articles.find(a=>a.id==='multiple-tabs-and-read-only');
  const text=article.sections.find(s=>s.id==='read-only-workspace-tabs').text;
  assert.match(text,/version saved for that class.*Open source.*Library entry/,'RED-GREEN: Teacher Help explains the saved class version and separate Library source');
});
