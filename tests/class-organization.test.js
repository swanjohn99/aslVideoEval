import test from 'node:test';
import assert from 'node:assert/strict';
import {organizerSelection,organizedClasses,classFilterStatus,classEndDate,relevantClassYears,nearestClassYear,orderClassesByEnd} from '../web/class-organization.js';
import {matchesTagsAndFavorite,addTagValues} from '../web/collection-tag-model.js';

const now=Date.parse('2026-12-01T17:00:00Z');
const course=(id,props={})=>({id,publication_state:'published',schedule_timezone:'UTC',starts_at:null,ends_at:null,created_at:1,...props});
const courses=[course('draft',{publication_state:'draft'}),course('active'),course('scheduled',{starts_at:now+86400000}),course('recent',{ends_at:Date.parse('2026-09-01T00:00:00Z')}),course('old',{ends_at:Date.parse('2024-03-01T17:00:00Z')}),course('deleted',{deleted_at:now})];
const labels=[{id:'a'},{id:'b'}];
const memberships=[{label_id:'a',class_id:'active'},{label_id:'b',class_id:'active'},{label_id:'b',class_id:'recent'},{label_id:'a',class_id:'old'}];
const favorites=['active','old','recent'];
const result=value=>organizedClasses(courses,organizerSelection(value,labels,'teaching'),memberships,now,favorites).map(c=>c.id);

test('OR within tags and statuses; AND across facets; old range preferences no longer hide classes',()=>{
  assert.deepEqual(result({statuses:['published','inactive'],tagIds:['a','b'],range:'6m'}),['active','recent','old']);
  assert.deepEqual(result({statuses:['draft','published','inactive'],range:'6m'}),['active','draft','scheduled','recent','old']);
  assert.deepEqual(result({statuses:['published','inactive'],tagIds:['a'],range:'6m'}),['active','old']);
  assert.deepEqual(result({statuses:['inactive'],range:'all',favoritesOnly:true}),['recent','old']);
  assert.deepEqual(result({statuses:['published','inactive'],tagIds:['a','b'],range:'all',favoritesOnly:true}),['active','recent','old']);
});
test('All bypasses inactive range; defaults and migration preserve useful selection',()=>{
  assert.deepEqual(result({statuses:[],range:'30d'}),['active','draft','scheduled','recent','old']);
  assert.deepEqual(result(null),['active','draft','scheduled']);
  assert.deepEqual(result({tab:'label:a'}),['active','old']);
  assert.deepEqual(result({tab:'current'}),['active','scheduled']);
  assert.deepEqual(organizerSelection({statuses:['draft','bogus','draft'],tagIds:['a','gone','a'],range:'bogus',from:'2026-02-30'},labels,'teaching'),
    {statuses:['draft'],tagIds:['a'],favoritesOnly:false,range:'all',from:'',to:'',tagsExpanded:false,sort:Object.fromEntries(['classes','units','content'].map(level=>[level,{key:'default',direction:'asc'}]))});
  assert.equal(classFilterStatus(courses[2],now),'published');
  assert.equal(classFilterStatus(courses[3],now),'inactive');
  assert.equal(organizerSelection({range:'custom',from:'2026-12-01',to:'2026-01-01'},labels,'teaching').range,'all');
});
test('end-date ordering ignores creation, treats unscheduled ends as infinity, and reverses finite order',()=>{
  const values=[course('a',{ends_at:100,created_at:999}),course('b',{ends_at:200,created_at:1}),course('open')];
  assert.deepEqual(orderClassesByEnd(values).map(c=>c.id),['open','b','a']);
  assert.deepEqual(orderClassesByEnd(values,'asc').map(c=>c.id),['a','b','open']);
  assert.deepEqual(relevantClassYears(courses,now),['2026','2024']);
  assert.deepEqual(relevantClassYears([courses[3]],now),[]);
  assert.deepEqual(relevantClassYears([],now),[]);
  assert.deepEqual(relevantClassYears(Array.from({length:7},(_,i)=>course('y'+i,{ends_at:Date.parse(`${2026-i}-06-01T17:00:00Z`)})),now),['2026','2025','2024','2023','2022']);
  assert.equal(nearestClassYear('2024',['2026','2022','2023']),'2023');
  assert.equal(nearestClassYear('2024',['','2024','2023']),'2024');
  assert.equal(nearestClassYear('2024',['']),null);
  assert.equal(classEndDate(course('future',{starts_at:now+1})),'');
  assert.deepEqual(result({statuses:['published','inactive'],range:'custom',from:'2026-08-31',to:'2026-08-31'}),['recent']);
});
test('custom dates are inclusive in class timezone and use the effective end, not creation/start',()=>{
  assert.deepEqual(result({statuses:['inactive'],range:'custom',from:'2026-08-31',to:'2026-08-31'}),['recent']);
  assert.deepEqual(result({statuses:['inactive'],range:'custom',from:'2026-09-01',to:'2026-09-01'}),[]);
});
test('shared tag rules support multiple labels, case-insensitive matching, limits and favorites',()=>{
  assert.deepEqual(addTagValues(['ASL'],' asl , University A, Fall 2026'),['ASL','University A','Fall 2026']);
  assert.throws(()=>addTagValues([], 'x'.repeat(61)),/60/);
  assert.throws(()=>addTagValues(Array.from({length:12},(_,i)=>String(i)),'another'),/12/);
  assert.equal(matchesTagsAndFavorite({tags:['ASL','Fall'],favorite:true},{tags:['Other','asl'],favoritesOnly:true}),true);
  assert.equal(matchesTagsAndFavorite({tags:['ASL'],favorite:false},{tags:['ASL'],favoritesOnly:true}),false);
});
