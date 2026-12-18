import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classStartDate, classEndDate, teacherGraceWarnings, teacherClassBoundary,
  nextSort, sortBrowserItems, relevantClassYears, nearestClassYear, orderClassesByEnd,
  openAssignmentCount
} from '../../web/class-organization.js';

test('teacher warning expires with the last published grace window', () => {
  const published = {publication_state: 'published'};
  const item = {...published, id:'a', type:'assignment', ends_at:100, grace_days:1};
  const cutoff = 86400100;
  const course = {...published, ends_at:100, units:[{...published, id:'u', items:[item]}]};
  assert.equal(teacherClassBoundary([course], 99), 100);
  assert.deepEqual(teacherGraceWarnings(course, 100), [{unitId:'u', itemId:'a', cutoff}]);
  assert.equal(teacherClassBoundary([course], 100), cutoff);
  assert.equal(teacherClassBoundary([course], cutoff), null);
  for (const patch of [{read_only:true}, {archived_at:1}, {inactive:true}, {student_organization:{}}]) {
    assert.deepEqual(teacherGraceWarnings({...course, ...patch}, 100), []);
  }
});

test('year navigation uses inclusive end dates and omits deleted and single-year choices', () => {
  const course = {inactive:true, starts_at:Date.parse('2024-01-01T01:00Z'),
    ends_at:Date.parse('2025-01-01T05:00Z'), schedule_timezone:'America/New_York'};
  assert.equal(classStartDate(course), '2023-12-31');
  assert.equal(classEndDate(course), '2024-12-31');
  const old = {...course, ends_at:Date.parse('2022-08-20T04:00Z')};
  assert.deepEqual(relevantClassYears([course, {...old, deleted_at:1}], 0), []);
  const years = relevantClassYears([old, course], 0);
  assert.deepEqual(years, ['2024','2022']);
  assert.equal(nearestClassYear('2023', years), '2024');
  assert.equal(nearestClassYear('2021', years), '2022');
  assert.equal(nearestClassYear('2021', []), null);
  assert.deepEqual(orderClassesByEnd([old, course]), [course, old]);
  assert.deepEqual(orderClassesByEnd([course, old], 'asc'), [old, course]);
});

test('sort cycles back to original order and switches levels independently', () => {
  const rows = [{name:'Z', publication_state:'draft'}, {name:'A', publication_state:'published'}];
  const asc = nextSort(null, 'name');
  const desc = nextSort(asc, 'name');
  const reset = nextSort(desc, 'name');
  assert.deepEqual(sortBrowserItems(rows, asc), [...rows].reverse());
  assert.deepEqual(sortBrowserItems(rows, desc), rows);
  assert.deepEqual(reset, {key:'default', direction:'asc'});
  assert.deepEqual(sortBrowserItems(rows, reset), rows);
  assert.deepEqual(sortBrowserItems(rows, nextSort(desc, 'status')), rows);
});

test('open assignment count respects publication, deletion, projection and exact bounds', () => {
  const published = {publication_state:'published'};
  const item = {...published, release_at:10, closes_at:20};
  const unit = {...published, assignments:[item, {...item, deleted_at:1}, {...item, publication_state:'draft'}]};
  const course = {...published, units:[unit, {...unit, deleted_at:1}]};
  assert.deepEqual([9, 10, 19, 20].map(now => openAssignmentCount(course, now)), [0,1,1,0]);
  assert.equal(openAssignmentCount({...course, deleted_at:1}, 10), 0);
  assert.equal(openAssignmentCount({student_organization:{open_assignment_count:7}}, 10), 7);
});
