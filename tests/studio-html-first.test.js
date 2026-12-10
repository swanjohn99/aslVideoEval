import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const source = path => readFileSync(new URL('../'+path,import.meta.url),'utf8');
const html=source('web/index.html'), app=source('web/app.js'), discussion=source('web/unit-discussion.js');
const build=source('scripts/build-cloudflare.mjs'), css=source('web/teacher-studio-navigation.css');
test('cloud build starts in current Studio layout; standalone is unchanged',()=>{
  assert.match(build,/data-studio-startup/);
  assert.match(build,/workspace teacher-right-navigation teacher-content-compact/);
  assert.match(html,/id="studio-startup" aria-label="Opening Studio" hidden/);
  assert.match(css,/html\[data-studio-startup\] \.workspace > :not\(#studio-startup\)/);
  assert.match(app,/render\(\); viewChanged\(\);\s+\$\('studio-startup'\)\.hidden = true;\s+document\.documentElement\.removeAttribute\('data-studio-startup'\)/);
  assert.match(app,/showStudioStartupError\(error\)/);
});
test('stable discussion and common cards use native templates',()=>{
  for(const id of ['studio-discussion-template','studio-content-card-template','studio-comment-card-template','studio-review-group-template'])
    assert.ok(html.includes('<template id="'+id+'">'),id);
  assert.doesNotMatch(discussion,/root\.innerHTML\s*=/);
  for(const id of ['studio-discussion-template','studio-comment-card-template','studio-review-group-template'])
    assert.ok(discussion.includes("cloneTemplate('"+id+"')"),id);
  assert.match(app,/\$\('studio-content-card-template'\)\.content\.firstElementChild\.cloneNode\(true\)/);
  assert.match(app,/\$\('video-list-panel'\)\.addEventListener\('click'/);
});
