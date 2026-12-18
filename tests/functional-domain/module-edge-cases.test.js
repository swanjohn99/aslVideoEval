import test from 'node:test';
import assert from 'node:assert/strict';
import {
  initializePublishedStart, rebaseFutureSchedules, scheduleConstraints,
  scheduledFinalSubmission, refreshAssignmentCutoffs
} from '../../shared/classes-data/scheduling.js';
import {
  classFilterStatus, classStartDate, orderClassesByEnd, sortBrowserItems, teacherClassBoundary,
  openAssignmentCount, organizedClasses, organizerSelection
} from '../../web/class-organization.js';

test('publish rollback restores origin and preserves unexpected errors', () => {
  const node = {starts_at:null, ends_at:1, start_origin:'manual'};
  initializePublishedStart(node, node, 2);
  assert.deepEqual(node, {starts_at:null, ends_at:1, start_origin:'manual'});
  const failure = new Error('Cannot read schedule');
  assert.throws(() => initializePublishedStart({get timezone(){throw failure;}}, node, 0), error => error === failure);
  assert.equal(node.start_origin, 'manual');
  assert.equal(node.starts_at, null);
  assert.throws(() => scheduledFinalSubmission(10, -1), RangeError);
  assert.throws(() => scheduledFinalSubmission(Infinity), RangeError);
});

test('class constraints use future local wall time but retain manual ends and deduplicate replacements', () => {
  const starts_at = Date.parse('2025-07-01T12:00Z');
  const ends_at = Date.parse('2025-07-02T12:00Z');
  const lesson = {starts_at, ends_at, end_origin:'manual_close'};
  const unit = {items:[lesson, lesson]};
  const course = {units:[unit]};
  const options = {kind:'class', item:course, course, originalTimezone:'UTC', timezone:'America/New_York', now:0};
  const limits = scheduleConstraints(options);
  assert.equal(limits.childStart.value, starts_at + 4*3600000);
  assert.equal(limits.childEnd.value, ends_at);
  assert.deepEqual(limits.violations(null, 'start', null), []);
  assert.equal(limits.startForDate('2025-07-01'), Date.parse('2025-07-01T04:00Z'));
  rebaseFutureSchedules(course, 'UTC', 'UTC', 0);
  assert.equal(lesson.starts_at, starts_at);
  unit.items.pop();
  rebaseFutureSchedules(course, 'UTC', 'America/New_York', 0);
  assert.equal(lesson.starts_at, limits.childStart.value);
  assert.equal(lesson.ends_at, ends_at);
  refreshAssignmentCutoffs({});
  refreshAssignmentCutoffs({units:[{}]});
});

test('role status, stable null dates and deterministic class ties remain distinct', () => {
  const student = active => ({student_organization:{active, open_assignment_count:0}});
  assert.equal(classFilterStatus(student(true)), 'published');
  assert.equal(classFilterStatus(student(false)), 'inactive');
  assert.equal(classStartDate({}), '');
  const draft = {id:'a', publication_state:'draft'};
  const other = {id:'b', publication_state:'published'};
  const rows = [other, draft];
  assert.deepEqual(orderClassesByEnd(rows), [draft, other]);
  assert.deepEqual(sortBrowserItems(rows, {key:'date',direction:'asc'}), rows);
  assert.deepEqual(sortBrowserItems([draft, {ends_at:2}, other], {key:'date',direction:'asc'}), [{ends_at:2},draft,other]);
  const active = student(true), past = {...student(false),status:'past'};
  assert.deepEqual(sortBrowserItems([past,active], {key:'status',direction:'asc'}), [active,past]);
  assert.deepEqual(organizedClasses(rows, organizerSelection(null, [], 'participating'), []), [other]);
  assert.equal(teacherClassBoundary([draft]), null);
  assert.equal(openAssignmentCount(other), 0);
  assert.equal(openAssignmentCount({...other, units:[{...other}]}), 0);
});
