import test from 'node:test';
import assert from 'node:assert/strict';
import {canParticipate, isPublished} from '../../shared/classes-data/model.js';
import {projectStudentClass} from '../../shared/classes-data/class-projection.js';
import {participationWindow, scheduleStatus, validateScheduleHierarchy} from '../../shared/classes-data/scheduling.js';
import {protectedContentChanged} from '../../shared/classes-data/protected-instructions.js';
import {commentDisplayText, createRichTextParagraph} from '../../shared/classes-data/studio-records.js';
import {planAssignmentSync} from '../../web/classes-data/assignment-splits.js';

const START = Date.UTC(2032, 0, 10, 12);
const DUE = Date.UTC(2032, 0, 11, 12);
const DAY = 86400000;
const owner = {scope: 'class', classId: 'class', itemId: 'assignment'};

function instruction(id, text, status = 'published', assetId = null) {
  return {
    id, owner, authorId: 'teacher', authorRole: 'teacher', purpose: 'instruction', status,
    content: {richText: createRichTextParagraph(text), videos: assetId ? [{instanceId: 'instruction-video', assetId}] : []},
    parentId: null, videoInstanceId: null, timestampMs: null, createdAt: START, updatedAt: START
  };
}

function changeInstruction(item, text) {
  item.comments[0].content.richText = createRichTextParagraph(text);
}

function fixture() {
  const item = {
    id: 'assignment', type: 'assignment', title: 'Practice', publication_state: 'published',
    starts_at: null, ends_at: null, grace_days: 1, closes_at: DUE + DAY,
    close_origin: 'scheduled', library_id: 'library', reuse_mode: 'link',
    group_id: 'assignment', version: 1, predecessor_id: null,
    comments: [instruction('instruction', 'Original instruction')]
  };
  const unit = {id: 'unit', publication_state: 'published', starts_at: null, ends_at: null, items: [item]};
  const course = {id: 'class', publication_state: 'published', timezone: 'UTC', starts_at: START, ends_at: DUE, units: [unit]};
  return {course, unit, item};
}

test('participation decision table denies each independent permission and publication failure', () => {
  const rows = [
    ['authorized', {}, true],
    ['no membership', {membership: false}, false],
    ['not eligible', {eligible: false}, false],
    ['draft class', {draft: 'course'}, false],
    ['draft unit', {draft: 'unit'}, false],
    ['draft assignment', {draft: 'item'}, false],
    ['lesson is not an assignment submission', {lesson: true}, false]
  ];
  for (const [label, changes, expected] of rows) {
    const data = fixture();
    if (changes.draft) data[changes.draft].publication_state = 'draft';
    if (changes.lesson) data.item.type = 'lesson';
    assert.equal(canParticipate({...data, membership: true, eligible: true, now: START, ...changes}), expected, label);
  }
  assert.equal(isPublished(), false);
  assert.equal(isPublished(null), false);
});

test('participation opens at the start and closes at the exact cutoff, including after class end', () => {
  const data = fixture();
  for (const [now, allowed, status] of [
    [START - 1, false, 'upcoming'], [START, true, 'open'],
    [DUE - 1, true, 'open'], [DUE, true, 'late'],
    [DUE + DAY - 1, true, 'late'], [DUE + DAY, false, 'closed'], [DUE + DAY + 1, false, 'closed']
  ]) {
    assert.equal(canParticipate({...data, membership: true, eligible: true, now}), allowed, String(now));
    const window = participationWindow(data.course, data.unit, data.item);
    assert.equal(scheduleStatus({...window, due: window.end}, now), status, String(now));
  }
});

test('manual closures shorten scheduled grace and explicit extensions retain their exact cutoff', () => {
  const {course, unit, item} = fixture();
  for (const [origin, stored, expected] of [
    ['manual_close', DUE - 1, DUE - 1],
    ['manual_close', DUE + 2 * DAY, DUE + DAY],
    ['extension', DUE + 2 * DAY, DUE + 2 * DAY],
    ['scheduled', DUE + 2 * DAY, DUE + DAY]
  ]) {
    Object.assign(item, {close_origin: origin, closes_at: stored});
    assert.equal(participationWindow(course, unit, item).cutoff, expected, origin + ':' + stored);
    assert.equal(canParticipate({course, unit, item, membership: true, eligible: true, now: expected}), false);
  }
  Object.assign(course, {starts_at: null, ends_at: null});
  Object.assign(item, {close_origin: 'scheduled', closes_at: null});
  assert.deepEqual(participationWindow(course, unit, item), {start: null, end: null, cutoff: null});
  assert.equal(canParticipate({course, unit, item, membership: true, eligible: true, now: DUE + 100 * DAY}), true);
});

test('schedule hierarchy accepts equality and inheritance while rejecting invalid children without mutation', () => {
  const {course, unit, item} = fixture();
  Object.assign(unit, {starts_at: START, ends_at: DUE});
  Object.assign(item, {starts_at: START, ends_at: DUE});
  assert.equal(validateScheduleHierarchy(course), course);
  for (const [key, invalid] of [['starts_at', START - 1], ['ends_at', DUE + 1], ['grace_days', -1], ['grace_days', 0.5]]) {
    const changed = structuredClone(course);
    changed.units[0].items[0][key] = invalid;
    const snapshot = structuredClone(changed);
    assert.throws(() => validateScheduleHierarchy(changed), {code: 'INVALID_SCHEDULE'}, key);
    assert.deepEqual(changed, snapshot, 'rejection must not truncate dates or repair the draft');
  }
});

test('publication projection keeps empty future and ended items visible and never leaks draft descendants', () => {
  for (let mask = 0; mask < 8; mask++) {
    const {course, unit, item} = fixture();
    [course, unit, item].forEach((node, index) => {
      if (mask & (1 << index)) node.publication_state = 'draft';
    });
    item.comments = [];
    const snapshot = structuredClone(course);
    const visible = projectStudentClass(course);
    assert.equal(visible?.units[0]?.items.length ?? 0, mask === 0 ? 1 : 0, 'draft mask ' + mask);
    assert.deepEqual(course, snapshot);
  }
  const {course, item} = fixture();
  item.starts_at = DUE + DAY;
  assert.equal(projectStudentClass(course).units[0].items[0].id, item.id);
  item.ends_at = START - DAY;
  assert.equal(projectStudentClass(course).units[0].items[0].id, item.id);
});

test('protected instruction decisions ignore administrative edits, draft-only content, answer keys and pure reorder', () => {
  const {item} = fixture();
  item.comments.push(instruction('second', 'Second instruction'), instruction('video', '', 'published', 'original-video'));
  const changes = [
    value => { value.title = 'Renamed'; value.publication_state = 'draft'; value.starts_at = START; value.grace_days = 3; },
    value => { value.comments.reverse(); },
    value => { value.comments.push(instruction('draft', 'Unreleased instructions', 'draft')); },
    value => { value.assessment = {type: 'submission', response_mode: 'written', max_attempts: 1}; },
    value => { value.assignment_metadata = {private_note: 'teacher only'}; }
  ];
  for (const change of changes) {
    const candidate = structuredClone(item);
    change(candidate);
    assert.equal(protectedContentChanged(item, candidate), false);
  }
  const quiz = {...item, quiz_mode: true, annotations: [{
    id: 'q', owner, authorId: 'teacher', authorRole: 'teacher', purpose: 'quizQuestion', status: 'published',
    videoInstanceId: 'instruction-video', timestampMs: 50, createdAt: START, updatedAt: START,
    content: {richText: createRichTextParagraph('Which?'), videos: []},
    question: {format: 'multiple_choice', options: [{id: 'a', text: 'A'}, {id: 'b', text: 'B'}], correctOptionId: 'a'}
  }]};
  const answer = structuredClone(quiz);
  answer.annotations[0].question.correctOptionId = 'b';
  assert.equal(protectedContentChanged(quiz, answer), false);
  for (const change of [
    value => changeInstruction(value, 'Changed instruction'),
    value => { value.comments[2].content.videos[0].assetId = 'replacement-video'; },
    value => { value.annotations[0].timestampMs++; },
    value => { value.annotations[0].question.options[0].text = 'Different option'; }
  ]) {
    const candidate = structuredClone(quiz);
    change(candidate);
    assert.equal(protectedContentChanged(quiz, candidate), true);
  }
});

for (const [name, state, now, replacement] of [
  ['unlocked updates in place', {authorized: ['a', 'b'], started: [], retained: false}, START, false],
  ['open mixed cohort splits', {authorized: ['a', 'b'], started: ['a'], retained: true}, DUE + DAY - 1, true],
  ['exact cutoff creates no replacement', {authorized: ['a', 'b'], started: ['a'], retained: true}, DUE + DAY, false],
  ['all authorized students started', {authorized: ['a'], started: ['a'], retained: true}, START, false],
  ['only removed students have retained work', {authorized: [], started: [], retained: true}, START, false]
]) {
  test('split decision: ' + name, async () => {
    const {course: before} = fixture();
    const original = structuredClone(before);
    const candidate = structuredClone(before);
    changeInstruction(candidate.units[0].items[0], 'Latest library instructions');
    let reads = 0;
    const ops = await planAssignmentSync(before, candidate, async (id, ids) => {
      reads++;
      assert.equal(id, before.id);
      assert.deepEqual(ids, ['assignment']);
      return [{id: 'assignment', ...state}];
    }, now, () => 'replacement');
    assert.equal(reads, 1);
    assert.deepEqual(before, original, 'accepted original input must survive');
    assert.equal(ops[0].type, state.retained ? 'split' : 'in_place_protected');
    const items = candidate.units[0].items;
    if (!state.retained) {
      assert.equal(items[0].id, 'assignment');
      assert.equal(commentDisplayText(items[0].comments[0]), 'Latest library instructions');
      return;
    }
    assert.equal(items.length, replacement ? 2 : 1);
    assert.deepEqual(items[0].comments, original.units[0].items[0].comments);
    assert.equal(items[0].closes_at, original.units[0].items[0].closes_at);
    assert.equal(items[0].id, 'assignment');
    assert.equal(items[0].library_id, undefined);
    assert.equal(ops[0].newId, replacement ? 'replacement' : null);
    assert.deepEqual(ops[0].authorized, state.authorized);
    assert.deepEqual(ops[0].started, state.started);
    if (replacement) {
      assert.equal(items[1].id, 'replacement');
      assert.equal(items[1].library_id, 'library');
      assert.equal(commentDisplayText(items[1].comments[0]), 'Latest library instructions');
      assert.equal(items[1].closes_at, items[0].closes_at);
    }
  });
}

test('split planning refuses unverifiable access rather than changing the proposed assignment', async () => {
  const {course: before} = fixture();
  const candidate = structuredClone(before);
  changeInstruction(candidate.units[0].items[0], 'Latest');
  const snapshot = structuredClone(candidate);
  await assert.rejects(planAssignmentSync(before, candidate, async () => [], START), /Refresh to verify student access/);
  assert.deepEqual(candidate, snapshot);
});

test('administrative and draft-only Library edits do not read participation or split', async () => {
  const {course: before} = fixture();
  const candidate = structuredClone(before);
  Object.assign(candidate.units[0].items[0], {title: 'New title', grace_days: 10});
  candidate.units[0].items[0].comments.push(instruction('draft', 'Not published', 'draft'));
  const snapshot = structuredClone(candidate);
  const ops = await planAssignmentSync(before, candidate, () => {
    assert.fail('excluded edits must not query participation');
  }, START);
  assert.deepEqual(ops, []);
  assert.deepEqual(candidate, snapshot);
});

test('manual closure prevents replacement before the scheduled deadline', async () => {
  const {course: before, item} = fixture();
  Object.assign(item, {close_origin: 'manual_close', closes_at: START + 1});
  const candidate = structuredClone(before);
  changeInstruction(candidate.units[0].items[0], 'Latest');
  const ops = await planAssignmentSync(before, candidate, async () => [{
    id: 'assignment', authorized: ['a', 'b'], started: ['a'], retained: true
  }], START + 1, () => assert.fail('closed assignment must not allocate a replacement'));
  assert.equal(ops[0].newId, null);
  assert.equal(candidate.units[0].items.length, 1);
  assert.equal(candidate.units[0].items[0].closes_at, START + 1);
  assert.deepEqual(candidate.units[0].items[0].comments, item.comments);
});
