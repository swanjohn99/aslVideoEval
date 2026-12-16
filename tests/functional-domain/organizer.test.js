import test from 'node:test';
import assert from 'node:assert/strict';
import {organizerSelection, organizedClasses} from '../../web/class-organization.js';

const labels = [{id: 'art'}];
test('organizer restores role defaults, legacy tabs and explicit selections independently', () => {
  for (const [view, value, statuses, tagIds] of [
    ['teaching', null, ['draft', 'published'], []],
    ['participating', {tab: 'draft'}, ['published'], []],
    ['teaching', {tab: 'current'}, ['published'], []],
    ['participating', {tab: 'inactive'}, ['inactive'], []],
    ['teaching', {tab: 'label:art'}, [], ['art']],
    ['teaching', {tab: 'label:art', tagIds: []}, [], []],
    ['participating', {tab: 'label:art', statuses: ['draft', 'published', 'published']}, ['published'], ['art']],
    ['teaching', {statuses: [], tagIds: ['lost', 'art', 'art']}, [], ['art']],
  ]) {
    const selection = organizerSelection(value, labels, view);
    assert.deepEqual(selection.statuses, statuses);
    assert.deepEqual(selection.tagIds, tagIds);
  }
});

test('inactive range honors inclusive dates, favorites and per-level sorting', () => {
  const value = {
    statuses: ['inactive'], favoritesOnly: true, tagsExpanded: true,
    range: 'custom', from: '2024-02-29', to: '2024-02-29',
    sort: {classes: {key: 'date', direction: 'desc'}, units: {key: 'bad'}},
  };
  const selection = organizerSelection(value, labels, 'participating');
  assert.deepEqual(selection, {...value, tagIds: [], sort: {
    classes: value.sort.classes, units: {key: 'default', direction: 'asc'}, content: {key: 'default', direction: 'asc'},
  }});
  const course = {id: 'art', inactive: true, schedule_timezone: 'UTC', ends_at: Date.parse('2024-03-01T00:00Z')};
  const later = {...course, id: 'later', ends_at: course.ends_at + 86400000};
  assert.deepEqual(organizedClasses([course, later, {...course, id: 'other'}], selection, [], 0, ['art', 'later']), [course]);
  for (const patch of [{from: '2024-03-01'}, {to: '2024-02-30'}, {range: 'all'}]) {
    const {range, from, to} = organizerSelection({...value, ...patch}, labels, 'participating');
    assert.deepEqual({range, from, to}, {range: 'all', from: '', to: ''});
  }
});
