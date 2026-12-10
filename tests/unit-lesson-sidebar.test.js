import test from 'node:test';
import assert from 'node:assert/strict';
import {unitTeachingEntries,adjacentUnitEntry} from '../web/unit-lesson-sidebar.js';
import {projectStudentStudioData,projectTeacherStudioData,findTeacherStudioDraftTarget} from '../web/classes-data/student-studio-projection.js';

const classes=[{id:'c1',name:'ASL 1',units:[{id:'u1',title:'First'},{id:'u2',title:'Second'}]},
  {id:'c2',name:'ASL 2',units:[{id:'u3',title:'Third'}]}];
const lesson=(id,unit_id,position,content={})=>({id,unit_id,class_id:unit_id==='u3'?'c2':'c1',
  position,title:id,...content});
const order=entries=>entries.map(entry=>entry.type+':'+entry.item.id);

test('text-only and video lessons remain ordered together within their parent unit',()=>{
  const entries=unitTeachingEntries({classes,lessons:[
    lesson('four','u2',1,{description:[{type:'text',text:'Lesson'}]}),
    lesson('third','u1',2,{asset_id:'asset3'}),
    lesson('second','u1',1,{description:[{type:'img',src:'data:image/jpeg;base64,QQ=='}]}),
    lesson('first','u1',0,{asset_id:'asset1'}),
    lesson('fifth','u3',0,{asset_id:'asset5'})]});
  assert.deepEqual(order(entries),['lesson:first','lesson:second','lesson:third','lesson:four','lesson:fifth']);
  assert.deepEqual(adjacentUnitEntry(entries,'first',1)?.item.id,'second');
  assert.deepEqual(adjacentUnitEntry(entries,'second',1)?.item.id,'third');
  assert.equal(adjacentUnitEntry(entries,'third',1),null);
});

test('legacy unit discussion tiles are ignored',()=>{
  const entries=unitTeachingEntries({classes,
    lessons:[lesson('text','u1',0,{description:[{type:'text',text:'Read'}]}),
      lesson('video','u2',0,{asset_id:'a'})],
    unitVideos:[{id:'older',unit_id:'u1',created_at:10},{id:'newer',unit_id:'u1',created_at:20}]});
  assert.deepEqual(order(entries),['lesson:text','lesson:video']);
});

test('sidebar includes empty, comment-only, and isolated draft lessons in projected order',()=>{
  const entries=unitTeachingEntries({classes,lessons:[
    lesson('empty','u1',0,{publication_state:'published'}),
    lesson('comment-only','u1',1,{comments:[{id:'instruction',body:'Read'}]}),
    lesson('draft','u1',2,{publication_state:'draft'}),
    null
  ]});
  assert.deepEqual(order(entries),['lesson:empty','lesson:comment-only','lesson:draft']);
  assert.equal(adjacentUnitEntry(entries,'empty',1)?.item.id,'comment-only');
});

test('teacher and student Studio apply identical publication filters to empty lessons and assignments',()=>{
  const items=(state,start,end,suffix)=>['lesson','assignment'].map(type=>({
    id:type+suffix,type,title:type+suffix,publication_state:state,starts_at:start,ends_at:end,comments:[]
  }));
  const course={id:'c',title:'Class',publication_state:'published',starts_at:null,ends_at:null,units:[
    {id:'u',title:'Unit',publication_state:'published',items:[
      ...items('published',null,null,'-current'),
      ...items('published',5000,null,'-future'),
      ...items('published',1000,2000,'-past'),
      ...items('draft',null,null,'-draft')
    ]},
    {id:'hidden',title:'Draft unit',publication_state:'draft',items:items('published',null,null,'-hidden')}
  ]};
  const draftCourse={...course,id:'draft-c',publication_state:'draft',units:[{id:'draft-u',title:'Hidden',publication_state:'published',items:items('published',null,null,'-draft-parent')}]};
  for(const [project,classKey] of [[projectStudentStudioData,'classes_participating'],[projectTeacherStudioData,'classes_teaching']]){
    const data=project([course,draftCourse],[],3000);
    assert.deepEqual(data[classKey].map(c=>c.id),['c']);
    assert.deepEqual(data[classKey][0].units.map(u=>u.id),['u']);
    const entries=unitTeachingEntries({classes:data[classKey],lessons:data.unit_lessons});
    assert.deepEqual(entries.map(e=>e.item.id),['lesson-current','lesson-future','lesson-past']);
    assert.deepEqual(data.assignments.map(a=>a.id),['assignment-current','assignment-future','assignment-past']);
    assert.deepEqual(entries.map(e=>e.item.can_participate),[true,false,false]);
    assert.deepEqual(data.assignments.map(a=>a.can_submit),[true,false,false]);
  }
  const target=findTeacherStudioDraftTarget([course],[],{classId:'c',unitId:'u',lessonId:'lesson-draft'},3000);
  assert.equal(target?.isDraft,true);
  assert.equal(unitTeachingEntries({classes:[target.course],lessons:[target.item]})[0].item.id,'lesson-draft');
});
