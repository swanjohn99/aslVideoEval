import test from 'node:test';
import assert from 'node:assert/strict';
import {studioReleaseFilter} from '../web/studio-publication.js';
const published={publication_state:'published'};
const assignment=id=>({id,...published,release_at:1,released:true});
const lesson=id=>({id,...published});
const unit=(id,extra={})=>({id,...published,assignments:[assignment(id+'-a')],lessons:[lesson(id+'-l')],...extra});
const course=(id,units,extra={})=>({id,...published,units,...extra});
test('Studio excludes draft classes, units and items without changing descendant publication or source data',()=>{
  const kept=unit('kept',{breadcrumb_hidden:1,assignments:[assignment('a'),{...assignment('draft-a'),publication_state:'draft'}],lessons:[lesson('l'),{...lesson('draft-l'),publication_state:'draft'}]});
  const data={content_lifecycle_active:true,classes_teaching:[course('draft-c',[unit('child')],{publication_state:'draft'}),course('c',[unit('draft-u',{publication_state:'draft'}),kept],{breadcrumb_hidden:1})],classes_participating:[course('student',[])]};
  const filtered=studioReleaseFilter(data);
  assert.deepEqual(filtered.classes_teaching.map(c=>c.id),['c']);
  assert.deepEqual(filtered.classes_teaching[0].units.map(u=>u.id),['kept']);
  assert.deepEqual(filtered.classes_teaching[0].units[0].assignments.map(a=>a.id),['a']);
  assert.deepEqual(filtered.classes_teaching[0].units[0].lessons.map(l=>l.id),['l']);
  assert.equal(data.classes_teaching[0].units[0].publication_state,'published');
  assert.equal(filtered.classes_participating,data.classes_participating);
  data.classes_teaching[0].publication_state='published';
  assert.equal(studioReleaseFilter(data).classes_teaching[0].units[0].lessons[0].id,'child-l');
});
test('legacy unreleased assignments remain excluded and closed published content stays available',()=>{
  const data={content_lifecycle_active:true,classes_teaching:[course('c',[unit('u',{assignments:[{...assignment('closed'),closes_at:1},{...assignment('unreleased'),release_at:null}]})],{ends_at:1})]};
  assert.deepEqual(studioReleaseFilter(data).classes_teaching[0].units[0].assignments.map(a=>a.id),['closed']);
});
