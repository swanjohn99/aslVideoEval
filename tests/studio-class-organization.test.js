import test from 'node:test';
import assert from 'node:assert/strict';
import {studioYears,studioOrganizerSelection,studioOrganizedClasses} from '../web/class-organization.js';
const now=Date.parse('2026-12-01T00:00:00Z');
const course=(id,end=null,extra={})=>({id,publication_state:'published',schedule_timezone:'UTC',ends_at:end,...extra});
const classes=[course('current'),course('draft',null,{publication_state:'draft'}),course('2026-a',Date.parse('2026-06-01T12:00:00Z')),course('2026-b',Date.parse('2026-06-02T12:00:00Z')),course('2024',Date.parse('2024-06-01T12:00:00Z'))];
const labels=[{id:'a'},{id:'b'}];
const memberships=[{class_id:'2026-a',label_id:'a'},{class_id:'2026-a',label_id:'b'},{class_id:'2026-b',label_id:'a'},{class_id:'2024',label_id:'b'}];
const ids=value=>studioOrganizedClasses(classes,studioOrganizerSelection(value,labels,classes,now),memberships,now,['2026-a']).map(c=>c.id);
test('Studio year shortcuts are actual end years, newest first',()=>{
  assert.deepEqual(studioYears(classes,now),['2026','2024']);
  assert.deepEqual(ids({inactive:true}),['2026-a','2026-b']);
  assert.deepEqual(ids({inactive:true,year:'2024'}),['2024']);
  assert.deepEqual(ids({inactive:true,year:'2025'}),['2026-a','2026-b']);
  assert.deepEqual(ids({}),['current','draft']);
});
test('Studio combines all selected tags, year and favorites',()=>{
  assert.deepEqual(ids({inactive:true,tagIds:['a','b']}),['2026-a']);
  assert.deepEqual(ids({inactive:true,tagIds:['a'],favoritesOnly:true}),['2026-a']);
  assert.deepEqual(ids({inactive:true,year:'2024',favoritesOnly:true}),[]);
});
test('deleted and archived classes are not navigable',()=>{
  const rows=[course('deleted',null,{deleted_at:now}),course('archive',null,{archived_at:now})];
  assert.deepEqual(studioOrganizedClasses(rows,studioOrganizerSelection(null,[],rows,now),[],now),[]);
});
