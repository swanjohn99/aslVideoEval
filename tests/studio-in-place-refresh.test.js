import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {mountStudentAssignmentReview} from '../web/student-assignment-review.js';
import {mountWrittenResponse} from '../web/written-response.js';

function createMockElement(tag, ownerDoc) {
  const listeners = new Map();
  const children = [];
  const el = {
    tagName: tag.toUpperCase(),
    ownerDocument: ownerDoc,
    dataset: {},
    style: {},
    classList: {
      classes: new Set(),
      add(...names) { names.forEach(n => this.classes.add(n)); },
      remove(...names) { names.forEach(n => this.classes.delete(n)); },
      toggle(name, force) {
        if (force === undefined) {
          if (this.classes.has(name)) { this.classes.delete(name); return false; }
          this.classes.add(name); return true;
        }
        if (force) this.classes.add(name); else this.classes.delete(name);
        return force;
      },
      contains(n) { return this.classes.has(n); }
    },
    hidden: false,
    disabled: false,
    readOnly: false,
    value: '',
    paused: true,
    isConnected: true,
    _text: '',
    get textContent() { return this._text; },
    set textContent(v) { this._text = String(v ?? ''); children.length = 0; },
    children,
    setAttribute(k, v) { this['attr_' + k] = String(v); },
    append(...nodes) { children.push(...nodes); },
    replaceChildren(...nodes) { children.length = 0; children.push(...nodes); },
    addEventListener(evt, fn) {
      if (!listeners.has(evt)) listeners.set(evt, new Set());
      listeners.get(evt).add(fn);
    },
    removeEventListener(evt, fn) { listeners.get(evt)?.delete(fn); },
    dispatch(evt) { for (const fn of [...(listeners.get(evt) || [])]) fn({}); },
    querySelectorAll() { return []; },
    querySelector() { return null; },
    click() { this.onclick?.(); }
  };
  return el;
}

function setupMockDom() {
  const docListeners = new Map();
  const winListeners = new Map();
  const localMap = new Map();
  let activeElement = null;
  const doc = {
    hidden: false,
    visibilityState: 'visible',
    get activeElement() { return activeElement; },
    set activeElement(v) { activeElement = v; },
    createElement(tag) { return createMockElement(tag, doc); },
    addEventListener(evt, fn) {
      if (!docListeners.has(evt)) docListeners.set(evt, new Set());
      docListeners.get(evt).add(fn);
    },
    removeEventListener(evt, fn) { docListeners.get(evt)?.delete(fn); }
  };
  const win = {
    addEventListener(evt, fn) {
      if (!winListeners.has(evt)) winListeners.set(evt, new Set());
      winListeners.get(evt).add(fn);
    },
    removeEventListener(evt, fn) { winListeners.get(evt)?.delete(fn); },
    emit(evt) { for (const fn of [...(winListeners.get(evt) || [])]) fn({}); }
  };
  const prev = {
    document: globalThis.document,
    window: globalThis.window,
    localStorage: globalThis.localStorage
  };
  globalThis.document = doc;
  globalThis.window = win;
  globalThis.localStorage = {
    getItem: k => localMap.get(k) ?? null,
    setItem: (k, v) => { localMap.set(k, String(v)); },
    removeItem: k => { localMap.delete(k); }
  };
  return {
    doc, win, localMap,
    restore() {
      globalThis.document = prev.document;
      globalThis.window = prev.window;
      globalThis.localStorage = prev.localStorage;
    }
  };
}

test('student-assignment-review verify() re-renders in place when teacher releases new review content', async t => {
  const dom = setupMockDom();
  t.after(() => dom.restore());

  const realNow = Date.now;
  let now = 1_000_000;
  Date.now = () => now;
  t.after(() => { Date.now = realNow; });

  const root = createMockElement('div', dom.doc);
  let reviewPayload = {
    assignment_id: 'a1',
    content_revision_id: 'rev1',
    bundle_id: 'b1',
    corrections_released: false,
    mode: 'historical',
    definition: {title: 'ASL Review', description: [], questions: [], video_asset_id: null},
    responses: {text: 'My answer', answers: [], video_asset_id: null},
    written_feedback: null,
    feedback: null
  };
  const storage = {
    user: {id: 's1'},
    async request() { return structuredClone(reviewPayload); }
  };

  await mountStudentAssignmentReview(root, {id: 'a1'}, storage, reviewPayload);
  assert.ok(root.children.some(c => c.textContent === 'Your accepted responses are shown below. Corrections have not been released.'));

  // Simulate teacher releasing written feedback while tab is idle in background
  reviewPayload = {
    ...reviewPayload,
    corrections_released: true,
    written_feedback: {text: 'Great signing clarity!'}
  };
  now += 6_000;
  dom.win.emit('focus');
  await new Promise(r => setTimeout(r, 10));

  assert.ok(root.children.some(c => c.textContent === 'Great signing clarity!'), 'verify() must re-mount updated feedback without F5');
});

test('mountWrittenResponse reacts to studentResponseStore changes without clobbering active typing', async t => {
  const dom = setupMockDom();
  t.after(() => dom.restore());

  const root = createMockElement('div', dom.doc);
  let serverRecord = {
    server: {
      student_revision: 1,
      locked: false,
      submitted_data: {written: {text: 'Submitted v1'}},
      published_feedback_data: null
    }
  };
  const subscribers = new Set();
  const studentResponseStore = {
    subscribe(fn) { subscribers.add(fn); return () => subscribers.delete(fn); },
    async getResponse() { return structuredClone(serverRecord); }
  };

  await mountWrittenResponse(root, {
    assignment: {id: 'a1', class_id: 'c1', definition_revision: 'v1', class_blobs: true},
    accountId: 's1',
    studentResponseStore
  });

  const pane = root.children[0];
  const textarea = pane.children.find(c => c.tagName === 'TEXTAREA');
  const submitBtn = pane.children.find(c => c.dataset?.writtenSubmit === 'true');
  const feedbackSection = pane.children.find(c => c.dataset?.writtenFeedback === 'true');
  assert.equal(textarea.value, 'Submitted v1');
  assert.equal(submitBtn.disabled, false);

  // User starts typing a local draft
  dom.doc.activeElement = textarea;
  textarea.value = 'Unsaved local draft text';
  textarea.oninput();

  // Teacher locks assignment and publishes feedback remotely
  serverRecord = {
    server: {
      student_revision: 1,
      locked: true,
      submitted_data: {written: {text: 'Submitted v1'}},
      published_feedback_data: {written: 'Published feedback from teacher'}
    }
  };
  for (const fn of subscribers) fn({assignmentIds: ['a1'], reason: 'sync'});
  await new Promise(r => setTimeout(r, 10));

  assert.equal(textarea.value, 'Unsaved local draft text', 'must not clobber student active typing');
  assert.equal(textarea.readOnly, true);
  assert.equal(submitBtn.disabled, true);
  assert.equal(feedbackSection.hidden, false);
  assert.ok(feedbackSection.children.some(c => c.textContent === 'Published feedback from teacher'));
});

test('Studio discussion, quiz, classes view, and app shell implement non-destructive in-place updates', async () => {
  const [discussionSrc, quizSrc, classesViewSrc, appSrc] = await Promise.all([
    '../web/unit-discussion.js',
    '../web/quiz-student.js',
    '../web/classes-data/student-classes-view.js',
    '../web/app.js'
  ].map(p => readFile(new URL(p, import.meta.url), 'utf8')));

  // unit-discussion: center stage updates for edited comments, reset on removal, overlay cleanup, scroll preserved, 409 reloads
  assert.match(discussionSrc, /const prevScrollTop = list\.scrollTop;[\s\S]*?list\.scrollTop = prevScrollTop;/);
  assert.match(discussionSrc, /resetStageToPrompt\('The comment you were viewing is no longer available\.'\)/);
  assert.doesNotMatch(discussionSrc, /if\(focusedComment&&lockedInstruction\(focusedComment\)&&!\$\('\[data-focused-text\]'\)\.hidden\)/);
  assert.match(discussionSrc, /if \(!editingKey\) \{[\s\S]*?const hasText = renderStageText\(nextFocused\);/);
  assert.match(discussionSrc, /activeReplyOverlay\?\.replyId[\s\S]*?closeReplyOverlay\(\)/);
  assert.match(discussionSrc, /error\?\.status === 409[\s\S]*?loadComments\(\{force: true\}\)/);
  assert.match(discussionSrc, /updateEntry\(next\)/);
  assert.match(discussionSrc, /syncSilent\(manifest = null\)/);

  // quiz-student: feedback slot and reactive response subscription
  assert.match(quizSrc, /data-quiz-feedback/);
  assert.match(quizSrc, /storage\.studentResponseStore\?\.subscribe/);

  // student-classes-view: focus & foreground visibility triggers silent refresh
  assert.match(classesViewSrc, /window\.addEventListener\('focus',onFocus\)/);
  assert.match(classesViewSrc, /document\.visibilityState==='hidden'[\s\S]*?refreshAll\(\{maxAgeMs:SYNC_FOREGROUND_MAX_AGE_MS,silent:true\}\)/);

  // app.js: in-place workspace update, toggleTeacherContent re-expand sync, live sync target & handler
  assert.match(appSrc, /function applyCloudWorkspaceInPlace\(fresh\)/);
  assert.match(appSrc, /studioLiveSync\?\.trigger\?\.\('reexpand'\)/);
  assert.match(appSrc, /createStudioLiveSync\(\{\s*getTarget:\s*getStudioLiveSyncTarget,\s*onSync:\s*handleStudioLiveSync\s*\}\)/);
});
