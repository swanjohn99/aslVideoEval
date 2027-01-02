import test from 'node:test';
import assert from 'node:assert/strict';
import {
  newEntityId,
  definitionRevision,
  protectedAssignmentSnapshot,
  classRecords,
  validateClass,
  validateSingleClass,
  validateWorkspace
} from '../../shared/classes-data/model.js';
import {
  initializeClassDates,
  validateClassDates
} from '../../shared/classes-data/scheduling.js';
import {
  instructionSnapshot,
  protectedContentChanged
} from '../../shared/classes-data/protected-instructions.js';
import {planAssignmentSync} from '../../web/classes-data/assignment-splits.js';

const DAY = 86_400_000;
const BASE_START = Date.UTC(2026, 8, 1, 12, 0, 0);
const BASE_END = Date.UTC(2026, 10, 1, 23, 59, 0);

function makeComment(owner, {id = newEntityId(), text = 'Watch carefully', video = null, status = 'published'} = {}) {
  return {
    id,
    owner,
    authorId: 'teacher-1',
    authorRole: 'teacher',
    purpose: 'instruction',
    parentId: null,
    videoInstanceId: null,
    timestampMs: null,
    status,
    content: {
      richText: video ? [] : [{type: 'p', children: [{type: 'text', text}]}],
      videos: video ? [video] : []
    },
    createdAt: 1000,
    updatedAt: 1000
  };
}

function makeAnnotation(owner, videoInstanceId, {
  id = newEntityId(),
  purpose = 'timedInstruction',
  timestampMs = 1000,
  endTimestampMs = undefined,
  label = undefined,
  question = undefined
} = {}) {
  return {
    id,
    owner,
    authorId: 'teacher-1',
    authorRole: 'teacher',
    purpose,
    status: 'published',
    videoInstanceId,
    timestampMs,
    ...(endTimestampMs !== undefined ? {endTimestampMs} : {}),
    ...(label !== undefined ? {label} : {}),
    ...(question !== undefined ? {question} : {}),
    content: {
      richText: [{type: 'p', children: [{type: 'text', text: 'Note'}]}],
      videos: []
    },
    createdAt: 1000,
    updatedAt: 1000
  };
}

function makeMcQuestion() {
  const opt1 = newEntityId();
  const opt2 = newEntityId();
  return {
    format: 'multiple_choice',
    options: [{id: opt1, text: 'Wave'}, {id: opt2, text: 'Bow'}],
    correctOptionId: opt1
  };
}

async function makeValidCourse({
  withLinks = false,
  withAnnotations = true,
  quizMode = false,
  responseModeOverride = false,
  timezone = 'America/New_York',
  deadlineTime = '23:59'
} = {}) {
  const classId = newEntityId();
  const unitId = newEntityId();
  const lessonId = newEntityId();
  const assignId = newEntityId();
  const videoInstanceId = newEntityId();
  const assetId = newEntityId();
  const linkId = newEntityId();
  const slotId = newEntityId();

  const assignOwner = {scope: 'class', classId, itemId: assignId};
  const lessonOwner = {scope: 'class', classId, itemId: lessonId};

  const linkFields = withLinks ? {
    library_id: linkId,
    reuse_mode: 'link',
    source: {library_id: linkId, revision: 1},
    template_slot_id: slotId,
    source_chain: [linkId],
    source_deleted: false
  } : {};

  const assignment = {
    id: assignId,
    type: 'assignment',
    title: 'Assignment 1',
    publication_state: 'published',
    starts_at: BASE_START,
    ends_at: BASE_END,
    start_origin: 'manual',
    end_origin: 'manual',
    group_id: assignId,
    version: 1,
    predecessor_id: null,
    grace_days: 0,
    closes_at: BASE_END,
    close_origin: 'manual',
    definition_revision: '',
    quiz_mode: quizMode,
    expected_response_format: 'video',
    ...(responseModeOverride ? {response_mode_override: 'written'} : {}),
    comments: [
      makeComment(assignOwner, {
        video: {
          instanceId: videoInstanceId,
          assetId,
          title: 'Prompt',
          caption: 'Intro',
          durationMs: 5000,
          trim: {startMs: 100, endMs: 4000}
        }
      })
    ],
    ...(withAnnotations ? {
      annotations: [
        makeAnnotation(assignOwner, videoInstanceId, {
          purpose: 'timedInstruction',
          timestampMs: 500,
          endTimestampMs: 1500,
          label: 'Key sign'
        }),
        ...(quizMode ? [
          makeAnnotation(assignOwner, videoInstanceId, {
            purpose: 'quizQuestion',
            timestampMs: 2000,
            question: makeMcQuestion()
          })
        ] : [])
      ]
    } : {}),
    ...linkFields
  };
  assignment.definition_revision = await definitionRevision(assignment);

  const lesson = {
    id: lessonId,
    type: 'lesson',
    title: 'Lesson 1',
    publication_state: 'published',
    starts_at: BASE_START,
    ends_at: BASE_END,
    comments_private: true,
    comments: [makeComment(lessonOwner, {text: 'Lesson note'})],
    ...(withLinks ? {
      library_id: null,
      reuse_mode: 'copy',
      source: null,
      template_slot_id: null,
      source_chain: null,
      source_deleted: true
    } : {})
  };

  return {
    id: classId,
    title: 'ASL 101',
    publication_state: 'published',
    starts_at: BASE_START,
    ends_at: BASE_END,
    start_origin: 'manual',
    end_origin: 'manual',
    revision: 1,
    timezone,
    deadline_time: deadlineTime,
    tags: [],
    favorite: false,
    allow_video_comments: true,
    allow_text_comments: false,
    allow_content_export: true,
    video_retention_days: 90,
    synced_library_revision: withLinks ? 3 : null,
    ...linkFields,
    units: [
      {
        id: unitId,
        title: 'Unit 1',
        publication_state: 'published',
        starts_at: BASE_START,
        ends_at: BASE_END,
        ...linkFields,
        items: [lesson, assignment]
      }
    ]
  };
}

test('model.js: validateSingleClass, validateClass, validateWorkspace, and link/header/item branches', async () => {
  const courseWithLinks = await makeValidCourse({withLinks: true, withAnnotations: true, quizMode: true, responseModeOverride: true});
  const coursePlain = await makeValidCourse({withLinks: false, withAnnotations: false, quizMode: false, timezone: 'Europe/London'});

  // Exercise default parameter branches (omitted second argument) and explicit options
  const validatedDefault = await validateSingleClass(courseWithLinks);
  assert.equal(validatedDefault.id, courseWithLinks.id);
  const validatedNoCloneNoSchedule = await validateSingleClass(coursePlain, {validateSchedule: false, clone: false});
  assert.equal(validatedNoCloneNoSchedule, coursePlain);

  // Exercise validateClass with omitted second argument (default {seen, verifyDefinitions: true, clone: true})
  const clonedRecords = [];
  for await (const rec of validateClass(classRecords(courseWithLinks))) {
    clonedRecords.push(rec);
  }
  assert.equal(clonedRecords.length, 4);

  // Exercise validateClass with verifyDefinitions: false and clone: false
  const tampered = structuredClone(coursePlain);
  tampered.units[0].items[1].definition_revision = '0'.repeat(64);
  const skippedVerify = [];
  for await (const rec of validateClass(classRecords(tampered), {verifyDefinitions: false, clone: false})) {
    skippedVerify.push(rec);
  }
  assert.equal(skippedVerify.length, 4);

  // Definition mismatch when verifyDefinitions is true
  await assert.rejects(async () => {
    for await (const rec of validateClass(classRecords(tampered))) {
      void rec;
    }
  }, err => err.code === 'INVALID_DOCUMENT');

  // validateWorkspace success + unsupported schema
  const ws = await validateWorkspace({
    schema_version: 1,
    teacher_id: newEntityId(),
    revision: 1,
    classes: [coursePlain]
  });
  assert.equal(ws.classes.length, 1);
  await assert.rejects(() => validateWorkspace({schema_version: 99, teacher_id: newEntityId(), revision: 0, classes: []}));

  // Invalid timezone, invalid deadline_time (non-string and bad pattern), empty title
  const badTz = structuredClone(coursePlain);
  badTz.timezone = 'Mars/Olympus_Mons';
  await assert.rejects(() => validateSingleClass(badTz), err => err.code === 'INVALID_SCHEDULE');

  const badDeadline = structuredClone(coursePlain);
  badDeadline.deadline_time = '25:99';
  await assert.rejects(() => validateSingleClass(badDeadline), err => err.code === 'INVALID_SCHEDULE');

  const nonStringDeadline = structuredClone(coursePlain);
  nonStringDeadline.deadline_time = 2359;
  await assert.rejects(() => validateSingleClass(nonStringDeadline), err => err.code === 'INVALID_SCHEDULE');

  const emptyTitle = structuredClone(coursePlain);
  emptyTitle.title = '   ';
  await assert.rejects(() => validateSingleClass(emptyTitle));

  // Structural errors in validateClass: empty stream, duplicate root, unit parent mismatch, item parent mismatch, unknown kind, duplicate ID
  await assert.rejects(async () => {
    for await (const rec of validateClass([])) void rec;
  });
  const baseRecords = [...classRecords(coursePlain)];
  await assert.rejects(async () => {
    for await (const rec of validateClass([baseRecords[0], baseRecords[0]])) void rec;
  });
  await assert.rejects(async () => {
    for await (const rec of validateClass([{...baseRecords[0], parent_id: newEntityId()}])) void rec;
  });
  await assert.rejects(async () => {
    for await (const rec of validateClass([baseRecords[1]])) void rec;
  });
  await assert.rejects(async () => {
    for await (const rec of validateClass([baseRecords[0], {...baseRecords[1], parent_id: newEntityId()}])) void rec;
  });
  await assert.rejects(async () => {
    for await (const rec of validateClass([baseRecords[0], baseRecords[2]])) void rec;
  });
  await assert.rejects(async () => {
    for await (const rec of validateClass([baseRecords[0], baseRecords[1], {...baseRecords[2], parent_id: newEntityId()}])) void rec;
  });
  await assert.rejects(async () => {
    for await (const rec of validateClass([baseRecords[0], {kind: 'bogus', parent_id: null, value: {}}])) void rec;
  });
  await assert.rejects(async () => {
    const dup = structuredClone(baseRecords[1]);
    dup.value.id = baseRecords[0].value.id;
    for await (const rec of validateClass([baseRecords[0], dup])) void rec;
  }, err => err.code === 'INVALID_DOCUMENT');

  assert.equal(typeof protectedAssignmentSnapshot(courseWithLinks.units[0].items[1]), 'string');
});

test('scheduling.js: initializeClassDates and validateClassDates cover all branches and default parameter', () => {
  // initializeClassDates with missing timezone/deadline_time and null starts/ends
  const blank = {id: newEntityId(), starts_at: null, ends_at: null};
  initializeClassDates(blank, BASE_START);
  assert.equal(blank.starts_at, BASE_START);
  assert.equal(blank.start_origin, 'publish');
  assert.equal(typeof blank.ends_at, 'number');
  assert.equal(blank.end_origin, 'publish');

  // initializeClassDates when already populated (no-op) with explicit timezone/deadline_time
  const preset = {id: newEntityId(), timezone: 'America/New_York', deadline_time: '18:00', starts_at: BASE_START, ends_at: BASE_END};
  initializeClassDates(preset, BASE_START + DAY);
  assert.equal(preset.starts_at, BASE_START);
  assert.equal(preset.ends_at, BASE_END);

  // validateClassDates with omitted second parameter (default previous = null)
  validateClassDates({id: 'c1', publication_state: 'draft', starts_at: null, ends_at: null, timezone: 'UTC'});
  validateClassDates({id: 'c1', publication_state: 'published', starts_at: BASE_START, ends_at: BASE_END, timezone: 'UTC'});

  // Published class with null dates throws
  assert.throws(
    () => validateClassDates({id: 'c1', publication_state: 'published', starts_at: null, ends_at: null, timezone: 'UTC'}),
    err => err.code === 'INVALID_SCHEDULE'
  );

  // Clearing dates when previous had starts_at or ends_at throws
  assert.throws(
    () => validateClassDates(
      {id: 'c1', publication_state: 'draft', starts_at: null, ends_at: null, timezone: 'UTC'},
      {starts_at: BASE_START, ends_at: null, timezone: 'UTC', publication_state: 'draft'}
    ),
    err => err.code === 'INVALID_SCHEDULE'
  );
  assert.throws(
    () => validateClassDates(
      {id: 'c1', publication_state: 'draft', starts_at: null, ends_at: null, timezone: 'UTC'},
      {starts_at: null, ends_at: BASE_END, timezone: 'UTC', publication_state: 'draft'}
    ),
    err => err.code === 'INVALID_SCHEDULE'
  );

  // Unchanged legacy dates pass early-return when staying draft or staying published
  const legacyInvalid = {id: 'c1', publication_state: 'draft', starts_at: BASE_END, ends_at: BASE_START, timezone: 'UTC'};
  validateClassDates(legacyInvalid, {...legacyInvalid});
  const legacyPub = {id: 'c1', publication_state: 'published', starts_at: BASE_END, ends_at: BASE_START, timezone: 'UTC'};
  validateClassDates(legacyPub, {...legacyPub});

  // Transitioning draft -> published with invalid dates does NOT early-return and fails
  assert.throws(
    () => validateClassDates(
      {id: 'c1', publication_state: 'published', starts_at: BASE_END, ends_at: BASE_START, timezone: ''},
      {starts_at: BASE_END, ends_at: BASE_START, timezone: '', publication_state: 'draft'}
    ),
    err => err.code === 'INVALID_SCHEDULE'
  );

  // Missing timezone falls back to UTC and rejects reversed dates
  assert.throws(
    () => validateClassDates({id: 'c1', publication_state: 'draft', starts_at: BASE_END, ends_at: BASE_START, timezone: null}),
    err => err.code === 'INVALID_SCHEDULE'
  );
});

test('protected-instructions.js: instructionSnapshot and protectedContentChanged cover trim, optional annotation fields, and slot fallbacks', () => {
  const owner = {scope: 'class', classId: 'c1', itemId: 'a1'};
  const withAll = {
    type: 'assignment',
    slot_id: 'slot-1',
    id: 'a1',
    comments: [
      makeComment(owner, {
        video: {instanceId: 'v1', assetId: 'asset-1', title: 'T', trim: {startMs: 0, endMs: 1000}}
      }),
      makeComment(owner, {
        video: {instanceId: 'v2', assetId: 'asset-2', title: 'No trim'}
      })
    ],
    annotations: [
      makeAnnotation(owner, 'v1', {
        purpose: 'timedInstruction',
        timestampMs: 200,
        endTimestampMs: 800,
        label: 'Part 1'
      }),
      makeAnnotation(owner, 'v1', {
        purpose: 'quizQuestion',
        timestampMs: 900,
        question: makeMcQuestion()
      }),
      makeAnnotation(owner, 'v2', {
        purpose: 'timedInstruction',
        timestampMs: 100
      })
    ]
  };
  const snap = instructionSnapshot(withAll);
  assert.equal(snap.comments.length, 2);
  assert.equal(snap.annotations.length, 3);

  // protectedContentChanged with slot_id, id-only, neither, and null
  assert.equal(protectedContentChanged(null, null), false);
  assert.equal(protectedContentChanged({type: 'assignment', id: 'a1'}, {type: 'assignment', id: 'a1'}), false);
  assert.equal(protectedContentChanged({type: 'assignment'}, {type: 'assignment', slot_id: 's1'}), true);
  assert.equal(protectedContentChanged({units: [{items: [withAll]}]}, {units: [{items: [{...withAll, comments: []}]}]}), true);
});

test('assignment-splits.js: planAssignmentSync covers replacement with and without annotations', async () => {
  for (const withAnnotations of [true, false]) {
    const before = await makeValidCourse({withLinks: true, withAnnotations});
    const after = structuredClone(before);
    const assign = after.units[0].items[1];
    // Mutate protected content so split is triggered
    assign.comments.push(makeComment({scope: 'class', classId: after.id, itemId: assign.id}, {text: 'Updated prompt'}));
    assign.definition_revision = await definitionRevision(assign);

    const ops = await planAssignmentSync(
      before,
      after,
      async () => [{id: assign.id, retained: true, authorized: ['s1', 's2'], started: ['s1']}],
      BASE_START + DAY,
      newEntityId
    );

    assert.equal(ops.length, 1);
    assert.equal(ops[0].type, 'split');
    assert.ok(ops[0].newId);
    const replacement = after.units[0].items.find(i => i.id === ops[0].newId);
    assert.ok(replacement);
    if (withAnnotations) {
      assert.equal(replacement.annotations.length, 1);
    } else {
      assert.equal('annotations' in replacement, false);
    }
  }
});
