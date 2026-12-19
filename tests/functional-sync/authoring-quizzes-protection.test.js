import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bindAssessmentQuizPanel,
  bindQuestionCheckpointControls,
  buildCheckpointQuestionPayload,
  buildQuizAssessmentPatch,
  normalizeQuizAssessmentQuestion,
  parseQuestionChoices,
  syncQuestionChoicesSelect
} from '../../web/studio-question-controls.js';
import {
  buildAddCheckpointPatch,
  buildDeleteCheckpointPatch,
  buildEditCheckpointPatch,
  canAuthorVideoCheckpoint,
  canDeleteQuizCheckpoint,
  canEditQuizCheckpoint
} from '../../web/studio-authoring-mutations.js';
import {authoringInstructionRows, authoringItemInstructions} from '../../web/studio-authoring-instructions.js';
import {publicAssessment} from '../../shared/classes-data/instructional-content.js';
import {applyInstructionalPatch} from '../../web/classes-data/classes-instructional-patch.js';
import {patchLibraryEntryContent} from '../../web/classes-data/library-instructional-patch.js';
import {launchClassesAuthoringSource, studioDisabledReason} from '../../web/classes-data/classes-authoring-source.js';
import {teacherClassBoundary} from '../../web/class-organization.js';
import {mountAuthoring} from '../../web/studio-authoring.js';
import {bindStudioAuthoringCallout} from '../../web/classes-data/views/node-editor.js';
import {createClassesAdapter} from '../../web/classes-data/classes-adapter.js';
import {createClassStore, createMemoryClassStorage, teacherClassNamespace} from '../../web/classes-data/workspace-store.js';
import {definitionRevision} from '../../shared/classes-data/model.js';

function fakeDom() {
  const makeEl = (tag = 'div') => {
    const el = Object.assign(new EventTarget(), {
      tagName: tag.toUpperCase(),
      value: '',
      checked: false,
      hidden: false,
      disabled: false,
      textContent: '',
      children: [],
      options: [],
      dataset: {},
      classList: {toggle() {}, add() {}, remove() {}},
      focus() {},
      setAttribute(k, v) { this[k] = v; },
      removeAttribute(k) { delete this[k]; },
      replaceChildren(...nodes) {
        this.children = [...nodes];
        if (this.tagName === 'SELECT') this.options = [...nodes];
      },
      append(...nodes) {
        this.children.push(...nodes);
        if (this.tagName === 'SELECT') {
          this.options.push(...nodes);
          if (!this.value && nodes[0]) this.value = nodes[0].value;
        }
      },
      querySelector(sel) { return this._map?.get(sel) || null; },
      querySelectorAll() { return []; }
    });
    el.ownerDocument = {createElement: t => makeEl(t)};
    return el;
  };
  return makeEl;
}

test('Shared question controls validate zero-based choices, open-ended questions, replies, attachments and lessons', () => {
  assert.deepEqual(parseQuestionChoices('  Option A \n\n Option B  \n'), ['Option A', 'Option B']);
  assert.deepEqual(parseQuestionChoices(''), []);

  const makeEl = fakeDom();
  const box = makeEl('div');
  const toggle = makeEl('input');
  const fields = makeEl('div');
  const choicesEl = makeEl('textarea');
  const selectEl = makeEl('select');
  const root = makeEl('section');
  root._map = new Map([
    ['[data-question-box]', box],
    ['[data-question-toggle]', toggle],
    ['[data-question-fields]', fields],
    ['[data-question-choices]', choicesEl],
    ['[data-question-correct]', selectEl]
  ]);

  let changes = 0;
  const ac = new AbortController();
  const controls = bindQuestionCheckpointControls(root, {onChange: () => { changes++; }, signal: ac.signal});
  controls.setVisible(true);
  assert.equal(box.hidden, false);
  controls.setValue({checked: true, choices: ['Wave', 'Nod'], correctChoice: 0});
  assert.equal(controls.isChecked(), true);
  assert.equal(fields.hidden, false);
  assert.equal(selectEl.disabled, false);
  assert.equal(selectEl.options.length, 2);
  assert.equal(selectEl.options[0].value, '0');
  assert.equal(selectEl.options[1].value, '1');
  assert.equal(selectEl.value, '0');

  const payload = controls.readPayload({prompt: 'Which sign?', hasAttachments: false, isReply: false, canAuthor: true});
  assert.deepEqual(payload, {prompt: 'Which sign?', choices: ['Wave', 'Nod'], correct_choice: 0});

  // Open-ended checkpoint (empty choices) disables correct choice select and omits correct_choice.
  choicesEl.value = '';
  choicesEl.dispatchEvent(new Event('input'));
  assert.equal(selectEl.disabled, true);
  assert.equal(selectEl.options[0].value, '');
  assert.ok(changes >= 1);
  const openEnded = controls.readPayload({prompt: 'Explain the movement'});
  assert.deepEqual(openEnded, {prompt: 'Explain the movement', choices: []});

  // Guard invalid states.
  assert.throws(() => buildCheckpointQuestionPayload({prompt: 'Q', isReply: true}), err => err.code === 'INVALID_REQUEST');
  assert.throws(() => buildCheckpointQuestionPayload({prompt: 'Q', canAuthor: false}), err => err.code === 'READ_ONLY');
  assert.throws(() => buildCheckpointQuestionPayload({prompt: 'Q', hasAttachments: true}), err => err.code === 'INVALID_REQUEST');
  assert.throws(() => buildCheckpointQuestionPayload({prompt: 'Q', choices: ['A', 'B'], correctChoice: 5}), err => err.code === 'INVALID_REQUEST');

  controls.setDisabled(true);
  assert.equal(toggle.disabled, true);
  controls.reset();
  assert.equal(controls.isChecked(), false);
  controls.setVisible(false);
  assert.equal(box.hidden, true);
  assert.deepEqual(syncQuestionChoicesSelect(null, null), []);
  ac.abort();
});

test('Checkpoint and ordinary assignment quiz mutations enforce assignment-only, video, timestamp and answer-key rules', () => {
  const lesson = {id: 'lesson-1', type: 'lesson', asset_id: 'vid-1', comments: []};
  const assignment = {id: 'assign-1', type: 'assignment', publication_state: 'draft', asset_id: 'vid-1', comments: []};
  const promptInstr = {id: '__prompt__', is_prompt: true, asset_id: 'vid-1'};

  assert.equal(canAuthorVideoCheckpoint(lesson, {selected: promptInstr, timestamp: 5}), false);
  assert.equal(canAuthorVideoCheckpoint(assignment, {selected: promptInstr, timestamp: 5}), true);
  assert.equal(canAuthorVideoCheckpoint(assignment, {selected: promptInstr, timestamp: 5, locked: true}), false);
  assert.equal(canAuthorVideoCheckpoint(assignment, {selected: promptInstr, timestamp: 5, isReply: true}), false);
  assert.equal(canAuthorVideoCheckpoint(assignment, {selected: {id: 't1', asset_id: null}, timestamp: 5}), false);

  assert.throws(() => buildAddCheckpointPatch(lesson, {id: 'cp-1', prompt: 'Q', timestamp: 5}), err => err.code === 'READ_ONLY');
  assert.throws(() => buildAddCheckpointPatch(assignment, {id: '', prompt: 'Q', timestamp: 5}), err => err.code === 'INVALID_REQUEST');
  assert.throws(() => buildAddCheckpointPatch(assignment, {id: 'cp-1', prompt: 'Q', timestamp: 5}, {locked: true}), err => err.code === 'READ_ONLY');
  assert.throws(() => buildAddCheckpointPatch(assignment, {id: 'cp-1', prompt: 'Q', timestamp: 5, is_reply: true}), err => err.code === 'INVALID_REQUEST');
  assert.throws(() => buildAddCheckpointPatch(assignment, {id: 'cp-1', prompt: 'Q', timestamp: -1}), err => err.code === 'INVALID_REQUEST');
  assert.throws(() => buildAddCheckpointPatch({...assignment, asset_id: null}, {id: 'cp-1', prompt: 'Q', timestamp: 5}), err => err.code === 'INVALID_REQUEST');
  assert.throws(() => buildAddCheckpointPatch(assignment, {
    id: 'cp-1',
    prompt: 'Q',
    timestamp: 5,
    rich_text: [{type: 'attachment', id: 'attachment:11111111-1111-4111-8111-111111111111', name: 'f.pdf', size: 10, created_at: 1}]
  }), err => err.code === 'INVALID_REQUEST');

  // Add checkpoint, idempotent retry, project into authoring rows, edit, and delete.
  const added = buildAddCheckpointPatch(assignment, {
    id: 'cp-1',
    prompt: 'What sign is shown?',
    choices: ['Hello', 'Thanks'],
    correct_choice: 0,
    timestamp: 12.7
  }, {now: 1000});
  assert.equal(added.unchanged, false);
  assert.equal(added.comment.timestamp, 12);
  assert.equal(added.comment.comment_kind, 'question');
  assert.equal(added.comment.question.correct_choice, 0);
  assignment.comments = added.patch.comments;

  const retry = buildAddCheckpointPatch(assignment, {
    id: 'cp-1',
    prompt: 'What sign is shown?',
    choices: ['Hello', 'Thanks'],
    correct_choice: 0,
    timestamp: 12
  });
  assert.equal(retry.unchanged, true);

  const projected = authoringItemInstructions(assignment);
  const rows = authoringInstructionRows(projected);
  assert.equal(rows[1].label, 'Quiz checkpoint 2');
  assert.equal(projected[1].question.correct_choice, 0);
  assert.equal(canEditQuizCheckpoint(projected[1]), true);
  assert.equal(canDeleteQuizCheckpoint(projected[1]), true);
  assert.equal(canEditQuizCheckpoint(projected[1], {locked: true}), false);
  assert.equal(canDeleteQuizCheckpoint(projected[1], {canDelete: false}), false);

  const edited = buildEditCheckpointPatch(assignment, 'cp-1', {
    prompt: 'Updated prompt',
    choices: ['Hello', 'Thanks', 'Please'],
    correct_choice: 2
  });
  assert.equal(edited.unchanged, false);
  assert.equal(edited.comment.question.correct_choice, 2);
  assignment.comments = edited.patch.comments;

  const noopEdit = buildEditCheckpointPatch(assignment, 'cp-1', {
    prompt: 'Updated prompt',
    choices: ['Hello', 'Thanks', 'Please'],
    correct_choice: 2
  });
  assert.equal(noopEdit.unchanged, true);

  assert.throws(() => buildEditCheckpointPatch(lesson, 'cp-1', {prompt: 'X'}), err => err.code === 'READ_ONLY');
  assert.throws(() => buildEditCheckpointPatch(assignment, 'cp-1', {prompt: 'X'}, {locked: true}), err => err.code === 'READ_ONLY');
  assert.throws(() => buildEditCheckpointPatch(assignment, 'missing', {prompt: 'X'}), err => err.code === 'NOT_FOUND');

  assert.throws(() => buildDeleteCheckpointPatch(assignment, 'cp-1', {canDelete: false}), err => err.code === 'READ_ONLY');
  assert.throws(() => buildDeleteCheckpointPatch(lesson, 'cp-1'), err => err.code === 'READ_ONLY');
  assert.throws(() => buildDeleteCheckpointPatch(assignment, 'missing'), err => err.code === 'NOT_FOUND');

  const deleted = buildDeleteCheckpointPatch(assignment, 'cp-1');
  assert.equal(deleted.patch.comments.length, 0);

  // Ordinary assignment quiz assessment: sorted timestamps, zero-based choices, and answer keys stripped in publicAssessment.
  const q2 = normalizeQuizAssessmentQuestion({id: 'q2', timestamp_ms: 15000, type: 'written_response', question: 'Describe non-manual markers'});
  const q1 = normalizeQuizAssessmentQuestion({id: 'q1', timestamp_ms: 3000, type: 'multiple_choice', question: 'Pick sign', choices: ['A', 'B'], correct_choice: 1});
  const quizBuilt = buildQuizAssessmentPatch(assignment, {written_response_enabled: true, questions: [q2, q1]});
  assert.equal(quizBuilt.unchanged, false);
  assert.deepEqual(quizBuilt.assessment.questions.map(q => q.id), ['q1', 'q2']);
  assert.equal(quizBuilt.assessment.questions[0].correct_choice, 1);

  const studentProjection = publicAssessment(quizBuilt.assessment);
  assert.equal('correct_choice' in studentProjection.questions[0], false, 'Student projection must never leak answer keys');
  assert.deepEqual(studentProjection.questions[0].choices, ['A', 'B']);

  assignment.assessment = quizBuilt.assessment;
  assert.equal(buildQuizAssessmentPatch(assignment, {written_response_enabled: true, questions: [q1, q2]}).unchanged, true);
  assert.throws(() => buildQuizAssessmentPatch(lesson, {written_response_enabled: false, questions: [q1]}), err => err.code === 'INVALID_REQUEST');
  assert.throws(() => buildQuizAssessmentPatch(assignment, {written_response_enabled: false, questions: [{id: 'q3', timestamp_ms: 0, type: 'multiple_choice', question: 'Bad', choices: ['Only one'], correct_choice: 0}]}), err => err.code === 'INVALID_REQUEST');

  // Patch contracts: Classes rejects invalid/lesson assessment, Library ignores lesson assessment and preserves assignment assessment.
  const validQuiz = quizBuilt.assessment;
  const patchedClassAssign = applyInstructionalPatch({id: 'a1', type: 'assignment', publication_state: 'draft'}, {assessment: validQuiz});
  assert.deepEqual(patchedClassAssign.item.assessment, validQuiz);
  assert.throws(() => applyInstructionalPatch({id: 'l1', type: 'lesson', publication_state: 'draft'}, {assessment: validQuiz}), err => err.code === 'INVALID_REQUEST');
  assert.throws(() => applyInstructionalPatch({id: 'a1', type: 'assignment', publication_state: 'published'}, {assessment: {type: 'quiz', written_response_enabled: false, questions: []}}), err => err.code === 'INVALID_REQUEST');
  const cleared = applyInstructionalPatch({id: 'a1', type: 'assignment', assessment: validQuiz}, {assessment: null});
  assert.equal(cleared.item.assessment, undefined);

  const patchedLibAssign = patchLibraryEntryContent({id: 'la1', library_type: 'assignment'}, {assessment: validQuiz});
  assert.deepEqual(patchedLibAssign.assessment, validQuiz);
  const patchedLibLesson = patchLibraryEntryContent({id: 'll1', library_type: 'lesson'}, {assessment: validQuiz});
  assert.equal(patchedLibLesson.assessment, undefined);
  const libCleared = patchLibraryEntryContent({id: 'la1', library_type: 'assignment', assessment: validQuiz}, {assessment: null});
  assert.equal(libCleared.assessment, undefined);
});

test('bindAssessmentQuizPanel handles add, edit, cancel, delete, written toggle and hides on lessons', async () => {
  const makeEl = fakeDom();
  const root = makeEl('section');
  const map = new Map();
  const names = ['add', 'written', 'empty', 'list', 'row', 'form', 'form-heading', 'prompt', 'seconds', 'capture', 'type', 'choice-fields', 'choices', 'correct', 'save', 'cancel'];
  const section = makeEl('section');
  map.set('[data-authoring-assessment-quiz]', section);
  for (const name of names) {
    const el = makeEl(name === 'correct' || name === 'type' ? 'select' : 'div');
    map.set('[data-authoring-quiz-' + name + ']', el);
  }
  const rowTemplate = map.get('[data-authoring-quiz-row]');
  rowTemplate.content = {
    cloneNode() {
      const prompt = makeEl('strong'), time = makeEl('span'), meta = makeEl('span'), editBtn = makeEl('button'), delBtn = makeEl('button');
      const row = makeEl('li');
      row._map = new Map([
        ['[data-authoring-quiz-row-prompt]', prompt],
        ['[data-authoring-quiz-row-time]', time],
        ['[data-authoring-quiz-row-meta]', meta],
        ['[data-authoring-quiz-row-edit]', editBtn],
        ['[data-authoring-quiz-row-delete]', delBtn]
      ]);
      row.editBtn = editBtn;
      row.delBtn = delBtn;
      return row;
    }
  };
  root._map = map;

  let currentItem = {id: 'a1', type: 'assignment', publication_state: 'draft', asset_id: 'vid-1', comments: []};
  let lastError = '';
  let lastStatus = '';
  const ac = new AbortController();
  const panel = bindAssessmentQuizPanel(root, {
    getItem: () => currentItem,
    getPlayerSeconds: () => 9,
    active: () => true,
    signal: ac.signal,
    onSavePatch: async patch => {
      currentItem = {...currentItem, ...patch};
      return currentItem;
    },
    onRefreshItem: updated => { currentItem = updated; panel.refresh(currentItem); },
    onError: msg => { lastError = msg; },
    onStatus: msg => { lastStatus = msg; }
  });

  // Hidden on lessons.
  panel.refresh({id: 'l1', type: 'lesson'});
  assert.equal(section.hidden, true);

  // Shown on assignments; open form, capture player time, cancel discards cleanly.
  panel.refresh(currentItem);
  assert.equal(section.hidden, false);
  map.get('[data-authoring-quiz-add]').dispatchEvent(new Event('click'));
  assert.equal(map.get('[data-authoring-quiz-form]').hidden, false);
  assert.equal(map.get('[data-authoring-quiz-seconds]').value, '9');
  map.get('[data-authoring-quiz-prompt]').value = 'Draft to cancel';
  map.get('[data-authoring-quiz-prompt]').dispatchEvent(new Event('input'));
  assert.equal(panel.isDirty(), true);
  map.get('[data-authoring-quiz-cancel]').dispatchEvent(new Event('click'));
  assert.equal(panel.isDirty(), false);
  assert.equal(currentItem.assessment, undefined);

  // Add and save a valid multiple-choice question.
  map.get('[data-authoring-quiz-add]').dispatchEvent(new Event('click'));
  map.get('[data-authoring-quiz-prompt]').value = 'Identify the sign';
  map.get('[data-authoring-quiz-choices]').value = 'Hello\nGoodbye';
  map.get('[data-authoring-quiz-choices]').dispatchEvent(new Event('input'));
  map.get('[data-authoring-quiz-correct]').value = '1';
  map.get('[data-authoring-quiz-save]').dispatchEvent(new Event('click'));
  await new Promise(r => setTimeout(r, 10));
  assert.equal(lastError, '');
  assert.equal(lastStatus, 'Quiz question saved.');
  assert.equal(currentItem.assessment.questions.length, 1);
  assert.equal(currentItem.assessment.questions[0].correct_choice, 1);
  assert.equal(currentItem.assessment.questions[0].timestamp_ms, 9000);

  // Toggle written_response_enabled.
  map.get('[data-authoring-quiz-written]').checked = true;
  map.get('[data-authoring-quiz-written]').dispatchEvent(new Event('change'));
  await new Promise(r => setTimeout(r, 10));
  assert.equal(currentItem.assessment.written_response_enabled, true);

  // Delete question.
  const firstRow = map.get('[data-authoring-quiz-list]').children[0];
  firstRow.delBtn.dispatchEvent(new Event('click'));
  await new Promise(r => setTimeout(r, 10));
  assert.equal(currentItem.assessment.questions.length, 0);

  panel.reset();
  assert.equal(section.hidden, true);
  ac.abort();
});

test('Classes adapter allows offline draft assignment edits, rejects missing/failed participation checks, and handles stale sessions after await', async () => {
  const storage = createMemoryClassStorage();
  const namespace = teacherClassNamespace({accountId: 'teacher-1', origin: 'http://localhost'});
  const store = createClassStore(namespace, {storage});

  const draftAssignment = {id: 'draft-a1', type: 'assignment', title: 'Draft Quiz', publication_state: 'draft', asset_id: 'v1', comments: []};
  draftAssignment.definition_revision = await definitionRevision(draftAssignment);
  const savedAssignment = {id: 'saved-a1', type: 'assignment', title: 'Saved Quiz', publication_state: 'published', asset_id: 'v1', comments: []};
  savedAssignment.definition_revision = await definitionRevision(savedAssignment);

  const savedCourse = {
    id: 'class-saved',
    title: 'Saved Class',
    timezone: 'UTC',
    deadline_time: '23:59',
    publication_state: 'published',
    starts_at: null,
    ends_at: null,
    revision: 1,
    units: [{id: 'u1', title: 'U1', publication_state: 'published', starts_at: null, ends_at: null, items: [savedAssignment]}]
  };

  let online = true;
  const adapter = createClassesAdapter({
    store,
    namespace,
    gate: {acquire: async () => true, release() {}, snapshot: () => ({active: true})},
    online: () => online,
    autosave: false,
    now: () => 5000,
    prepareSave: async rec => ({class_id: rec.class_id, base_revision: rec.revision, save_id: 's1', action: 'save', active: 1, teacher_bytes: new Uint8Array([1]), student_bytes: null}),
    transport: {
      readRevisions: async () => [{class_id: 'class-saved', revision: 1, active: 1, student_revision: 0}],
      readClass: async () => ({class_id: 'class-saved', revision: 1, active: 1, student_revision: 0, course: structuredClone(savedCourse)}),
      commitClass: async () => ({revision: 2, active: 1, student_revision: 0, accepted_at: 5000})
    }
  });

  await adapter.load();

  // Failed participation lookup leaves protected assignment untouched.
  const target = {accountId: 'teacher-1', classId: 'class-saved', unitId: 'u1', itemId: 'saved-a1', kind: 'assignment'};
  await assert.rejects(
    () => adapter.patchInstructionalContent(target, {description: 'Attempt'}, {
      verifyParticipation: async () => { throw new Error('Network down'); }
    }),
    err => err.code === 'PROTECTED_WRITE_DISABLED'
  );

  // Missing assignment row in participation response leaves protected assignment untouched.
  await assert.rejects(
    () => adapter.patchInstructionalContent(target, {description: 'Attempt'}, {
      verifyParticipation: async () => []
    }),
    err => err.code === 'PROTECTED_WRITE_DISABLED'
  );

  // Stale session after participation check aborts without mutating.
  let active = true;
  await assert.rejects(
    () => adapter.patchInstructionalContent(target, {description: 'Attempt'}, {
      isActive: () => active,
      verifyParticipation: async () => {
        active = false;
        return [{id: 'saved-a1', retained: false, authorized: [], started: []}];
      }
    }),
    err => err.code === 'STALE_SESSION'
  );

  // Local revision-0 draft class assignment can be edited offline without server participation check.
  online = false;
  await adapter.edit({type: 'create', kind: 'class', entity: {id: 'class-draft', title: 'Local Class'}});
  await adapter.edit({type: 'create', kind: 'unit', target_id: 'class-draft', entity: {id: 'u-draft', title: 'Local Unit'}});
  await adapter.edit({type: 'create', kind: 'assignment', target_id: 'u-draft', entity: {id: 'draft-a1', title: 'Local Quiz', asset_id: 'v1'}});
  const localQuiz = {
    type: 'quiz',
    written_response_enabled: false,
    questions: [{id: 'q1', timestamp_ms: 1000, type: 'multiple_choice', question: 'Local Q?', choices: ['Yes', 'No'], correct_choice: 0}]
  };
  const draftResult = await adapter.patchInstructionalContent(
    {accountId: 'teacher-1', classId: 'class-draft', unitId: 'u-draft', itemId: 'draft-a1', kind: 'assignment'},
    {assessment: localQuiz}
  );
  assert.equal(draftResult.replaced, false);
  assert.deepEqual(draftResult.item.assessment, localQuiz);
  await assert.rejects(() => adapter.edit({type: 'rename', target_id: 'missing-id', title: 'X'}));

  await adapter.close();
});

test('Classes adapter fresh participation checks allow unlocked in-place saves and authorized replacement on started assignments', async () => {
  const storage = createMemoryClassStorage();
  const namespace = teacherClassNamespace({accountId: 'teacher-1', origin: 'http://localhost'});
  const store = createClassStore(namespace, {storage});
  const savedAssignment = {
    id: 'saved-a1',
    type: 'assignment',
    title: 'Saved Quiz',
    publication_state: 'published',
    starts_at: null,
    ends_at: null,
    closes_at: null,
    asset_id: 'v1',
    description: 'Watch',
    comments: []
  };
  savedAssignment.definition_revision = await definitionRevision(savedAssignment);
  const savedCourse = {
    id: 'class-saved',
    title: 'Saved Class',
    timezone: 'UTC',
    deadline_time: '23:59',
    publication_state: 'published',
    starts_at: null,
    ends_at: null,
    revision: 1,
    units: [{id: 'u1', title: 'U1', publication_state: 'published', starts_at: null, ends_at: null, items: [savedAssignment]}]
  };
  let online = true;
  let rev = 1;
  const commits = [];
  const adapter = createClassesAdapter({
    store,
    namespace,
    gate: {acquire: async () => true, release() {}, snapshot: () => ({active: true})},
    online: () => online,
    autosave: true,
    now: () => 5000,
    prepareSave: async rec => ({class_id: rec.class_id, base_revision: rec.revision, save_id: 'save-' + commits.length, action: 'save', active: 1, teacher_bytes: new Uint8Array([1]), student_bytes: null}),
    transport: {
      readRevisions: async () => [{class_id: 'class-saved', revision: rev, active: 1, student_revision: 0}],
      readClass: async () => ({class_id: 'class-saved', revision: rev, active: 1, student_revision: 0, course: structuredClone(savedCourse)}),
      commitClass: async payload => {
        commits.push(payload);
        rev += 1;
        return {revision: rev, active: 1, student_revision: 0, accepted_at: 5000};
      }
    }
  });
  await adapter.load();
  const target = {accountId: 'teacher-1', classId: 'class-saved', unitId: 'u1', itemId: 'saved-a1', kind: 'assignment'};
  const quiz = {
    type: 'quiz',
    written_response_enabled: false,
    questions: [{id: 'q1', timestamp_ms: 2000, type: 'multiple_choice', question: 'Pick sign', choices: ['A', 'B'], correct_choice: 0}]
  };

  // Offline blocks protected write.
  online = false;
  await assert.rejects(
    () => adapter.patchInstructionalContent(target, {assessment: quiz}, {verifyParticipation: async () => [{id: 'saved-a1', retained: false, authorized: [], started: []}]}),
    err => err.code === 'PROTECTED_WRITE_DISABLED'
  );

  // Online unlocked saves in place and commits via autosave.
  online = true;
  const inPlace = await adapter.patchInstructionalContent(target, {assessment: quiz}, {
    verifyParticipation: async () => [{id: 'saved-a1', retained: false, authorized: ['s1'], started: []}]
  });
  assert.equal(inPlace.replaced, false);
  assert.equal(inPlace.unchanged, false);
  assert.equal(commits.length, 1);

  // Unchanged appendComment replay returns unchanged without committing.
  const firstComment = {id: 'c-1', timestamp: 1, parent_comment_id: null, comment_kind: 'text', body: 'Note', asset_id: null, status: 'published', created_at: 5000};
  await adapter.patchInstructionalContent(target, {appendComment: firstComment}, {
    verifyParticipation: async () => [{id: 'saved-a1', retained: false, authorized: ['s1'], started: []}]
  });
  const replay = await adapter.patchInstructionalContent(target, {appendComment: firstComment}, {
    verifyParticipation: async () => [{id: 'saved-a1', retained: false, authorized: ['s1'], started: []}]
  });
  assert.equal(replay.unchanged, true);
  assert.equal(commits.length, 2);

  // Participation started -> declined throws ASSIGNMENT_LOCKED; stale after confirm throws STALE_SESSION; confirmed creates replacement.
  await assert.rejects(
    () => adapter.patchInstructionalContent(target, {description: 'Updated'}, {
      verifyParticipation: async () => [{id: 'saved-a1', retained: true, authorized: ['s1'], started: ['s1']}],
      onReplacementRequired: async () => false
    }),
    err => err.code === 'ASSIGNMENT_LOCKED'
  );
  let active = true;
  await assert.rejects(
    () => adapter.patchInstructionalContent(target, {description: 'Updated'}, {
      isActive: () => active,
      verifyParticipation: async () => [{id: 'saved-a1', retained: true, authorized: ['s1'], started: ['s1']}],
      onReplacementRequired: async () => { active = false; return true; }
    }),
    err => err.code === 'STALE_SESSION'
  );
  const replaced = await adapter.patchInstructionalContent(target, {description: 'Updated'}, {
    verifyParticipation: async () => [{id: 'saved-a1', retained: true, authorized: ['s1'], started: ['s1']}],
    onReplacementRequired: async () => true,
    allocateReplacementId: () => 'replacement-v2'
  });
  assert.equal(replaced.replaced, true);
  assert.equal(replaced.item.id, 'replacement-v2');
  assert.equal(replaced.item.publication_state, 'draft');
  assert.equal(replaced.item.predecessor_id, 'saved-a1');
  assert.equal(replaced.originalItem.close_origin, 'manual_close');
  assert.equal(commits.length, 3);
  await adapter.close();
});

test('mountAuthoring exercises video checkpoint add, view, edit and delete in studio-authoring-editor', async () => {
  const makeEl = fakeDom();
  const prevDoc = globalThis.document;
  globalThis.document = {createElement: tag => makeEl(tag)};
  try {
    const controls = new Map();
    const list = Object.assign(makeEl('ol'), {
      querySelectorAll() { return this.children.map(r => r.button).filter(Boolean); }
    });
    const empty = makeEl('p');
    const rowTemplate = {
      content: {
        cloneNode() {
          const button = makeEl('button'), body = makeEl('div'), li = makeEl('li');
          li.button = button;
          li._map = new Map([['[data-authoring-select]', button], ['[data-authoring-body]', body]]);
          button.closest = () => li;
          return li;
        }
      }
    };
    const root = {
      hidden: true,
      inert: true,
      querySelector(sel) {
        if (sel === '[data-authoring-list]') return list;
        if (sel === '[data-authoring-empty]') return empty;
        if (sel === '[data-authoring-row]') return rowTemplate;
        if (sel === '[data-authoring-assessment-quiz]') return null;
        if (!controls.has(sel)) {
          const el = makeEl(sel.includes('correct') ? 'select' : 'div');
          if (sel === '[data-authoring-player]') el.currentTime = 7;
          controls.set(sel, el);
        }
        return controls.get(sel);
      }
    };

    let item = {id: 'a1', type: 'assignment', publication_state: 'draft', asset_id: 'vid-1', description: 'Watch', comments: []};
    let editorValue = {body: '', rich_text: []};
    let editorCallbacks = null;
    const session = await mountAuthoring(root, {
      source: {accountId: 'teacher-1', workspace: 'classes', documentId: 'c1', nodeId: 'a1'},
      canEdit: () => true,
      locks: {request: (name, _opts, cb) => cb({name})},
      backLabel: '← Back to Classes',
      breadcrumb: 'ASL 101 / U1 / Quiz',
      item,
      actions: {back: () => session.dispose()},
      editor: {
        getItem: () => item,
        savePatch: async patch => { item = {...item, ...patch}; return item; },
        canDelete: () => true,
        createEditor: opts => {
          editorCallbacks = opts;
          return {
            element: makeEl('div'),
            editor: {focus() {}},
            set(v) { editorValue = {body: v?.body || '', rich_text: v?.rich_text || []}; },
            read: () => editorValue,
            isValid: () => true,
            setDisabled() {},
            hasPending: () => false
          };
        },
        renderRichText: (target, instr) => { target.textContent = instr.body || ''; }
      }
    });

    // Select video prompt, open Add editor, enable quiz checkpoint, save.
    list.children[0].button.dispatchEvent(new Event('click'));
    controls.get('[data-authoring-text]').dispatchEvent(new Event('click'));
    const toggle = controls.get('[data-question-toggle]');
    toggle.checked = true;
    toggle.dispatchEvent(new Event('change'));
    assert.equal(editorCallbacks.canAttach(), false);
    const choices = controls.get('[data-question-choices]');
    choices.value = 'Wave\nNod';
    choices.dispatchEvent(new Event('input'));
    controls.get('[data-question-correct]').value = '0';
    editorValue = {body: 'Which sign?', rich_text: []};
    controls.get('[data-authoring-save]').dispatchEvent(new Event('click'));
    await new Promise(r => setTimeout(r, 15));
    assert.equal(item.comments.length, 1);
    assert.equal(item.comments[0].comment_kind, 'question');
    assert.equal(item.comments[0].question.correct_choice, 0);

    // Edit the checkpoint.
    controls.get('[data-authoring-edit]').dispatchEvent(new Event('click'));
    editorValue = {body: 'Updated checkpoint?', rich_text: []};
    choices.value = 'Wave\nNod\nPoint';
    choices.dispatchEvent(new Event('input'));
    controls.get('[data-question-correct]').value = '2';
    controls.get('[data-authoring-save]').dispatchEvent(new Event('click'));
    await new Promise(r => setTimeout(r, 15));
    assert.equal(item.comments[0].body, 'Updated checkpoint?');
    assert.equal(item.comments[0].question.correct_choice, 2);

    // Delete the checkpoint.
    controls.get('[data-authoring-delete]').dispatchEvent(new Event('click'));
    await new Promise(r => setTimeout(r, 15));
    assert.equal(item.comments.length, 0);
    session.dispose();
  } finally {
    globalThis.document = prevDoc;
  }
});

test('bindStudioAuthoringCallout keeps Edit in Studio visible and disabled with accessible reason in read-only mode and on ownership loss', async () => {
  const makeEl = fakeDom();
  const makeCallout = () => {
    const callout = makeEl('section');
    const p = makeEl('p');
    const btn = makeEl('button');
    callout._map = new Map([['p', p], ['[data-edit-studio]', btn]]);
    callout.remove = () => { callout.removed = true; };
    return {callout, p, btn};
  };
  const makeDialog = () => Object.assign(makeEl('dialog'), {closed: false, close() { this.closed = true; }});

  let editable = false;
  let launched = 0;
  const item = {id: 'l1', type: 'lesson', title: 'Lesson 1'};
  const unit = {id: 'u1', title: 'Unit 1', content_items: [item]};
  const course = {id: 'c1', title: 'ASL 101', units: [unit]};

  // Read-only: Edit in Studio is visible and disabled with accessible reason; clicking does nothing.
  const ro = makeCallout();
  const roDialog = makeDialog();
  const syncRo = bindStudioAuthoringCallout({
    callout: ro.callout,
    kind: 'lesson',
    item,
    unit,
    course,
    renameOnly: false,
    canEdit: () => editable,
    onEditInStudio: () => { launched++; },
    editInStudioDisabledReason: () => editable ? '' : 'This Classes tab is read-only.',
    dialog: roDialog
  });
  assert.equal(ro.btn.disabled, true);
  assert.equal(ro.btn.title, 'This Classes tab is read-only.');
  assert.equal(ro.btn['aria-description'], 'This Classes tab is read-only.');
  ro.btn.onclick();
  assert.equal(launched, 0);

  // Editable -> ownership loss disables launcher; restoring edit enables and launches.
  editable = true;
  syncRo();
  assert.equal(ro.btn.disabled, false);
  ro.btn.onclick();
  assert.equal(launched, 1);
  assert.equal(roDialog.closed, true);

  // Assignment copy and ineligible (linked / renameOnly) removal.
  const assignCallout = makeCallout();
  bindStudioAuthoringCallout({
    callout: assignCallout.callout,
    kind: 'assignment',
    item: {id: 'a1', type: 'assignment', title: 'A1'},
    unit,
    course,
    renameOnly: false,
    canEdit: () => false,
    onEditInStudio: null,
    editInStudioDisabledReason: 'Read-only workspace',
    dialog: makeDialog()
  });
  assert.match(assignCallout.p.textContent, /quiz checkpoints/);
  assert.equal(assignCallout.btn.disabled, true);

  const linkedCallout = makeCallout();
  bindStudioAuthoringCallout({
    callout: linkedCallout.callout,
    kind: 'lesson',
    item: {id: 'l2', type: 'lesson', library_id: 'lib-1'},
    unit,
    course,
    renameOnly: false,
    canEdit: () => true,
    onEditInStudio: () => {},
    editInStudioDisabledReason: null,
    dialog: makeDialog()
  });
  assert.equal(linkedCallout.callout.removed, true);

  // launchClassesAuthoringSource works with mount and retains legacy fallback when shouldMount returns false.
  let mounted = 0;
  let launchedLegacy = 0;
  await launchClassesAuthoringSource(
    {accountId: 'teacher-1', kind: 'lesson', classId: 'c1', unitId: 'u1', itemId: 'l1'},
    {
      current: () => ({accountId: 'teacher-1', editable: true, dashboard: {classes_teaching: [course]}, classStates: {c1: {revision: 1}}}),
      online: () => true,
      save: null,
      launch: null,
      mount: async () => { mounted++; return {mounted: true}; }
    }
  );
  await launchClassesAuthoringSource(
    {accountId: 'teacher-1', kind: 'lesson', classId: 'c1', unitId: 'u1', itemId: 'l1'},
    {
      current: () => ({accountId: 'teacher-1', editable: true, dashboard: {classes_teaching: [course]}, classStates: {c1: {revision: 1}}}),
      online: () => true,
      save: async () => {},
      launch: async () => { launchedLegacy++; },
      mount: async () => { mounted++; },
      shouldMount: () => false
    }
  );
  assert.equal(mounted, 1);
  assert.equal(launchedLegacy, 1);
  assert.equal(teacherClassBoundary([{publication_state: 'published', ends_at: 2000, units: []}], 1000), 2000);
  assert.equal(teacherClassBoundary([{publication_state: 'published', ends_at: 500, units: []}], 1000), null);
  assert.match(studioDisabledReason({editable: false, course, state: {}}), /read-only/i);
  assert.match(studioDisabledReason({editable: true, course: {archived_at: 1}, state: {}}), /Archived/);
  assert.match(studioDisabledReason({editable: true, course, state: {conflict: {reason: 'rev'}}}), /Resolve the save issue/);
  assert.equal(studioDisabledReason({editable: true, course, state: {revision: 1}}), '');
});
