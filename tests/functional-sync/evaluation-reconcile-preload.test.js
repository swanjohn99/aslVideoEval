import test from 'node:test';
import assert from 'node:assert/strict';
import {cp, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {realpathSync} from 'node:fs';
import {
  buildEvaluationAssignmentEntry,
  findPublishedAssignmentInClasses,
  reconcileEvaluationTeacherUpdate
} from '../../web/classes-data/evaluation-reconcile.js';
import {
  preloadAuthoringModules,
  scheduleAuthoringPreload
} from '../../web/studio-authoring.js';
import {buildClassesOffline} from '../../scripts/classes-offline-build.mjs';
import {assembleHtmlPages} from '../../scripts/html-partials.mjs';

function sampleTeacherData() {
  return {
    classes_teaching: [
      {
        id: 'class-1',
        title: 'ASL 101',
        units: [
          {
            id: 'unit-1',
            title: 'Unit 1',
            lessons: [{id: 'lesson-1', class_id: 'class-1', unit_id: 'unit-1', title: 'Lesson 1'}],
            assignments: [
              {
                id: 'assign-1',
                class_id: 'class-1',
                unit_id: 'unit-1',
                title: 'Assignment 1',
                video_asset_id: 'vid-1',
                description_rich: [{type: 'p', children: [{type: 'text', text: 'Watch and sign'}]}],
                comments: [{id: 'c1', body: 'Accepted instruction', status: 'published'}]
              }
            ]
          }
        ]
      },
      {
        id: 'class-2',
        title: 'ASL 102',
        units: [{id: 'unit-2', title: 'Unit 2', lessons: [], assignments: []}]
      }
    ],
    unit_lessons: [
      {
        id: 'lesson-1',
        class_id: 'class-1',
        unit_id: 'unit-1',
        title: 'Lesson 1 Updated',
        asset_id: 'vid-lesson-1',
        comments: [{id: 'lc1', body: 'Updated lesson note', status: 'published'}]
      }
    ],
    assignments: [{id: 'assign-1', class_id: 'class-1', unit_id: 'unit-1', title: 'Assignment 1'}],
    videos: []
  };
}

test('reconcileEvaluationTeacherUpdate updates open lessons and assignments in place without disrupting active review', () => {
  const teacherData = sampleTeacherData();

  assert.equal(findPublishedAssignmentInClasses(teacherData.classes_teaching, ''), null);
  assert.equal(findPublishedAssignmentInClasses(teacherData.classes_teaching, 'missing'), null);
  assert.equal(findPublishedAssignmentInClasses(teacherData.classes_teaching, 'assign-1')?.assignment?.id, 'assign-1');

  const normalized = buildEvaluationAssignmentEntry({id: 'a2', asset_id: 'a-vid', description: 'Plain'});
  assert.equal(normalized.asset_id, 'a-vid');
  assert.equal(normalized.description, 'Plain');
  assert.equal(normalized.is_assignment, true);
  assert.equal(normalized.comments_private, true);
  assert.equal(normalized.class_blobs, true);

  const normalizedEmpty = buildEvaluationAssignmentEntry({id: 'a3'});
  assert.equal(normalizedEmpty.asset_id, null);
  assert.deepEqual(normalizedEmpty.description, []);

  const lessonPlan = reconcileEvaluationTeacherUpdate({
    teacherData,
    current: {
      studioKind: 'lessons',
      classId: 'class-1',
      lessonId: 'lesson-1',
      hasDiscussion: true,
      busy: true
    }
  });
  assert.equal(lessonPlan.action, 'update-in-place');
  assert.equal(lessonPlan.kind, 'lesson');
  assert.equal(lessonPlan.entry.title, 'Lesson 1 Updated');
  assert.equal(lessonPlan.context.course.id, 'class-1');
  assert.equal(lessonPlan.context.unit.id, 'unit-1');

  const assignmentPlan = reconcileEvaluationTeacherUpdate({
    teacherData,
    current: {
      studioKind: 'assignments',
      classId: 'class-1',
      assignmentId: 'assign-1',
      hasDiscussion: true,
      busy: true
    }
  });
  assert.equal(assignmentPlan.action, 'update-in-place');
  assert.equal(assignmentPlan.kind, 'assignment');
  assert.equal(assignmentPlan.entry.asset_id, 'vid-1');
  assert.equal(assignmentPlan.entry.comments[0].body, 'Accepted instruction');
  assert.equal(assignmentPlan.context.course.id, 'class-1');
});

test('reconcileEvaluationTeacherUpdate defers removal while busy and clears safely when idle', () => {
  const teacherData = sampleTeacherData();

  // Unpublished/deleted lesson while teacher has unsaved feedback/recording
  const busyLessonRemoval = reconcileEvaluationTeacherUpdate({
    teacherData: {...teacherData, unit_lessons: []},
    current: {
      studioKind: 'lessons',
      classId: 'class-1',
      lessonId: 'lesson-1',
      hasDiscussion: true,
      busy: true
    }
  });
  assert.equal(busyLessonRemoval.action, 'defer-removed');
  assert.match(busyLessonRemoval.notice, /lesson was removed or unpublished/i);

  // Idle lesson removal keeps the still-published class as fallback
  const idleLessonRemoval = reconcileEvaluationTeacherUpdate({
    teacherData: {...teacherData, unit_lessons: []},
    current: {
      studioKind: 'lessons',
      classId: 'class-1',
      lessonId: 'lesson-1',
      hasDiscussion: true,
      busy: false
    }
  });
  assert.equal(idleLessonRemoval.action, 'clear-removed');
  assert.equal(idleLessonRemoval.fallbackContext.classId, 'class-1');
  assert.equal(idleLessonRemoval.fallbackContext.unitId, 'unit-1');

  // Idle assignment removal when entire class-1 is deleted falls back to class-2
  const classRemovedData = {
    ...teacherData,
    classes_teaching: [teacherData.classes_teaching[1]],
    unit_lessons: [],
    assignments: []
  };
  const idleAssignRemoval = reconcileEvaluationTeacherUpdate({
    teacherData: classRemovedData,
    current: {
      studioKind: 'assignments',
      classId: 'class-1',
      assignmentId: 'assign-1',
      hasDiscussion: true,
      busy: false
    }
  });
  assert.equal(idleAssignRemoval.action, 'clear-removed');
  assert.equal(idleAssignRemoval.fallbackContext.classId, 'class-2');
  assert.equal(idleAssignRemoval.fallbackContext.unitId, 'unit-2');

  // Busy assignment removal preserves unsaved work
  const busyAssignRemoval = reconcileEvaluationTeacherUpdate({
    teacherData: classRemovedData,
    current: {
      studioKind: 'assignments',
      classId: 'class-1',
      assignmentId: 'assign-1',
      hasDiscussion: true,
      busy: true
    }
  });
  assert.equal(busyAssignRemoval.action, 'defer-removed');
  assert.match(busyAssignRemoval.notice, /assignment was removed or unpublished/i);

  // No open discussion: class still present -> refresh-list
  const idleList = reconcileEvaluationTeacherUpdate({
    teacherData,
    current: {studioKind: 'assignments', classId: 'class-1', hasDiscussion: false, busy: false}
  });
  assert.equal(idleList.action, 'refresh-list');

  // No open discussion: class removed while idle -> clear-removed
  const idleClassRemoved = reconcileEvaluationTeacherUpdate({
    teacherData: classRemovedData,
    current: {studioKind: 'lessons', classId: 'class-1', hasDiscussion: false, busy: false}
  });
  assert.equal(idleClassRemoved.action, 'clear-removed');
  assert.equal(idleClassRemoved.kind, 'lessons');
  assert.equal(idleClassRemoved.fallbackContext.classId, 'class-2');

  // Discussion open without assignmentId or lesson context -> refresh-list
  const fallbackList = reconcileEvaluationTeacherUpdate({
    teacherData,
    current: {studioKind: 'assignments', classId: 'class-1', hasDiscussion: true, busy: false}
  });
  assert.equal(fallbackList.action, 'refresh-list');
});

test('preloadAuthoringModules memoizes side-effect-free imports and scheduleAuthoringPreload respects readiness, idle callbacks, and cancellation', async () => {
  const first = preloadAuthoringModules();
  const second = preloadAuthoringModules();
  assert.equal(first, second, 'default preload must memoize into a single promise');
  const loaded = await first;
  assert.equal(typeof loaded.instructions.authoringInstructionRows, 'function');
  assert.equal(typeof loaded.editor.bindStudioShell, 'function');

  // Custom loaders path
  const custom = await preloadAuthoringModules({
    loadInstructions: async () => ({ok: 'i'}),
    loadEditor: async () => ({ok: 'e'})
  });
  assert.deepEqual(custom, {instructions: {ok: 'i'}, editor: {ok: 'e'}});

  // Disabled / read-only never schedules
  let called = 0;
  const noopCancel = scheduleAuthoringPreload({
    enabled: false,
    preload: () => { called += 1; }
  });
  noopCancel();
  assert.equal(called, 0);

  // Already-aborted signal never schedules
  const alreadyAborted = new AbortController();
  alreadyAborted.abort();
  scheduleAuthoringPreload({
    enabled: true,
    signal: alreadyAborted.signal,
    preload: () => { called += 1; }
  });
  assert.equal(called, 0);

  // requestIdleCallback path + cancel via AbortSignal
  let idleCb = null;
  let cancelledIdleId = null;
  const controller = new AbortController();
  const mockWinIdle = {
    requestIdleCallback(fn) { idleCb = fn; return 42; },
    cancelIdleCallback(id) { cancelledIdleId = id; }
  };
  scheduleAuthoringPreload({
    enabled: true,
    signal: controller.signal,
    win: mockWinIdle,
    preload: () => { called += 1; }
  });
  assert.equal(typeof idleCb, 'function');
  controller.abort();
  assert.equal(cancelledIdleId, 42);
  idleCb();
  assert.equal(called, 0);

  // requestIdleCallback firing runs preload once and swallows errors
  let idleFire = null;
  let firedCount = 0;
  scheduleAuthoringPreload({
    enabled: true,
    win: {
      requestIdleCallback(fn) { idleFire = fn; return 7; },
      cancelIdleCallback() {}
    },
    preload: () => {
      firedCount += 1;
      return Promise.reject(new Error('transient offline error'));
    }
  });
  idleFire();
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(firedCount, 1);

  // setTimeout fallback path when requestIdleCallback is unavailable
  let timeoutFn = null;
  let clearedTimer = null;
  const cancelTimer = scheduleAuthoringPreload({
    enabled: true,
    win: {
      setTimeout(fn) { timeoutFn = fn; return 99; },
      clearTimeout(id) { clearedTimer = id; }
    },
    preload: () => { called += 1; }
  });
  assert.equal(typeof timeoutFn, 'function');
  cancelTimer();
  cancelTimer();
  assert.equal(clearedTimer, 99);
  timeoutFn();
  assert.equal(called, 0);
});

test('Classes and Library offline service workers include the complete Authoring asset closure, exclude Evaluation services, and rotate cache hashes on release upgrades', async () => {
  const root = realpathSync(await mkdtemp(join(tmpdir(), 'clipresponse-offline-514-')));
  try {
    await cp('web', root, {recursive: true});
    await assembleHtmlPages({outputRoot: root});
    await cp('shared/classes-data', join(root, 'shared/classes-data'), {recursive: true});
    await cp('shared/media-fingerprint.js', join(root, 'shared/media-fingerprint.js'));
    await cp('shared/lifecycle-contracts.js', join(root, 'shared/lifecycle-contracts.js'));
    await writeFile(join(root, 'runtime-config.js'), 'export const mode = "cloudflare";\nexport const mediaModulesReady = true;\n');

    await buildClassesOffline(root);

    const requiredAuthoringAssets = [
      '/studio-authoring.js',
      '/studio-authoring.css',
      '/studio-authoring-instructions.js',
      '/studio-authoring-shell.js',
      '/studio-authoring-lock.js',
      '/studio-authoring-mutations.js',
      '/studio-transport.js',
      '/studio-workspace-responses.js',
      '/studio-media-intents.js',
      '/unit-discussion.js',
      '/studio-question-controls.js',
      '/studio-comment-rich-text.js',
      '/studio-composer-labels.js',
      '/student-recorder.js',
      '/unified-recorder.js',
      '/media-session.js',
      '/media-sync-worker.js',
      '/classes-data/workspace-compression-worker.js',
      '/library-compression-worker.js',
      '/shared/classes-data/instructional-content.js'
    ];
    const forbiddenEvaluationAssets = [
      '/app.js'
    ];

    const cacheBefore = {};
    for (const swName of ['classes-offline-sw.js', 'library-offline-sw.js']) {
      const source = await readFile(join(root, swName), 'utf8');
      const cacheMatch = source.match(/const CACHE="([^"]+)";/);
      const assetsMatch = source.match(/const ASSETS=(\[[^\]]+\]);/);
      assert.ok(cacheMatch && assetsMatch, `${swName} must define CACHE and ASSETS`);
      cacheBefore[swName] = cacheMatch[1];
      const assets = new Set(JSON.parse(assetsMatch[1]));
      for (const req of requiredAuthoringAssets) {
        assert.ok(assets.has(req), `${swName} must include ${req} for offline Authoring`);
      }
      for (const forbidden of forbiddenEvaluationAssets) {
        assert.ok(!assets.has(forbidden), `${swName} must not pull Evaluation-only ${forbidden}`);
      }
    }

    // Simulate a release upgrade modifying a lazy Authoring module -> both SW cache keys must rotate
    const editorPath = join(root, 'studio-authoring-shell.js');
    const editorSrc = await readFile(editorPath, 'utf8');
    await writeFile(editorPath, editorSrc + '\n// release-upgrade-514\n');
    await buildClassesOffline(root);

    for (const swName of ['classes-offline-sw.js', 'library-offline-sw.js']) {
      const source = await readFile(join(root, swName), 'utf8');
      const cacheAfter = source.match(/const CACHE="([^"]+)";/)?.[1];
      assert.ok(cacheAfter && cacheAfter !== cacheBefore[swName], `${swName} cache version must rotate when lazy Authoring module changes`);
    }
  } finally {
    await rm(root, {recursive: true, force: true});
  }
});
