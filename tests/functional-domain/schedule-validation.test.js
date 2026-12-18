import test from 'node:test';
import assert from 'node:assert/strict';
import {validateScheduleHierarchy, refreshAssignmentCutoffs} from '../../shared/classes-data/scheduling.js';

test('assignments without grace or timezone default to their exact due instant', () => {
  const item = {type:'assignment', id:'new', ends_at:100};
  const course = {units:[{items:[item]}]};
  assert.equal(validateScheduleHierarchy(course), course);
  refreshAssignmentCutoffs(course, {units:[{}]});
  assert.equal(item.closes_at, 100);
  assert.equal(item.close_origin, 'scheduled');
});

test('grace beyond the calendar limit reports the offending assignment without partial writes', () => {
  const item = {type:'assignment', id:'overflow', ends_at:8640000000000000, grace_days:1};
  const course = {units:[{id:'parent', items:[item]}]};
  const initial = structuredClone(course);
  assert.throws(() => validateScheduleHierarchy(course), {
    code:'INVALID_SCHEDULE', details:{entity_ids:['overflow','parent']},
    message:/Final submission date is outside/
  });
  assert.deepEqual(course, initial);
});
