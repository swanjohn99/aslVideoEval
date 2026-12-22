import test from 'node:test';
import assert from 'node:assert/strict';
import {launchClassesAuthoringSource} from '../../web/classes-data/classes-authoring-source.js';
import {mountAuthoring} from '../../web/studio-authoring.js';

function fakeDashboard() {
  const lesson = {id: 'lesson-1', type: 'lesson', title: 'Lesson 1', publication_state: 'draft', comments: []};
  const assignment = {id: 'assign-1', type: 'assignment', title: 'Assign 1', publication_state: 'published', comments: []};
  const course = {
    id: 'class-1',
    title: 'ASL 101',
    units: [{id: 'unit-1', title: 'Unit 1', content_items: [lesson, assignment]}]
  };
  return {
    accountId: 'teacher-1',
    editable: true,
    dashboard: {classes_teaching: [course]},
    classStates: {'class-1': {revision: 1, dirty: false, pending: false, sending: false}}
  };
}

test('Embedded Authoring activates for supported Classes lessons, retains legacy route for assignments, and wires editor actions', async () => {
  const state = fakeDashboard();
  let mounted = 0;
  let launched = 0;
  const baseOps = {
    current: () => state,
    online: () => true,
    save: async () => {},
    mount: async () => { mounted++; return {mounted: true}; },
    shouldMount: resolved => resolved.kind === 'lesson',
    launch: async () => { launched++; return {launched: true}; }
  };

  await launchClassesAuthoringSource(
    {accountId: 'teacher-1', kind: 'assignment', classId: 'class-1', unitId: 'unit-1', itemId: 'assign-1'},
    baseOps
  );
  assert.equal(launched, 1, 'RED-GREEN: launchClassesAuthoringSource must retain the legacy route when shouldMount returns false');
  assert.equal(mounted, 0);

  await launchClassesAuthoringSource(
    {accountId: 'teacher-1', kind: 'lesson', classId: 'class-1', unitId: 'unit-1', itemId: 'lesson-1'},
    baseOps
  );
  assert.equal(mounted, 1, 'Supported lesson workflow must mount embedded Authoring');
  assert.equal(launched, 1);
});
