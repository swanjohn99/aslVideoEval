import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const html=readFileSync(new URL('../../../web/classes2.html',import.meta.url),'utf8');
const entry=readFileSync(new URL('../../../web/classes-data/preview.js',import.meta.url),'utf8');
test('Classes 2 loads shared Classes presentation without legacy portal bootstrap',()=>{
  for(const file of ['cloud-portal.css','classes-workspace.css','teaching-library.css','lifecycle-ui.css','schedule-slider.css'])assert.ok(html.includes(file));
  assert.match(html,/class="cloud-portal classes2-preview"/);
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
