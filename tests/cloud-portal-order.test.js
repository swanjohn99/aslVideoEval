import test from 'node:test';
import assert from 'node:assert/strict';
import {orderClassesNewestFirst} from '../web/cloud-portal-order.js';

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
