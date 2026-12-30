import test from 'node:test';
import assert from 'node:assert/strict';
import {mountTeacherEvaluation} from '../../../web/teacher-studio-evaluation.js';
import {createRichTextParagraph} from '../../../shared/classes-data/studio-records.js';

function makeElement(tag, doc, id = '') {
  const attrs = new Map();
  const listeners = new Map();
  const classListSet = new Set();
  const el = {
    tagName: tag.toUpperCase(),
    id,
    className: '',
    textContent: '',
    value: '',
    type: '',
    name: '',
    checked: false,
    disabled: false,
    readOnly: false,
    hidden: false,
    title: '',
    dataset: {},
    children: [],
    parentElement: null,
    ownerDocument: doc,
    classList: {
      add(...cls) { for (const c of cls) classListSet.add(c); },
      remove(...cls) { for (const c of cls) classListSet.delete(c); },
      toggle(c, force) {
        if (force === undefined) {
          if (classListSet.has(c)) classListSet.delete(c); else classListSet.add(c);
        } else if (force) classListSet.add(c); else classListSet.delete(c);
      },
      contains(c) { return classListSet.has(c); }
    },
    get childNodes() { return this.children; },
    get firstChild() { return this.children[0] || null; },
    append(...nodes) {
      for (const n of nodes) {
        if (typeof n === 'object' && n) n.parentElement = this;
        this.children.push(n);
      }
    },
    prepend(...nodes) {
      for (const n of [...nodes].reverse()) {
        if (typeof n === 'object' && n) n.parentElement = this;
        this.children.unshift(n);
      }
    },
    after(...nodes) {
      const parent = this.parentElement;
      if (!parent) return;
      const idx = parent.children.indexOf(this);
      for (let i = 0; i < nodes.length; i += 1) {
        const n = nodes[i];
        if (typeof n === 'object' && n) n.parentElement = parent;
        parent.children.splice(idx + 1 + i, 0, n);
      }
    },
    insertBefore(node, ref) {
      if (typeof node === 'object' && node) node.parentElement = this;
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx >= 0) this.children.splice(idx, 0, node);
      else this.children.push(node);
      return node;
    },
    replaceChildren(...nodes) {
      this.children = [];
      this.append(...nodes);
    },
    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === 'id') this.id = String(v);
    },
    getAttribute(k) { return attrs.get(k) ?? null; },
    removeAttribute(k) { attrs.delete(k); },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = listeners.get(type) || [];
      listeners.set(type, arr.filter(f => f !== fn));
    },
    closest(sel) {
      let cur = this;
      while (cur) {
        if (sel === '.feedback-timestamp' && cur.classList.contains('feedback-timestamp')) return cur;
        if (sel === 'details' && cur.tagName === 'DETAILS') return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    },
    querySelectorAll(sel) {
      const out = [];
      const walk = node => {
        for (const ch of node.children || []) {
          if (!ch || typeof ch !== 'object') continue;
          if (matches(ch, sel)) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    },
    cloneNode() {
      return buildFeedbackTemplateClone(doc);
    },
    focus() {},
    pause() {},
    load() {},
    play() { return Promise.resolve(); },
    click() { if (typeof this.onclick === 'function') this.onclick(); }
  };
  Object.defineProperty(el, 'innerHTML', {
    set(html) {
      // Minimal parser for the quiz form blocks injected by teacher-studio-evaluation.js.
      el.children = [];
      if (html.includes('data-eval-quiz-format')) {
        const format = makeElement('select', doc); format.dataset.evalQuizFormat = '';
        const mc = makeElement('div', doc); mc.dataset.evalQuizMc = '';
        const choices = makeElement('textarea', doc); choices.dataset.evalQuizChoices = '';
        const correct = makeElement('select', doc); correct.dataset.evalQuizCorrect = '';
        mc.append(choices, correct);
        el.append(format, mc);
      } else if (html.includes('data-eval-quiz-student-prompt')) {
        const prompt = makeElement('p', doc); prompt.dataset.evalQuizStudentPrompt = '';
        const choices = makeElement('div', doc); choices.dataset.evalQuizStudentChoices = '';
        const text = makeElement('textarea', doc); text.dataset.evalQuizStudentText = '';
        const status = makeElement('p', doc); status.dataset.evalQuizStudentStatus = '';
        const submit = makeElement('button', doc); submit.dataset.evalQuizStudentSubmit = '';
        el.append(prompt, choices, text, status, submit);
      }
    },
    get() { return ''; }
  });
  return el;
}

function matches(el, sel) {
  if (!el || !el.classList) return false;
  if (sel.startsWith('#')) return el.id === sel.slice(1);
  if (sel.startsWith('.')) return el.classList.contains(sel.slice(1));
  if (sel.startsWith('[') && sel.endsWith(']')) {
    const inner = sel.slice(1, -1);
    if (inner === 'id') return Boolean(el.id);
    if (inner.startsWith('data-')) {
      const camel = inner.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      return Object.hasOwn(el.dataset, camel);
    }
  }
  return el.tagName === sel.toUpperCase();
}

function buildFeedbackTemplateClone(doc) {
  const aside = makeElement('aside', doc, 'feedback-panel');
  const resize = makeElement('div', doc, 'feedback-resize-handle');
  const closeBtn = makeElement('button', doc, 'close-feedback');
  const noFb = makeElement('div', doc, 'no-feedback');
  const editor = makeElement('div', doc, 'feedback-editor');
  const timeRow = makeElement('div', doc); timeRow.classList.add('feedback-timestamp');
  const timeLabel = makeElement('label', doc); timeLabel.textContent = 'Feedback at';
  const start = makeElement('input', doc, 'feedback-start');
  timeRow.append(timeLabel, start);
  const clipControls = makeElement('div', doc, 'feedback-clip-edit-controls');
  const upload = makeElement('button', doc, 'editor-upload');
  const record = makeElement('button', doc, 'editor-record');
  const lib = makeElement('button', doc, 'editor-library');
  clipControls.append(upload, record, lib);
  const clipPreview = makeElement('div', doc, 'feedback-clip-preview');
  const clipVideo = makeElement('video', doc, 'feedback-clip-video');
  const clipEmpty = makeElement('p', doc, 'feedback-clip-empty');
  clipPreview.append(clipVideo, clipEmpty);
  const attached = makeElement('div', doc, 'attached-clips');
  const textEditor = makeElement('div', doc, 'feedback-text-editor');
  const noteLabel = makeElement('label', doc, 'feedback-note-editor');
  const note = makeElement('textarea', doc, 'feedback-note');
  noteLabel.append(note);
  textEditor.append(noteLabel);
  const noteDisplay = makeElement('p', doc, 'feedback-note-display');
  const pubText = makeElement('div', doc, 'published-feedback-text');
  const pubNote = makeElement('textarea', doc, 'published-feedback-note');
  pubText.append(pubNote);
  const privDetails = makeElement('details', doc);
  const privNote = makeElement('textarea', doc, 'private-note');
  privDetails.append(privNote);
  const actionsRow = makeElement('div', doc);
  const done = makeElement('button', doc, 'done-feedback');
  const saveLib = makeElement('button', doc, 'feedback-save-library');
  const remove = makeElement('button', doc, 'remove-feedback');
  actionsRow.append(done, saveLib, remove);
  editor.append(timeRow, clipControls, clipPreview, attached, textEditor, noteDisplay, pubText, privDetails, actionsRow);
  aside.append(resize, closeBtn, noFb, editor);
  return aside;
}

test('cancelling student switch with unsaved quiz feedback keeps selection and saves strictly to Student A', async () => {
  const doc = {
    activeElement: null,
    createElement(tag) { return makeElement(tag, doc); },
    createTextNode(text) { return {nodeType: 3, textContent: text}; },
    getElementById(id) { return id === 'feedback-panel' ? buildFeedbackTemplateClone(doc) : null; },
    addEventListener() {},
    removeEventListener() {},
    querySelector() { return null; }
  };
  const root = makeElement('div', doc);
  const markers = makeElement('div', doc); markers.dataset.evaluationMarkers = '';
  const commentsCol = makeElement('aside', doc); commentsCol.classList.add('unit-comments');
  root.append(markers, commentsCol);

  const player = makeElement('video', doc);
  player.currentTime = 0;
  player.duration = 60;
  player.paused = true;

  const evaluation = mountTeacherEvaluation(root, {
    player,
    storage: {cachedPlaybackUrl: async () => '', bindPlayer: async () => {}},
    notify: () => {},
    allowAuthoring: true
  });

  const question = {
    id: 'q-written',
    owner: {scope: 'class', classId: 'c1', itemId: 'quiz-1'},
    authorId: 'teacher-1',
    authorRole: 'teacher',
    purpose: 'quizQuestion',
    videoInstanceId: 'vid-1',
    timestampMs: 6000,
    content: {richText: createRichTextParagraph('Explain the movement.'), videos: []},
    question: {format: 'written'},
    status: 'published',
    createdAt: 1000,
    updatedAt: 1000
  };

  const answersByStudent = new Map([
    ['student-A', {questionId: 'q-written', format: 'written', textAnswer: 'Student A answer'}],
    ['student-B', {questionId: 'q-written', format: 'written', textAnswer: 'Student B answer'}]
  ]);

  let selectedQuizStudentId = null;
  const savedDestinations = [];

  function syncEvaluationContext({reviewStudentId = selectedQuizStudentId} = {}) {
    const targetStudentId = reviewStudentId;
    return evaluation.open({
      key: JSON.stringify(['quiz-1', 'vid-1', targetStudentId]),
      title: 'Quiz',
      owner: {scope: 'class', classId: 'c1', itemId: 'quiz-1', studentId: targetStudentId},
      authorId: 'teacher-1',
      purpose: 'timedFeedback',
      isQuizReview: true,
      videoInstanceId: 'vid-1',
      entries: [question],
      canView: () => true,
      canEdit: () => true,
      getQuizAnswer: qId => (qId === 'q-written' ? answersByStudent.get(targetStudentId) : null),
      getQuizCorrectness: () => null,
      getQuestionFeedback: () => null,
      seek: () => true,
      save: async annotation => {
        savedDestinations.push({targetStudentId, ownerStudentId: annotation.owner.studentId});
        return {entries: [question], queued: false};
      }
    }, {show: false});
  }

  function selectQuizStudentForReview(studentId) {
    if (studentId === selectedQuizStudentId) return;
    if (!syncEvaluationContext({reviewStudentId: studentId})) return;
    selectedQuizStudentId = studentId;
  }

  const origConfirm = globalThis.confirm;
  let confirmCalls = 0;
  globalThis.confirm = () => {
    confirmCalls += 1;
    return false; // Teacher clicks Cancel!
  };
  try {
    // 1. Select Student A and open Student A's written answer
    selectQuizStudentForReview('student-A');
    assert.equal(selectedQuizStudentId, 'student-A');
    evaluation.showEntry('q-written');

    const studentTextEl = evaluation.panel.querySelector('[data-eval-quiz-student-text]');
    assert.equal(studentTextEl.value, 'Student A answer');

    // 2. Teacher begins typing feedback
    const feedbackNote = evaluation.panel.querySelector('#studio-evaluation-feedback-note');
    feedbackNote.value = 'Feedback meant only for Student A';
    feedbackNote.oninput();
    assert.equal(evaluation.hasPendingWork(), true);

    // 3-5. Teacher selects Student B -> Studio prompts -> Teacher clicks Cancel
    selectQuizStudentForReview('student-B');
    assert.equal(confirmCalls, 1);

    // 6. Selected student and displayed answer MUST remain Student A
    assert.equal(selectedQuizStudentId, 'student-A');
    assert.equal(studentTextEl.value, 'Student A answer');

    // 7. Teacher saves feedback -> save destination MUST be Student A (never Student B)
    const doneBtn = evaluation.panel.querySelector('#studio-evaluation-done-feedback');
    doneBtn.click();
    await new Promise(resolve => setTimeout(resolve, 10));

    assert.equal(savedDestinations.length, 1);
    assert.deepEqual(savedDestinations[0], {
      targetStudentId: 'student-A',
      ownerStudentId: 'student-A'
    });
  } finally {
    globalThis.confirm = origConfirm;
    evaluation.destroy();
  }
});
