import test from 'node:test';
import assert from 'node:assert/strict';
import {mountAuthoring} from '../../web/studio-authoring.js';
import {libraryNode} from '../../web/classes-data/library-catalog.js';
import {instantiateFromLibrary} from '../../shared/classes-data/library-model.js';

function fakeShell() {
  const controls = new Map();
  const makeControl = () => Object.assign(new EventTarget(), {
    focus() {},
    dataset: {},
    setAttribute(name, value) { this[name] = value; }
  });
  const list = {rows: [], replaceChildren() { this.rows = []; }, append(row) { this.rows.push(row); }};
  const empty = {hidden: true};
  const template = {
    content: {
      cloneNode() {
        const button = makeControl(), body = {};
        return {button, body, querySelector(key) { return key.includes('-select') ? button : body; }};
      }
    }
  };
  const root = {
    querySelector(key) {
      if (key.includes('-list')) return list;
      if (key.includes('-empty')) return empty;
      if (key.includes('-row')) return template;
      if (!controls.has(key)) controls.set(key, makeControl());
      return controls.get(key);
    }
  };
  return {root, list, empty};
}

test('Authoring item adapter maps prompts, study comments, drafts, copies and excludes unrelated records', async () => {
  const {authoringItemInstructions, authoringInstructionRows} = await import('../../web/studio-authoring-instructions.js');

  // Blank, non-item, non-instructional and linked items produce no rows.
  assert.deepEqual(authoringItemInstructions(null), []);
  assert.deepEqual(authoringItemInstructions(undefined), []);
  assert.deepEqual(authoringItemInstructions({id: 'c1', type: 'class', description: 'Ignored'}), []);
  assert.deepEqual(authoringItemInstructions({id: 'u1', library_type: 'unit', description: 'Ignored'}), []);
  assert.deepEqual(authoringItemInstructions({
    id: 'l-blank',
    type: 'lesson',
    title: 'Blank lesson',
    publication_state: 'draft',
    description: [{type: 'p', children: [{type: 'text', text: '   '}]}],
    asset_id: null,
    comments: []
  }), []);
  assert.deepEqual(authoringItemInstructions({
    id: 'l-whitespace',
    type: 'lesson',
    description: '   ',
    asset_id: '  '
  }), []);
  assert.deepEqual(authoringItemInstructions({
    id: 'a-linked',
    type: 'assignment',
    library_id: 'lib-1',
    reuse_mode: 'link',
    description: 'Linked prompt',
    comments: [{id: 'c1', body: 'Should not load from link'}]
  }), []);
  assert.deepEqual(authoringItemInstructions({
    id: 'a-linked-source',
    type: 'assignment',
    source: {mode: 'link', library_id: 'lib-1'},
    description: 'Source link'
  }), []);
  assert.deepEqual(authoringItemInstructions({
    id: 'a-linked-implicit',
    type: 'assignment',
    library_id: 'lib-1',
    description: 'Implicit link'
  }), []);

  // Text-only prompt (string and rich text) and attachment-only rich text.
  const textLesson = {
    id: 'lesson-1',
    type: 'lesson',
    title: 'Fingerspelling',
    publication_state: 'draft',
    description: 'Watch carefully and practice.',
    comments: []
  };
  assert.deepEqual(authoringItemInstructions(textLesson), [{
    id: '__prompt__',
    is_prompt: true,
    is_study_material: true,
    status: 'draft',
    asset_id: null,
    body: 'Watch carefully and practice.'
  }]);
  assert.deepEqual(authoringInstructionRows(authoringItemInstructions(textLesson)), [{
    id: '__prompt__',
    label: 'Text instruction 1',
    preview: 'Watch carefully and practice.'
  }]);

  const attachmentOnly = {
    id: 'lesson-att',
    type: 'lesson',
    publication_state: 'published',
    description: [{
      type: 'p',
      children: [{type: 'attachment', id: 'attachment:11111111-1111-1111-1111-111111111111', name: 'rubric.pdf', size: 256, created_at: 1}]
    }]
  };
  assert.equal(authoringItemInstructions(attachmentOnly).length, 1);
  assert.equal(authoringItemInstructions(attachmentOnly)[0].id, '__prompt__');
  assert.equal(authoringItemInstructions(attachmentOnly)[0].asset_id, null);

  const attachmentWithVideo = {
    id: 'assign-att-vid',
    is_assignment: true,
    asset_id: 'vid-att',
    description: attachmentOnly.description
  };
  assert.deepEqual(authoringInstructionRows(authoringItemInstructions(attachmentWithVideo)), [{
    id: '__prompt__',
    label: 'Video instruction 1',
    preview: 'Assignment video prompt'
  }]);

  // Video-only prompts distinguish lesson vs assignment and ignore whitespace-only rich text.
  const lessonVideo = {
    id: 'lesson-v',
    type: 'lesson',
    publication_state: 'published',
    description_rich: [{type: 'p', children: [{type: 'text', text: '   '}]}],
    video_asset_id: 'vid-lesson'
  };
  assert.deepEqual(authoringInstructionRows(authoringItemInstructions(lessonVideo)), [{
    id: '__prompt__',
    label: 'Video instruction 1',
    preview: 'Lesson video'
  }]);

  const assignmentVideo = {
    id: 'assign-v',
    library_type: 'assignment',
    asset_id: 'vid-assign'
  };
  assert.deepEqual(authoringInstructionRows(authoringItemInstructions(assignmentVideo)), [{
    id: '__prompt__',
    label: 'Video instruction 1',
    preview: 'Assignment video prompt'
  }]);

  // Video + rich text prompt uses the rich text preview.
  const videoAndText = {
    id: 'assign-vt',
    type: 'assignment',
    asset_id: 'vid-1',
    description_rich: [{type: 'p', children: [{type: 'text', text: ' Sign   slowly '}]}]
  };
  assert.deepEqual(authoringInstructionRows(authoringItemInstructions(videoAndText)), [{
    id: '__prompt__',
    label: 'Video instruction 1',
    preview: 'Sign slowly'
  }]);

  // Preserves order, stable IDs, teacher-visible drafts, deduplicates prompt/comment IDs,
  // and excludes discussion replies, submissions, feedback, and quiz answers.
  const classesAssignment = {
    id: 'assign-1',
    type: 'assignment',
    title: 'Dialogue',
    publication_state: 'published',
    description: [{type: 'p', children: [{type: 'text', text: 'Opening prompt'}]}],
    asset_id: null,
    assessment: {
      type: 'quiz',
      written_response_enabled: false,
      questions: [{id: 'q1', timestamp_ms: 1000, type: 'multiple_choice', question: 'Q?', choices: ['A', 'B'], correct_choice: 1}]
    },
    teacher_comments: [{id: 'disc-1', body: 'Discussion clarification', is_teacher: true}],
    student_threads: [{
      student_id: 'stu-1',
      comments: [{id: 'sub-1', body: 'Student response'}],
      teacher_replies: [{id: 'rep-1', target_comment_id: 'sub-1', body: 'Teacher reply'}],
      teacher_evaluations: [{target_comment_id: 'sub-1', feedback: [{id: 'fb-1', body: 'Private feedback'}]}]
    }],
    submissions: [{id: 'sub-2', body: 'Legacy submission'}],
    teacher_replies: [{id: 'rep-2', body: 'Top-level reply'}],
    feedback: [{id: 'fb-2', body: 'Top-level feedback'}],
    quiz_answers: [{id: 'qa-1', body: 'Answer A'}],
    comments: [
      null,
      {id: '  ', body: 'Blank id'},
      {id: '__prompt__', body: 'Duplicate prompt id should be dropped'},
      {id: 'study-z', status: 'draft', body: 'Teacher draft note', feedback: [{id: 'hidden-fb'}], teacher_replies: [{id: 'hidden-rep'}]},
      {id: 'study-z', status: 'published', body: 'Duplicate study id should be dropped'},
      {id: 'study-a', video_asset_id: 'vid-study', rich_text: [{type: 'p', children: [{type: 'text', text: 'Model signing'}]}]},
      {id: 'bad-student', is_teacher: false, body: 'Student comment'},
      {id: 'bad-disc', is_study_material: false, body: 'Non-study comment'},
      {id: 'bad-reply', target_comment_id: 'sub-1', body: 'Reply'},
      {id: 'bad-reply2', replyStudentId: 'stu-1', body: 'Reply 2'},
      {id: 'bad-stu', student_id: 'stu-1', body: 'Student record'},
      {id: 'bad-kind-reply', comment_kind: 'reply', body: 'Kind reply'},
      {id: 'bad-kind-sub', comment_kind: 'submission', body: 'Kind submission'},
      {id: 'bad-kind-fb', comment_kind: 'feedback', body: 'Kind feedback'},
      {id: 'bad-kind-qa', comment_kind: 'quiz_answer', body: 'Kind quiz answer'},
      {id: 'study-b', body: 42}
    ]
  };
  const snapshotBefore = structuredClone(classesAssignment);
  const adapted = authoringItemInstructions(classesAssignment);
  assert.deepEqual(classesAssignment, snapshotBefore, 'Adapter must not mutate input item');
  assert.deepEqual(adapted.map(c => ({id: c.id, status: c.status, asset_id: c.asset_id, is_prompt: c.is_prompt})), [
    {id: '__prompt__', status: 'published', asset_id: null, is_prompt: true},
    {id: 'study-z', status: 'draft', asset_id: null, is_prompt: false},
    {id: 'study-a', status: 'published', asset_id: 'vid-study', is_prompt: false},
    {id: 'study-b', status: 'published', asset_id: null, is_prompt: false}
  ]);
  assert.equal('feedback' in adapted[1], false);
  assert.equal('teacher_replies' in adapted[1], false);
  assert.deepEqual(authoringInstructionRows(adapted), [
    {id: '__prompt__', label: 'Text instruction 1', preview: 'Opening prompt'},
    {id: 'study-z', label: 'Text instruction 2', preview: 'Teacher draft note'},
    {id: 'study-a', label: 'Video instruction 3', preview: 'Model signing'},
    {id: 'study-b', label: 'Text instruction 4', preview: ''}
  ]);

  // Real Library document shapes: standalone, nested via libraryNode, and copied into Classes.
  const libraryAssignment = {
    id: 'lib-assign-1',
    library_type: 'assignment',
    title: 'Library Assignment',
    tags: [],
    favorite: false,
    revision: 2,
    description: [{type: 'p', children: [{type: 'text', text: 'Library prompt'}]}],
    asset_id: 'lib-vid-1',
    comments: [
      {id: 'lib-c1', status: 'draft', body: 'Library draft note'},
      {id: 'lib-c2', body: 'Library published note'}
    ],
    quiz: {
      written_response_enabled: false,
      questions: [{id: 'q1', timestamp_ms: 500, type: 'multiple_choice', question: 'Pick', choices: ['One', 'Two'], correct_choice: 0}]
    }
  };
  assert.deepEqual(authoringInstructionRows(authoringItemInstructions(libraryAssignment)), [
    {id: '__prompt__', label: 'Video instruction 1', preview: 'Library prompt'},
    {id: 'lib-c1', label: 'Text instruction 2', preview: 'Library draft note'},
    {id: 'lib-c2', label: 'Text instruction 3', preview: 'Library published note'}
  ]);

  const unitLibraryEntry = {
    id: 'lib-unit-1',
    library_type: 'unit',
    title: 'Unit Template',
    tags: [],
    favorite: false,
    revision: 1,
    items: [{
      id: 'nested-lesson-1',
      slot_id: 'slot-1',
      type: 'lesson',
      title: 'Nested Lesson',
      comments: [{id: 'nested-c1', body: 'Nested study comment'}]
    }]
  };
  const nestedNode = libraryNode(unitLibraryEntry, 'nested-lesson-1');
  assert.deepEqual(authoringInstructionRows(authoringItemInstructions(nestedNode)), [
    {id: 'nested-c1', label: 'Text instruction 1', preview: 'Nested study comment'}
  ]);

  const copied = await instantiateFromLibrary(libraryAssignment, {
    mode: 'copy',
    parentCourseId: 'class-1',
    parentOccurrenceId: 'unit-1'
  });
  assert.equal(copied.type, 'assignment');
  assert.deepEqual(authoringInstructionRows(authoringItemInstructions(copied)), [
    {id: '__prompt__', label: 'Video instruction 1', preview: 'Library prompt'},
    {id: 'lib-c1', label: 'Text instruction 2', preview: 'Library draft note'},
    {id: 'lib-c2', label: 'Text instruction 3', preview: 'Library published note'}
  ]);
  const copiedWithProvenance = {...copied, library_id: 'lib-assign-1', reuse_mode: 'copy'};
  assert.deepEqual(authoringInstructionRows(authoringItemInstructions(copiedWithProvenance)), [
    {id: '__prompt__', label: 'Video instruction 1', preview: 'Library prompt'},
    {id: 'lib-c1', label: 'Text instruction 2', preview: 'Library draft note'},
    {id: 'lib-c2', label: 'Text instruction 3', preview: 'Library published note'}
  ]);
});

test('mountAuthoring accepts optional item input and uses explicit instructions when supplied', async () => {
  const {root, list, empty} = fakeShell();
  const calls = [];
  const baseOptions = {
    source: {accountId: 'teacher', workspace: 'classes', documentId: 'c1', nodeId: 'l1'},
    locks: {request: (name, opts, grant) => grant({name})},
    canEdit: () => true,
    actions: {select: call => calls.push(call)}
  };

  const session = await mountAuthoring(root, {
    ...baseOptions,
    item: {
      id: 'l1',
      type: 'lesson',
      description: 'First prompt',
      comments: [{id: 'c1', status: 'draft', body: 'Draft comment'}]
    }
  });
  assert.equal(empty.hidden, true);
  assert.deepEqual(list.rows.map(r => r.button.dataset.authoringId), ['__prompt__', 'c1']);
  list.rows[1].button.dispatchEvent(new Event('click'));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].id, 'c1');
  session.dispose();
  assert.equal(list.rows.length, 0);

  const blankSession = await mountAuthoring(root, {
    ...baseOptions,
    item: {id: 'l2', type: 'lesson', comments: []}
  });
  assert.equal(empty.hidden, false);
  assert.equal(list.rows.length, 0);
  blankSession.dispose();

  const overrideSession = await mountAuthoring(root, {
    ...baseOptions,
    instructions: [{id: 'explicit-1', label: 'Text instruction 1', preview: 'Explicit'}],
    item: {id: 'l1', type: 'lesson', description: 'Ignored when instructions supplied'}
  });
  assert.deepEqual(list.rows.map(r => r.button.dataset.authoringId), ['explicit-1']);
  overrideSession.dispose();
});
