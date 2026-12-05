import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const html=readFileSync(new URL('../../../web/classes2.html',import.meta.url),'utf8');
const entry=readFileSync(new URL('../../../web/classes-data/preview.js',import.meta.url),'utf8');
test('Classes 2 loads shared Classes presentation without legacy portal bootstrap',()=>{
  for(const file of ['cloud-portal.css','classes-workspace.css','teaching-library.css','lifecycle-ui.css','media-sync.css','video-interface.css','student-workspace.css'])assert.ok(html.includes(file));
  assert.match(html,/class="cloud-portal cloud-classes-mode classes2-preview"/);
  assert.match(html,/id="class-organizer"/);
  assert.match(html,/id="teaching-classes"/);
  assert.doesNotMatch(html,/src="[^"]*cloud-portal\.js/);
  assert.match(entry,/createClassOrganizer/);
  assert.match(entry,/renderBrowserRows/);
  assert.match(entry,/createSliderPeriod/);
});
test('Experimental entry only uses the isolated transport and adapter for writes',()=>{
  assert.doesNotMatch(entry,/\bfetch\s*\(/);
  assert.match(entry,/await adapter\.edit\(value\)/);
  assert.match(entry,/adapter\.save\(\)/);
  assert.match(entry,/writes=status\.writes_available===true/);
  assert.match(entry,/Unsupported Classes 2 operation/);
});

test('Classes2 activates the exact shared Classes CSS scope and control hooks',()=>{
  const original=readFileSync(new URL('../../../web/cloud-portal.html',import.meta.url),'utf8');
  const portal=readFileSync(new URL('../../../web/cloud-portal.js',import.meta.url),'utf8');
  const styles=s=>[...s.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map(m=>m[1].replace(/^\.\//,'/'));
  assert.deepEqual(styles(html).filter(p=>p!=='/classes2.css'),styles(original));
  assert.match(portal,/classList\.add\('cloud-classes-mode'\)/);
  assert.match(html,/<body class="[^"]*\bcloud-classes-mode\b/);
  assert.match(entry,/browser-status-target/);
  assert.match(entry,/dataset\.publicationState/);
  assert.match(entry,/['"]chevron['"]/);
  const css=readFileSync(new URL('../../../web/classes2.css',import.meta.url),'utf8');
  assert.doesNotMatch(css,/\.classes-toolbar\s*\{/);
});

test('Classes2 retains the rename pencil on expanded rows and restores controls after a server action',()=>{
  const css=readFileSync(new URL('../../../web/classes2.css',import.meta.url),'utf8');
  assert.match(css,/body\.cloud-classes-mode\.classes2-preview \.browser-expanded-row \.rename-trigger\{display:inline-flex/);
  assert.match(entry,/finally\{busy=false;savingWorkspace=false;renderControls\(\);renderRows\(\);\}/);
  assert.match(entry,/writes&&latest\?\.editable&&!busy&&!comparison/);
  assert.match(entry,/'rename-trigger',!enabled/);
});
