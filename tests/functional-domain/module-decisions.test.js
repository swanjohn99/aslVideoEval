import test from 'node:test';
import assert from 'node:assert/strict';
import {participationWindow, scheduleStatus} from '../../shared/classes-data/scheduling.js';
import {organizedClasses, organizerSelection, sortBrowserItems} from '../../web/class-organization.js';

test('manual closure can shorten but cannot extend a scheduled assignment', () => {
  for (const stored of [15, 30]) {
    const item = {type: 'assignment', close_origin: 'manual_close', closes_at: stored};
    const {start, end, cutoff} = participationWindow({starts_at: 10}, {ends_at: 20}, item);
    assert.equal(cutoff, Math.min(stored, 20));
    const bounds = {start, due: end, cutoff};
    assert.equal(scheduleStatus(bounds, start - 1), 'upcoming');
    assert.equal(scheduleStatus(bounds, start), 'open');
    assert.equal(scheduleStatus(bounds, cutoff - 1), 'open');
    assert.equal(scheduleStatus(bounds, cutoff), 'closed');
  }
});

test('participating filters reject draft state and intersect favorites with tag membership', () => {
  const selection = organizerSelection({
    statuses: ['draft', 'published'], tagIds: ['art'], favoritesOnly: true
  }, [{id: 'art'}], 'participating');
  assert.deepEqual(selection.statuses, ['published']);
  const courses = ['a', 'b', 'c', 'd'].map(id => ({id, publication_state: 'published'}));
  courses[3].deleted_at = 1;
  const memberships = ['a', 'b', 'd'].map(id => ({class_id: id, label_id: 'art'}));
  assert.deepEqual(organizedClasses(courses, selection, memberships, 0, ['b', 'c', 'd']), [courses[1]]);
});

test('descending date sort preserves ties and keeps missing dates last without mutating input', () => {
  const rows = [{id:'u'}, {id:'z', ends_at:2}, {id:'a', ends_at:2}, {id:'b', ends_at:4}];
  const sorted = sortBrowserItems(rows, {key:'date', direction:'desc'});
  assert.deepEqual(sorted.map(row => row.id), ['b', 'z', 'a', 'u']);
  assert.deepEqual(rows.map(row => row.id), ['u', 'z', 'a', 'b']);
});
