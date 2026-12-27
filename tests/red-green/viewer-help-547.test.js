import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

test('Offline read-only help explains the teacher viewer',()=>{
  const help=JSON.parse(readFileSync('web/help-content.json','utf8'));
  const article=help.articles.find(a=>a.id==='multiple-tabs-and-read-only'&&a.roles.includes('teacher'));
  const section=article.sections.find(s=>s.id==='read-only-workspace-tabs');
  assert.ok(section.text.includes('View in Studio'),'RED-GREEN: saved workspace help must identify View in Studio');
  assert.match(section.text,/saved content/);
  assert.match(section.text,/Back/);
});
