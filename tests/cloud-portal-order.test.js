import test from 'node:test';
import assert from 'node:assert/strict';
import {orderClassesNewestFirst,readClassPeriods,searchTeachingClasses,branchExpanded,setBranchExpanded,findCurrentClassNameMatch} from '../web/cloud-portal-order.js';

test('classes are ordered by creation time, not alphabetically', () => {
  const classes = [
    {id: 'z-old', name: 'Zulu', created_at: 10, units: []},
    {id: 'a-new', name: 'Alpha', created_at: 40, units: []},
    {id: 'm-middle', name: 'Middle', created_at: 20, units: []},
  ];
  assert.deepEqual(orderClassesNewestFirst(classes).map(course => course.id),
    ['a-new', 'm-middle', 'z-old']);
  assert.deepEqual(classes.map(course => course.id), ['z-old', 'a-new', 'm-middle']);
});

test('newly added units and assignments appear first in each class', () => {
  const classes = [{id: 'course', created_at: 100, units: [
    {id: 'unit-old', position: 0, lessons:[
      {id:'lesson-old',position:0},{id:'lesson-new',position:2}
    ], assignments: [
      {id: 'assignment-old', position: 0}, {id: 'assignment-new', position: 2}, {id: 'assignment-middle', position: 1},
    ]},
    {id: 'unit-new', position: 3, assignments: [{id: 'newest', position: 0}]},
    {id: 'unit-middle', position: 1, assignments: []},
  ]}];
  const result = orderClassesNewestFirst(classes);
  assert.deepEqual(result[0].units.map(unit => unit.id), ['unit-new', 'unit-middle', 'unit-old']);
  assert.deepEqual(result[0].units[2].assignments.map(assignment => assignment.id),
    ['assignment-new', 'assignment-middle', 'assignment-old']);
  assert.deepEqual(result[0].units[2].lessons.map(lesson=>lesson.id),['lesson-new','lesson-old']);
  assert.deepEqual(classes[0].units.map(unit => unit.id), ['unit-old', 'unit-new', 'unit-middle']);
  assert.deepEqual(classes[0].units[0].assignments.map(assignment => assignment.id),
    ['assignment-old', 'assignment-new', 'assignment-middle']);
});

test('missing timestamps and equal positions keep a stable order', () => {
  const courses = [
    {id: 'unspecified', units: []},
    {id: 'old', created_at: 10, units: [
      {position: 0, id: 'first', assignments: [{position: 0, id: 'a'}, {position: 0, id: 'b'}]},
      {position: 0, id: 'second', assignments: []},
    ]},
  ];
  const sorted = orderClassesNewestFirst(courses);
  assert.deepEqual(sorted.map(course => course.id), ['old', 'unspecified']);
  assert.deepEqual(sorted[0].units.map(unit => unit.id), ['first', 'second']);
  assert.deepEqual(sorted[0].units[0].assignments.map(assignment => assignment.id), ['a', 'b']);
});

test('the teacher mixed lesson and assignment sequence is preserved', () => {
  const sequence = [
    {kind:'lesson', id:'lesson-first', creation_order:1},
    {kind:'assignment', id:'assignment-second', creation_order:2},
    {kind:'lesson', id:'lesson-third', creation_order:3},
  ];
  const result=orderClassesNewestFirst([{id:'class',created_at:5,units:[{
    id:'unit',position:0,lessons:[{id:'lesson-third',position:3},{id:'lesson-first',position:1}],
    assignments:[{id:'assignment-second',position:2}],content_items:sequence
  }]}]);
  assert.deepEqual(result[0].units[0].content_items,sequence);
  assert.deepEqual(sequence.map(item=>item.id),['lesson-first','assignment-second','lesson-third']);
});


test('class period preferences keep valid saved choices and allow all toggles off', () => {
  assert.deepEqual([...readClassPeriods(null)],['current','future']);
  assert.deepEqual([...readClassPeriods(['past','archived','obsolete'])],['past','archived']);
  assert.deepEqual([...readClassPeriods([])],[]);
  assert.deepEqual([...readClassPeriods(['obsolete'])],['current','future']);
});
test('nested search matches archived content only when archived is selected', () => {
  const courses=[
    {id:'a',name:'Current',status:'current',units:[{id:'u',title:'Week 1',content_items:[{id:'l',title:'Alphabet'}]}]},
    {id:'b',name:'Old',status:'past',archived_at:123,units:[{id:'v',title:'Alphabet',content_items:[{id:'q',title:'Alphabet quiz'}]}]}
  ];
  const active=searchTeachingClasses(courses,new Set(['current','past']),' ALPHABET ');
  assert.deepEqual(active.map(match=>match.course.id),['a']);
  assert.deepEqual([...active[0].units.get('u').items],['l']);
  assert.equal(active[0].count,1);
  const archived=searchTeachingClasses(courses,new Set(['archived']),'alphabet');
  assert.deepEqual(archived.map(match=>match.course.id),['b']);
  assert.equal(archived[0].units.get('v').title,true);
  assert.equal(archived[0].count,2);
  assert.equal(searchTeachingClasses(courses,new Set(),'').length,0);
  assert.deepEqual(courses[0].units[0].content_items,[{id:'l',title:'Alphabet'}]);
});
test('search expansion is temporary and independent ordinary branches survive it', () => {
  const ordinary=new Set(['a','b']),overrides=new Map();
  assert.equal(branchExpanded(ordinary,overrides,'c',true,true),true);
  assert.equal(branchExpanded(ordinary,overrides,'a',true,false),false);
  setBranchExpanded(ordinary,overrides,'c',true,false);
  assert.equal(branchExpanded(ordinary,overrides,'c',true,true),false);
  setBranchExpanded(ordinary,overrides,'d',true,true);
  assert.equal(branchExpanded(ordinary,overrides,'d',true,false),true);
  overrides.clear();
  assert.equal(branchExpanded(ordinary,overrides,'a',false,false),true);
  assert.equal(branchExpanded(ordinary,overrides,'b',false,false),true);
  assert.equal(branchExpanded(ordinary,overrides,'d',false,false),false);
  setBranchExpanded(ordinary,overrides,'a',false,false);
  assert.deepEqual([...ordinary],['b']);
});

test('duplicate class warning matches owned current names ignoring case and outer spaces', () => {
  const course={id:'a',name:'ASL 101',starts_at:50,ends_at:150};
  assert.equal(findCurrentClassNameMatch([course],' asl 101 ',{now:100}),course);
  assert.equal(findCurrentClassNameMatch([course],'ASL 102',{now:100}),undefined);
  assert.equal(findCurrentClassNameMatch([course],'ASL 101',{excludeId:'a',now:100}),undefined);
  const second={...course,id:'b'};
  assert.equal(findCurrentClassNameMatch([course,second],'ASL 101',{excludeId:'a',now:100}),second);
  assert.equal(findCurrentClassNameMatch([{id:'ongoing',name:'ASL 101',starts_at:null,ends_at:null}],'ASL 101',{now:100}).id,'ongoing');
});

test('duplicate class warning excludes future, ended, archived, deleted and lifecycle draft classes', () => {
  const course={id:'a',name:'ASL 101',starts_at:50,ends_at:150,publication_state:'published'};
  for(const overrides of [{starts_at:101},{ends_at:100},{archived_at:99},{deleted_at:99},{publication_state:'draft'}]){
    assert.equal(findCurrentClassNameMatch([{...course,...overrides}],'ASL 101',{now:100,lifecycleActive:true}),undefined);
  }
  assert.equal(findCurrentClassNameMatch([{...course,starts_at:100}],'ASL 101',{now:100,lifecycleActive:true}).id,'a');
  assert.equal(findCurrentClassNameMatch([{...course,publication_state:'draft'}],'ASL 101',{now:100,lifecycleActive:false}).id,'a');
});
