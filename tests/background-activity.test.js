import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {activityRow,activitySummary,mediaActivities,ACTIVITY_TTL} from '../web/background-activity.js';

test('activity reports are account scoped, validated, and contain only display fields',()=>{
  const row=activityRow('owner-a',{id:'compress:1',status:'processing',title:'Image',progress:150,blob:new Blob(['secret'])},42);
  assert.deepEqual(row,{accountId:'owner-a',id:'compress:1',status:'processing',title:'Image',message:'',updatedAt:42,progress:100});
  assert.throws(()=>activityRow('',{id:'x',status:'error'}));
  assert.throws(()=>activityRow('owner-a',{id:'x',status:'invalid'}));
});
test('terminal errors outrank offline waiting and automatic retry is not terminal',()=>{
  const jobs=[{id:'a',status:'failed',stage:'terminal_failure',direction:'upload',durable:true},
    {id:'b',status:'failed',stage:'retry_wait',direction:'upload',durable:true},
    {id:'c',status:'queued',direction:'upload',durable:true}];
  const rows=mediaActivities({jobs},true);
  assert.deepEqual(rows.map(x=>x.status),['error','waiting','waiting']);
  assert.equal(rows[0].retry,'upload');
  assert.equal(rows[1].retry,null);
  assert.equal(activitySummary(rows,true).status,'error');
  assert.equal(mediaActivities({jobs},false)[1].status,'warning');
});
test('comment publication is not successful until the comment is committed',()=>{
  const jobs=[{id:'a',status:'synced',direction:'upload',durable:true,commentPublication:{state:'failed',error:'Not saved'}}];
  const [row]=mediaActivities({jobs},false);
  assert.equal(row.status,'error');assert.equal(row.retry,'comment');
  assert.equal(row.details,'Not saved');
});
test('history expires after 24 hours, discarded jobs remain hidden',()=>{
  const now=ACTIVITY_TTL+500;
  const jobs=[{id:'old',status:'synced',updatedAt:500},{id:'new',status:'synced',updatedAt:501},{id:'discarded',status:'discarded'}];
  assert.deepEqual(mediaActivities({jobs},false,now).map(x=>x.id),['media:new']);
  assert.equal(activitySummary([],true).label,'Offline');
});
test('Studio replaces the standalone settings button and keeps activity outside the workspace',()=>{
  const html=readFileSync(new URL('../web/index.html',import.meta.url),'utf8');
  const app=readFileSync(new URL('../web/app.js',import.meta.url),'utf8');
  assert.doesNotMatch(html,/id="local-storage-settings"/);
  assert.match(html,/id="background-activity"[\s\S]*id="account-menu-host"[\s\S]*<\/header>/);
  assert.match(app,/label:'Settings',onClick:openLocalVideoSettings/);
  assert.match(app,/mountBackgroundActivity/);
});
