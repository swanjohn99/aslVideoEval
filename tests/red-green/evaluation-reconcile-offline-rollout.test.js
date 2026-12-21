import test from 'node:test';
import assert from 'node:assert/strict';

test('reconcileEvaluationTeacherUpdate handles accepted assignment updates and removals safely while preloadAuthoringModules stays side-effect-free', async () => {
  let reconcileMod;
  try {
    reconcileMod = await import('../../web/classes-data/evaluation-reconcile.js');
  } catch {
    reconcileMod = null;
  }
  const authoringMod = await import('../../web/studio-authoring.js');

  assert.equal(
    typeof reconcileMod?.reconcileEvaluationTeacherUpdate === 'function' &&
    typeof authoringMod?.preloadAuthoringModules === 'function' &&
    typeof authoringMod?.scheduleAuthoringPreload === 'function',
    true,
    'RED-GREEN: web/classes-data/evaluation-reconcile.js and preloadAuthoringModules must exist and reconcile Evaluation updates safely'
  );

  const teacherData = {
    classes_teaching: [
      {
        id: 'class-1',
        title: 'ASL 101',
        units: [
          {
            id: 'unit-1',
            title: 'Unit 1',
            lessons: [],
            assignments: [
              {
                id: 'assign-1',
                class_id: 'class-1',
                unit_id: 'unit-1',
                title: 'Updated Assignment',
                video_asset_id: 'asset-2',
                description_rich: [{type: 'p', children: [{type: 'text', text: 'Updated prompt'}]}],
                comments: [{id: 'c1', body: 'Updated instruction', status: 'published'}],
                class_blobs: true
              }
            ]
          }
        ]
      }
    ],
    unit_lessons: [],
    assignments: [
      {id: 'assign-1', class_id: 'class-1', unit_id: 'unit-1', title: 'Updated Assignment'}
    ],
    videos: []
  };

  const assignmentUpdate = reconcileMod.reconcileEvaluationTeacherUpdate({
    teacherData,
    current: {
      studioKind: 'assignments',
      classId: 'class-1',
      assignmentId: 'assign-1',
      hasDiscussion: true,
      busy: true
    }
  });
  assert.equal(assignmentUpdate.action, 'update-in-place');
  assert.equal(assignmentUpdate.entry.id, 'assign-1');
  assert.equal(assignmentUpdate.entry.is_assignment, true);
  assert.equal(assignmentUpdate.entry.asset_id, 'asset-2');
  assert.equal(assignmentUpdate.entry.comments[0].body, 'Updated instruction');

  const busyRemoval = reconcileMod.reconcileEvaluationTeacherUpdate({
    teacherData: {classes_teaching: [], unit_lessons: [], assignments: [], videos: []},
    current: {
      studioKind: 'assignments',
      classId: 'class-1',
      assignmentId: 'assign-1',
      hasDiscussion: true,
      busy: true
    }
  });
  assert.equal(busyRemoval.action, 'defer-removed');
  assert.match(busyRemoval.notice, /removed|unpublished/i);

  const idleRemoval = reconcileMod.reconcileEvaluationTeacherUpdate({
    teacherData: {classes_teaching: [], unit_lessons: [], assignments: [], videos: []},
    current: {
      studioKind: 'assignments',
      classId: 'class-1',
      assignmentId: 'assign-1',
      hasDiscussion: true,
      busy: false
    }
  });
  assert.equal(idleRemoval.action, 'clear-removed');
  assert.equal(idleRemoval.fallbackContext.classId, null);

  let scheduled = 0;
  authoringMod.scheduleAuthoringPreload({
    enabled: false,
    preload: () => { scheduled += 1; return Promise.resolve(); }
  });
  assert.equal(scheduled, 0);
});
