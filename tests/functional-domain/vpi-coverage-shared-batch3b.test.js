import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hasClassEnded,
  openPublishedAssignments,
  isInactiveClass,
  projectStudentClass,
  filterTeacherStudioClasses,
  collectStudentAssetIds,
  validateStudentClass
} from '../../shared/classes-data/class-projection.js';
import {
  isInstructionalContent,
  validateResponseModeOverride,
  expectedResponseFormatLabel,
  summarizeAssignmentNotice,
  defaultAssessment,
  validateAssessment,
  validateInstructionalContent,
  publicAssessment
} from '../../shared/classes-data/instructional-content.js';

const NOW = Date.UTC(2026, 9, 10, 12, 0, 0);
const START = Date.UTC(2026, 8, 1, 0, 0, 0);
const END = Date.UTC(2026, 11, 1, 23, 59, 0);

test('class-projection.js covers ended/inactive, student projection, teacher filter, asset collection, and validation', () => {
  const pubComment = {
    id: 'c1',
    owner: {scope: 'class', classId: 'cls1', itemId: 'a1'},
    authorId: 't1',
    authorRole: 'teacher',
    purpose: 'instruction',
    parentId: null,
    videoInstanceId: null,
    timestampMs: null,
    status: 'published',
    content: {richText: [], videos: [{instanceId: 'v1', assetId: 'asset-1'}]},
    createdAt: 100,
    updatedAt: 100
  };
  const pubAnnotation = {
    id: 'ann1',
    owner: {scope: 'class', classId: 'cls1', itemId: 'a1'},
    authorId: 't1',
    authorRole: 'teacher',
    purpose: 'timedInstruction',
    status: 'published',
    videoInstanceId: 'v1',
    timestampMs: 500,
    content: {richText: [{type: 'p', children: [{type: 'text', text: 'Tip'}]}], videos: [{instanceId: 'v2', assetId: 'asset-2'}]},
    createdAt: 100,
    updatedAt: 100
  };

  const course = {
    id: 'cls1',
    title: 'ASL 101',
    publication_state: 'published',
    starts_at: START,
    ends_at: END,
    start_origin: 'manual',
    end_origin: 'manual',
    timezone: 'UTC',
    deadline_time: '23:59',
    allow_video_comments: true,
    allow_text_comments: true,
    video_retention_days: 90,
    allow_content_export: false,
    units: [
      {
        id: 'u-draft',
        title: 'Draft Unit',
        publication_state: 'draft',
        items: []
      },
      {
        id: 'u1',
        title: 'Unit 1',
        publication_state: 'published',
        starts_at: START,
        ends_at: END,
        start_origin: 'manual',
        end_origin: 'manual',
        items: [
          {
            id: 'l1',
            type: 'lesson',
            title: 'Lesson 1',
            publication_state: 'published',
            starts_at: START,
            ends_at: END,
            start_origin: 'manual',
            end_origin: 'manual',
            comments_private: true,
            comments: [pubComment]
          },
          {
            id: 'a1',
            type: 'assignment',
            title: 'Assign 1',
            publication_state: 'published',
            starts_at: START,
            ends_at: END,
            group_id: 'a1',
            version: 1,
            predecessor_id: null,
            grace_days: 0,
            closes_at: END,
            close_origin: 'manual',
            definition_revision: 'a'.repeat(64),
            source_deleted: true,
            assessment: defaultAssessment(),
            comments: [pubComment],
            annotations: [pubAnnotation]
          },
          {id: 'a-draft', type: 'assignment', title: 'Draft', publication_state: 'draft'}
        ]
      }
    ]
  };

  assert.equal(hasClassEnded(course, NOW), false);
  assert.equal(isInactiveClass(course, NOW), false);
  assert.equal([...openPublishedAssignments(course, NOW)].length, 1);

  const endedCourse = {...course, ends_at: NOW - 1000, units: [{...course.units[1], ends_at: NOW - 1000, items: [{...course.units[1].items[1], ends_at: NOW - 1000, closes_at: NOW - 1000}]}]};
  assert.equal(hasClassEnded(endedCourse, NOW), true);
  assert.equal(isInactiveClass(endedCourse, NOW), true);

  assert.equal(projectStudentClass({publication_state: 'draft'}), null);
  const projected = projectStudentClass(course);
  assert.equal(projected.units.length, 1);
  assert.equal(projected.units[0].items.length, 2);
  assert.equal(projected.units[0].items[0].comments_private, true);
  assert.equal(projected.units[0].items[1].source_deleted, true);

  assert.equal(filterTeacherStudioClasses([course, {publication_state: 'draft'}]).length, 1);
  assert.deepEqual(collectStudentAssetIds(projected), ['asset-1', 'asset-2']);
  assert.deepEqual(collectStudentAssetIds(null), []);

  validateStudentClass(projected);
  assert.throws(() => validateStudentClass(null));
  assert.throws(() => validateStudentClass({id: '', title: 'T', publication_state: 'published', units: []}));
  assert.throws(() => validateStudentClass({id: 'c', title: '', publication_state: 'published', units: []}));
  assert.throws(() => validateStudentClass({id: 'c', title: 'T', publication_state: 'draft', units: []}));
  assert.throws(() => validateStudentClass({id: 'c', title: 'T', publication_state: 'published', units: null}));
});

test('instructional-content.js covers response modes, notices, assessment validation, and published quiz guard', () => {
  assert.equal(isInstructionalContent('lesson'), true);
  assert.equal(isInstructionalContent('assignment'), true);
  assert.equal(isInstructionalContent('unit'), false);

  assert.equal(validateResponseModeOverride(null), null);
  assert.equal(validateResponseModeOverride('video'), 'video');
  assert.throws(() => validateResponseModeOverride('bogus'));

  assert.equal(expectedResponseFormatLabel('written'), 'Written response only');
  assert.equal(expectedResponseFormatLabel('unknown'), null);

  assert.equal(summarizeAssignmentNotice({quiz_mode: true}).summaryText, '');
  assert.equal(summarizeAssignmentNotice(null).summaryText, '');
  const fullNotice = summarizeAssignmentNotice({
    type: 'submission',
    response_mode: 'video',
    timed_recording: true,
    time_limit_seconds: 60,
    continuous_recording: true,
    max_attempts: 1
  });
  assert.equal(fullNotice.hasRestrictions, true);
  assert.ok(fullNotice.summaryText.includes('60 seconds'));
  assert.ok(fullNotice.summaryText.includes('1 attempt only'));
  const multiAttempts = summarizeAssignmentNotice({
    assessment: {type: 'submission', response_mode: 'choice', timed_recording: false, time_limit_seconds: null, continuous_recording: false, max_attempts: 3}
  });
  assert.ok(multiAttempts.summaryText.includes('3 attempts max'));

  assert.throws(() => validateAssessment({...defaultAssessment(), timed_recording: true, time_limit_seconds: null}));
  assert.deepEqual(publicAssessment(defaultAssessment()), defaultAssessment());

  assert.throws(() => validateInstructionalContent({type: 'lesson', assessment: defaultAssessment()}));
  assert.throws(() => validateInstructionalContent({type: 'assignment', publication_state: 'published', quiz_mode: true, annotations: []}));
  assert.ok(validateInstructionalContent({type: 'assignment', publication_state: 'draft', quiz_mode: true, annotations: []}));
});
