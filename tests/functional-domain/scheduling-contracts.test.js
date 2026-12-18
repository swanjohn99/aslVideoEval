import test from 'node:test';
import assert from 'node:assert/strict';
import {
  nextScheduleBoundary, participationWindow, scheduleConstraints,
  scheduleStatus, validateScheduleHierarchy
} from '../../shared/classes-data/scheduling.js';

test('the next refresh skips invalid, current and past instants', () => {
  assert.equal(nextScheduleBoundary([Infinity, 15, 10, NaN, 8, 12, 12], 10), 12);
  assert.equal(nextScheduleBoundary([null, -1, 10, Infinity], 10), null);
});

test('a New York spring deadline stays at local midnight through grace', () => {
  const start = Date.parse('2025-03-08T05:00Z');
  const due = Date.parse('2025-03-09T05:00Z');
  const cutoff = Date.parse('2025-03-10T04:00Z');
  const course = {timezone: 'America/New_York', starts_at: start};
  const unit = {ends_at: due};
  const item = {type: 'assignment', grace_days: 1};
  const window = participationWindow(course, unit, item);
  assert.deepEqual(window, {start, end: due, cutoff});
  for (const [now, expected] of [
    [start - 1, 'upcoming'], [start, 'open'], [due - 1, 'open'],
    [due, 'late'], [cutoff - 1, 'late'], [cutoff, 'closed']
  ]) {
    assert.equal(scheduleStatus({...window, due: window.end}, now), expected);
  }
});

test('invalid external assignment dates identify the child and parent without rewriting either', () => {
  for (const patch of [{due_at: 'tomorrow'}, {starts_at: 8.65e15}, {grace_days: 0.5}]) {
    const item = {type: 'assignment', id: 'a', ...patch};
    const course = {units: [{id: 'u', items: [item]}]};
    const before = structuredClone(course);
    assert.throws(() => validateScheduleHierarchy(course), {
      code: 'INVALID_SCHEDULE', details: {entity_ids: ['a', 'u']}
    });
    assert.deepEqual(course, before);
  }
});

test('replacement assignments constrain the parent by academic dates even with later closure', () => {
  const start = Date.parse('2025-01-01T14:00Z');
  const end = Date.parse('2025-01-04T00:00Z');
  const item = {type: 'assignment', id: 'a', starts_at: start, ends_at: end, closes_at: end + 86400000};
  const unit = {id: 'u', content_items: [{id: 'previous', replacement_children: [item]}]};
  const course = {units: [unit], starts_at: start};
  const constraints = scheduleConstraints({kind: 'unit', item: unit, course, now: 0});
  assert.equal(constraints.allowed(end, 'end', start), true);
  assert.deepEqual(constraints.violations(end - 1, 'end', start).map(v => v.id), ['a']);
  assert.equal(constraints.allowed(start + 1, 'start', end), false);
  const child = scheduleConstraints({kind: 'assignment', item, course, now: 0});
  assert.equal(child.inherited('start'), start);
  assert.equal(child.startForDate('2025-01-01'), start);
  assert.equal(child.inherited('end'), null);
});
