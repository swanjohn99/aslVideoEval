import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveClassesAuthoringSource} from '../../web/classes-data/classes-authoring-source.js';

const message = 'RED-GREEN: resolveClassesAuthoringSource must allow readOnly: true without editable: true';

test('Read-only Classes source resolves without editable flag', () => {
  const course = {
    id: 'c-ro',
    title: 'ASL 1',
    read_only: true,
    units: [{
      id: 'u-ro',
      title: 'Unit 1',
      content_items: [{id: 'a-ro', type: 'assignment', title: 'Intro'}]
    }]
  };
  let resolved;
  try {
    resolved = resolveClassesAuthoringSource(
      {
        accountId: 'teacher-1',
        editable: false,
        readOnly: true,
        dashboard: {classes_teaching: [course]},
        classStates: {'c-ro': {conflict: true}}
      },
      {accountId: 'teacher-1', kind: 'assignment', classId: 'c-ro', unitId: 'u-ro', itemId: 'a-ro'}
    );
  } catch (error) {
    assert.fail(`${message}\n${error.message}`);
  }
  assert.equal(resolved.readOnly, true, message);
  assert.equal(resolved.item.id, 'a-ro', message);
});
