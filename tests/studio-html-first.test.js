import test from 'node:test';
import assert from 'node:assert/strict';
import {studioAssignmentDeadline,studioMultiVersionGroups} from '../web/studio-assignment-deadline.js';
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

test('Studio deadline uses the projected due date, class timezone and calendar-day grace across DST',()=>{
  const due=Date.parse('2027-03-13T22:00:00Z');
  const cutoff=Date.parse('2027-03-14T21:00:00Z');
  const item={ends_at:due,closes_at:cutoff,grace_days:1,schedule_timezone:'America/New_York'};
  const deadline=studioAssignmentDeadline(item,'UTC',due);
  assert.match(deadline.label,/Mar 13, 2027, 5:00 PM EST · \+1 day grace/);
  assert.match(deadline.tooltip,/Final submission date: Mar 14, 2027, 5:00 PM EDT/);
  assert.equal(deadline.closed,false);
  assert.equal(studioAssignmentDeadline(item,'UTC',cutoff).closed,true);
  assert.match(studioAssignmentDeadline({...item,closes_at:due},'UTC',due).tooltip,/Submissions close early:/);
  assert.doesNotMatch(studioAssignmentDeadline({...item,grace_days:0,closes_at:due},'UTC',due-1).label,/grace/);
  assert.equal(studioAssignmentDeadline({ends_at:null,grace_days:3}),null);
});
test('ordinary and singleton replacement assignments do not repeat their titles in group headings',()=>{
  assert.deepEqual([...studioMultiVersionGroups([
    {groupId:'a',assignmentId:'a'},{groupId:'a',assignmentId:'a'},
    {groupId:'b',assignmentId:'b2'},
    {groupId:'c',assignmentId:'c'},{groupId:'c',assignmentId:'c2'}
  ])],['c']);
  assert.match(html,/class="teacher-content-deadline" hidden/);
  assert.match(app,/compact&&!multiVersionGroups.has\(groupId\)/);
});

test('Studio midnight due label uses inclusive date and tooltip preserves actual cutoff',()=>{
  const due=Date.UTC(2027,0,11,5),item={ends_at:due,closes_at:due,grace_days:0,schedule_timezone:'America/New_York',closed:true};
  const d=studioAssignmentDeadline(item,'UTC',due-1);
  assert.match(d.label,/Due Jan 10, 2027 \(end of day\)/);
  assert.match(d.tooltip,/Exact scheduled cutoff: Jan 11, 2027, 12:00 AM EST/);
  assert.equal(d.closed,false);
});
