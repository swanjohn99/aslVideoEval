import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {setImmediate as settle} from 'node:timers/promises';

import {mountStudentQuiz} from '../../web/quiz-student.js';
import {mountAuthoringQuiz} from '../../web/studio-authoring-quiz.js';
import {
  bindAssessmentQuizPanel,
  buildAssignmentTypeSwitchPatch,
  discardTimedInstructionsForQuiz,
  quizSwitchBlocker
} from '../../web/studio-question-controls.js';
import {createTimedMarkerPlayback, renderTimedMarkers} from '../../web/studio-timed-markers.js';
import {
  mountTeacherEvaluation,
  renderEvaluationMarkers
} from '../../web/teacher-studio-evaluation.js';

function saveGlobals(keys) {
  const saved = new Map();
  for (const key of keys) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  return () => {
    for (const [key, desc] of saved) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete globalThis[key];
    }
  };
}

function makeNode(tag = 'div', doc = null) {
  const attrs = new Map();
  const classes = new Set();
  const listeners = new Map();
  const datasetStore = {};
  let textVal = '';
  let ownerDoc = doc;

  const node = {
    nodeType: 1,
    isConnected: true,
    tagName: String(tag).toUpperCase(),
    nodeName: String(tag).toUpperCase(),
    id: '',
    name: '',
    type: '',
    value: '',
    title: '',
    htmlFor: '',
    placeholder: '',
    href: '',
    src: '',
    max: '1',
    checked: false,
    disabled: false,
    hidden: false,
    open: false,
    readOnly: false,
    paused: true,
    seeking: false,
    currentTime: 0,
    duration: 30,
    files: [],
    parentElement: null,
    children: [],
    style: {
      cssText: '',
      display: '',
      removeProperty(name) { delete this[name]; }
    },
    onclick: null,
    onchange: null,
    oninput: null,
    get ownerDocument() { return ownerDoc || globalThis.document; },
    set ownerDocument(d) { ownerDoc = d; },
    get childNodes() { return this.children; },
    get firstElementChild() { return this.children[0] || null; },
    get lastElementChild() { return this.children.at(-1) || null; },
    get textContent() { return textVal; },
    set textContent(v) { textVal = String(v ?? ''); },
    get className() { return [...classes].join(' '); },
    set className(v) {
      classes.clear();
      String(v || '').split(/\s+/).filter(Boolean).forEach(c => classes.add(c));
    },
    classList: {
      add(...cs) { cs.forEach(c => classes.add(c)); },
      remove(...cs) { cs.forEach(c => classes.delete(c)); },
      toggle(c, force) {
        const on = force === undefined ? !classes.has(c) : Boolean(force);
        if (on) classes.add(c);
        else classes.delete(c);
        return on;
      },
      contains(c) { return classes.has(c); }
    },
    dataset: new Proxy(datasetStore, {
      set(target, prop, val) {
        target[prop] = String(val);
        attrs.set('data-' + String(prop).replace(/[A-Z]/g, m => '-' + m.toLowerCase()), String(val));
        return true;
      },
      deleteProperty(target, prop) {
        delete target[prop];
        attrs.delete('data-' + String(prop).replace(/[A-Z]/g, m => '-' + m.toLowerCase()));
        return true;
      },
      get(target, prop) {
        return target[prop];
      }
    }),
    setAttribute(k, v) {
      const s = String(v);
      attrs.set(k, s);
      if (k === 'id') this.id = s;
      if (k === 'name') this.name = s;
      if (k === 'type') this.type = s;
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        datasetStore[camel] = s;
      }
    },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    hasAttribute(k) { return attrs.has(k); },
    removeAttribute(k) {
      attrs.delete(k);
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        delete datasetStore[camel];
      }
    },
    toggleAttribute(k, force) {
      const on = force === undefined ? !attrs.has(k) : Boolean(force);
      if (on) attrs.set(k, '');
      else attrs.delete(k);
      return on;
    },
    append(...items) {
      for (const item of items) {
        if (typeof item === 'string') {
          textVal += item;
          continue;
        }
        if (!item) continue;
        if (item.nodeType === 11) {
          for (const ch of [...item.children]) this.append(ch);
          continue;
        }
        item.parentElement = this;
        if (!item.ownerDocument && ownerDoc) item.ownerDocument = ownerDoc;
        this.children.push(item);
      }
    },
    prepend(...items) {
      for (const item of [...items].reverse()) {
        if (!item || typeof item === 'string') continue;
        item.parentElement = this;
        this.children.unshift(item);
      }
    },
    after(...items) {
      const parent = this.parentElement;
      if (!parent) return;
      const idx = parent.children.indexOf(this);
      if (idx < 0) return;
      const nodes = items.filter(x => x && typeof x !== 'string');
      for (const n of nodes) n.parentElement = parent;
      parent.children.splice(idx + 1, 0, ...nodes);
    },
    replaceChildren(...items) {
      for (const ch of this.children) ch.parentElement = null;
      this.children.length = 0;
      this.append(...items);
    },
    remove() {
      const parent = this.parentElement;
      if (!parent) return;
      const idx = parent.children.indexOf(this);
      if (idx >= 0) parent.children.splice(idx, 1);
      this.parentElement = null;
    },
    addEventListener(type, fn, opts) {
      if (opts?.signal?.aborted) return;
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push({fn, once: Boolean(opts?.once)});
      opts?.signal?.addEventListener('abort', () => this.removeEventListener(type, fn), {once: true});
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type);
      if (!list) return;
      listeners.set(type, list.filter(entry => entry.fn !== fn));
    },
    dispatchEvent(event) {
      const evt = typeof event === 'string'
        ? {type: event, target: this, currentTarget: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}}
        : {target: this, currentTarget: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...event};
      const list = [...(listeners.get(evt.type) || [])];
      for (const entry of list) {
        entry.fn(evt);
        if (entry.once) this.removeEventListener(evt.type, entry.fn);
      }
      return !evt.defaultPrevented;
    },
    click() {
      this.onclick?.({type: 'click', target: this, currentTarget: this, preventDefault() {}, stopPropagation() {}});
      this.dispatchEvent('click');
    },
    focus() {
      if (this.ownerDocument) this.ownerDocument.activeElement = this;
    },
    showModal() { this.open = true; },
    close() {
      const wasOpen = this.open;
      this.open = false;
      if (wasOpen) this.dispatchEvent('close');
    },
    play() {
      this.paused = false;
      this.dispatchEvent('play');
      return Promise.resolve();
    },
    pause() {
      this.paused = true;
      this.dispatchEvent('pause');
    },
    load() {},
    matches(selector) {
      return selector.split(',').map(s => s.trim()).some(part => {
        const tokens = part.match(/#[A-Za-z0-9_-]+|\.[A-Za-z0-9_-]+|\[[^\]]+\]|[A-Za-z][A-Za-z0-9_-]*/g);
        if (!tokens || !tokens.length) return false;
        return tokens.every(tok => {
          if (tok.startsWith('#')) return this.id === tok.slice(1);
          if (tok.startsWith('.')) return classes.has(tok.slice(1));
          const attrMatch = /^\[([^\]=]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]$/.exec(tok);
          if (attrMatch) {
            const attrName = attrMatch[1];
            const attrVal = attrMatch[2] ?? attrMatch[3] ?? attrMatch[4];
            if (!attrs.has(attrName)) return false;
            return attrVal === undefined ? true : attrs.get(attrName) === attrVal;
          }
          return this.tagName.toLowerCase() === tok.toLowerCase();
        });
      });
    },
    closest(selector) {
      let cur = this;
      while (cur) {
        if (cur.matches?.(selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    querySelectorAll(selector) {
      const out = [];
      const walk = current => {
        for (const ch of current.children || []) {
          if (ch.matches?.(selector)) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    },
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    },
    cloneNode(deep = false) {
      const copy = makeNode(this.tagName.toLowerCase(), ownerDoc);
      copy.id = this.id;
      copy.name = this.name;
      copy.type = this.type;
      copy.value = this.value;
      copy.title = this.title;
      copy.htmlFor = this.htmlFor;
      copy.hidden = this.hidden;
      copy.disabled = this.disabled;
      copy.checked = this.checked;
      copy.textContent = textVal;
      copy.className = this.className;
      for (const [k, v] of attrs) copy.setAttribute(k, v);
      if (this.content) copy.content = this.content.cloneNode(true);
      if (deep) {
        for (const ch of this.children) copy.append(ch.cloneNode(true));
      }
      return copy;
    }
  };
  return node;
}

function makeDoc() {
  const byId = new Map();
  const doc = {
    activeElement: null,
    fullscreenElement: null,
    body: null,
    createElement(tag) { return makeNode(tag, doc); },
    createTextNode(text) { return {nodeType: 3, textContent: String(text)}; },
    getElementById(id) { return byId.get(id) || null; },
    registerId(id, el) { el.id = id; byId.set(id, el); },
    addEventListener() {},
    removeEventListener() {}
  };
  doc.body = makeNode('body', doc);
  return doc;
}

function buildQuizHostTemplate(doc) {
  const template = makeNode('template', doc);
  template.setAttribute('data-quiz-panel', '');
  const content = makeNode('fragment', doc);
  content.nodeType = 11;

  const host = makeNode('div', doc);
  host.setAttribute('data-quiz-panel-host', '');
  host.hidden = true;

  const stagedBanner = makeNode('div', doc);
  stagedBanner.setAttribute('data-quiz-staged-banner', '');
  stagedBanner.hidden = true;
  const cancelStagedBtn = makeNode('button', doc);
  cancelStagedBtn.setAttribute('data-quiz-cancel-staged', '');
  stagedBanner.append(cancelStagedBtn);

  const previewBtn = makeNode('button', doc);
  previewBtn.setAttribute('data-quiz-preview', '');

  const section = makeNode('section', doc);
  section.setAttribute('data-authoring-assessment-quiz', '');

  const addBtn = makeNode('button', doc);
  addBtn.setAttribute('data-authoring-quiz-add', '');
  const writtenLabel = makeNode('label', doc);
  const writtenCheckbox = makeNode('input', doc);
  writtenCheckbox.type = 'checkbox';
  writtenCheckbox.setAttribute('data-authoring-quiz-written', '');
  writtenLabel.append(writtenCheckbox);

  const emptyEl = makeNode('p', doc);
  emptyEl.setAttribute('data-authoring-quiz-empty', '');
  const listEl = makeNode('div', doc);
  listEl.setAttribute('data-authoring-quiz-list', '');

  const rowTpl = makeNode('template', doc);
  rowTpl.setAttribute('data-authoring-quiz-row', '');
  const rowFrag = makeNode('fragment', doc);
  rowFrag.nodeType = 11;
  const rowDiv = makeNode('div', doc);
  const rowPrompt = makeNode('span', doc);
  rowPrompt.setAttribute('data-authoring-quiz-row-prompt', '');
  const rowTime = makeNode('button', doc);
  rowTime.setAttribute('data-authoring-quiz-row-time', '');
  const rowMeta = makeNode('span', doc);
  rowMeta.setAttribute('data-authoring-quiz-row-meta', '');
  const rowEdit = makeNode('button', doc);
  rowEdit.setAttribute('data-authoring-quiz-row-edit', '');
  const rowDel = makeNode('button', doc);
  rowDel.setAttribute('data-authoring-quiz-row-delete', '');
  rowDiv.append(rowPrompt, rowTime, rowMeta, rowEdit, rowDel);
  rowFrag.append(rowDiv);
  rowTpl.content = rowFrag;

  const formEl = makeNode('form', doc);
  formEl.setAttribute('data-authoring-quiz-form', '');
  formEl.hidden = true;
  const formHeading = makeNode('h4', doc);
  formHeading.setAttribute('data-authoring-quiz-form-heading', '');
  const promptEl = makeNode('input', doc);
  promptEl.setAttribute('data-authoring-quiz-prompt', '');
  const secondsEl = makeNode('input', doc);
  secondsEl.setAttribute('data-authoring-quiz-seconds', '');
  const captureBtn = makeNode('button', doc);
  captureBtn.setAttribute('data-authoring-quiz-capture', '');
  const typeEl = makeNode('select', doc);
  typeEl.setAttribute('data-authoring-quiz-type', '');
  typeEl.value = 'multiple_choice';
  const choiceFieldsEl = makeNode('div', doc);
  choiceFieldsEl.setAttribute('data-authoring-quiz-choice-fields', '');
  const choicesEl = makeNode('textarea', doc);
  choicesEl.setAttribute('data-authoring-quiz-choices', '');
  const correctEl = makeNode('select', doc);
  correctEl.setAttribute('data-authoring-quiz-correct', '');
  const saveBtn = makeNode('button', doc);
  saveBtn.setAttribute('data-authoring-quiz-save', '');
  const cancelBtn = makeNode('button', doc);
  cancelBtn.setAttribute('data-authoring-quiz-cancel', '');

  choiceFieldsEl.append(choicesEl, correctEl);
  formEl.append(formHeading, promptEl, secondsEl, captureBtn, typeEl, choiceFieldsEl, saveBtn, cancelBtn);
  section.append(addBtn, writtenLabel, emptyEl, listEl, rowTpl, formEl);
  host.append(stagedBanner, previewBtn, section);

  const switchDialog = makeNode('dialog', doc);
  switchDialog.setAttribute('data-quiz-switch-dialog', '');
  const swCancel = makeNode('button', doc);
  swCancel.setAttribute('data-quiz-switch-cancel', '');
  const swConfirm = makeNode('button', doc);
  swConfirm.setAttribute('data-quiz-switch-confirm', '');
  switchDialog.append(swCancel, swConfirm);

  const checkpointDialog = makeNode('dialog', doc);
  checkpointDialog.setAttribute('data-checkpoint-editor', '');

  content.append(host, switchDialog, checkpointDialog);
  template.content = content;
  return template;
}

// 1. web/quiz-student.js: cover gated play.onclick (line 278) and seek.oninput (line 282)
test('web/quiz-student.js play button enforces gate and seek input delegates to playback.seekTo', async t => {
  const restore = saveGlobals(['document', 'window', 'URL', 'HTMLElement', 'fetch']);
  t.after(restore);

  const doc = makeDoc();
  globalThis.document = doc;
  globalThis.HTMLElement = Object;
  globalThis.URL = {createObjectURL: () => 'blob:quiz', revokeObjectURL() {}};
  globalThis.window = {addEventListener() {}, removeEventListener() {}};

  const root = makeNode('div', doc);
  const layout = makeNode('div', doc);
  layout.className = 'student-quiz-layout';
  const video = makeNode('video', doc);
  video.duration = 20;
  const time = makeNode('span', doc);
  time.setAttribute('data-time', '');
  const dur = makeNode('span', doc);
  dur.setAttribute('data-duration', '');
  const slider = makeNode('input', doc);
  slider.setAttribute('type', 'range');
  const markers = makeNode('div', doc);
  markers.className = 'student-quiz-markers';
  const play = makeNode('button', doc);
  play.setAttribute('data-play', '');
  const speed = makeNode('span', doc);
  speed.setAttribute('data-speed', '');
  const status = makeNode('span', doc);
  status.setAttribute('data-status', '');
  const qRoot = makeNode('div', doc);
  qRoot.setAttribute('data-question', '');
  const listRoot = makeNode('div', doc);
  listRoot.setAttribute('data-list', '');
  const fbRoot = makeNode('div', doc);
  fbRoot.setAttribute('data-quiz-feedback', '');
  layout.append(video, time, dur, slider, markers, play, speed, status, qRoot, listRoot, fbRoot);
  root.append(layout);
  Object.defineProperty(root, 'innerHTML', {get() { return ''; }, set() {}});

  const quizPayload = {
    video_asset_id: 'v1',
    questions: [{id: 'q1', at_seconds: 5, question_type: 'multiple_choice', prompt: 'Sign?', options: ['A', 'B']}],
    answers: []
  };
  globalThis.fetch = async () => new Response(JSON.stringify(quizPayload), {
    status: 200,
    headers: {'Content-Type': 'application/json'}
  });
  const storage = {
    user: {id: 'stu-1'},
    videoBlob: async () => new Blob(['vid']),
    bindVideo: async () => {}
  };

  await mountStudentQuiz(root, {id: 'a-gate', video_asset_id: 'v1', response_policy: {can_respond: true}}, storage);
  video.dispatchEvent('loadedmetadata');

  // Seek past the unanswered question at 5s -> clamped to 5s & blocked message shown
  slider.value = '12';
  slider.oninput();
  assert.equal(video.currentTime, 5);
  assert.equal(video.paused, true);

  // Clicking play while at the gate (5s) returns early via playback.enforceGate()
  play.onclick();
  assert.equal(video.paused, true);
});

// 2. web/studio-timed-markers.js: full coverage of renderTimedMarkers & createTimedMarkerPlayback
test('web/studio-timed-markers.js covers marker rendering, focus restore, playback hits, seeking, and quiz gating', async () => {
  const doc = makeDoc();
  const list = makeNode('div', doc);

  // Null list is safe no-op
  renderTimedMarkers(null, []);

  let selectedEntry = null;
  const entries = [
    {id: 'm2', start: 10, end: 12, status: 'draft', note: 'Second'},
    {id: 'm1', start: 4, end: 4, status: 'published', note: 'First'}
  ];
  renderTimedMarkers(list, entries, {
    selectedId: 'm1',
    unsavedIds: new Set(['m2']),
    onSelect: entry => { selectedEntry = entry; }
  });
  assert.equal(list.hidden, false);
  assert.equal(list.children.length, 2);
  assert.equal(list.children[0].dataset.feedbackId, 'm1');
  assert.equal(list.children[0].getAttribute('aria-pressed'), 'true');
  assert.match(list.children[1].textContent, /Unsaved/);

  // Focus restoration when re-rendering
  list.children[1].focus();
  renderTimedMarkers(list, [{id: 'm2', start: 10, end: 12, status: 'draft', note: ''}], {
    selectedId: null,
    onSelect: entry => { selectedEntry = entry; }
  });
  assert.equal(doc.activeElement, list.children[0]);
  list.children[0].click();
  assert.equal(selectedEntry.id, 'm2');

  // Non-gated playback controller
  const player = makeNode('video', doc);
  player.duration = 30;
  player.currentTime = 0;
  let activeFlag = true;
  let busyFlag = false;
  let hitResult = true;
  const hits = [];
  const seekAways = [];
  const markerSelects = [];
  const ac = new AbortController();

  const ctrl = createTimedMarkerPlayback({
    player,
    markerList: list,
    getEntries: () => entries,
    isActive: () => activeFlag,
    isBusy: () => busyFlag,
    getSelectedId: () => 'm1',
    getUnsavedIds: () => new Set(),
    onMarkerSelect: e => markerSelects.push(e.id),
    onHit: e => { hits.push(e.id); return hitResult; },
    onSeekAway: () => seekAways.push(true),
    signal: ac.signal
  });

  ctrl.renderMarkers();
  list.children[0].click();
  assert.deepEqual(markerSelects, ['m1']);

  // timeupdate while paused or busy -> returns early
  player.paused = true;
  player.currentTime = 2;
  player.dispatchEvent('timeupdate');
  assert.equal(hits.length, 0);

  player.paused = false;
  busyFlag = true;
  player.currentTime = 4;
  player.dispatchEvent('timeupdate');
  assert.equal(hits.length, 0);

  // timeupdate with no hit -> advances lastTime
  busyFlag = false;
  player.currentTime = 2;
  ctrl.syncTime(1);
  player.dispatchEvent('timeupdate');
  assert.equal(hits.length, 0);

  // timeupdate hitting m1 (accepted)
  player.currentTime = 4.02;
  player.dispatchEvent('timeupdate');
  assert.deepEqual(hits, ['m1']);
  assert.equal(player.paused, true);

  // seeking right on pausedAt stays paused without seekAway
  player.currentTime = 4.005;
  player.dispatchEvent('seeking');
  assert.equal(seekAways.length, 0);

  // seeking away triggers onSeekAway
  player.currentTime = 6;
  player.dispatchEvent('seeking');
  assert.equal(seekAways.length, 1);

  // timeupdate hitting m2 when onHit returns false resets pausedAt
  hitResult = false;
  player.paused = false;
  player.currentTime = 10.02;
  player.dispatchEvent('timeupdate');
  assert.deepEqual(hits, ['m1', 'm2']);

  // play & pause events sync markers
  player.dispatchEvent('play');
  player.dispatchEvent('pause');

  // seekTo in non-gated mode
  assert.equal(ctrl.seekTo(7), 7);
  assert.equal(player.currentTime, 7);

  // resume, clearPaused, reset
  assert.equal(await ctrl.resume(), true);
  ctrl.clearPaused();
  ctrl.reset(0);

  // inactive renderMarkers/syncPausedMarker no-op
  activeFlag = false;
  ctrl.renderMarkers();
  ctrl.syncPausedMarker();

  // destroy stops further events
  ctrl.destroy();
  ctrl.destroy();
  activeFlag = true;
  player.paused = false;
  player.currentTime = 4.01;
  player.dispatchEvent('timeupdate');
  player.dispatchEvent('seeking');
  player.dispatchEvent('play');
  player.dispatchEvent('pause');
  assert.equal(hits.length, 2);

  // Gated playback controller
  const gatedPlayer = makeNode('video', doc);
  gatedPlayer.duration = 20;
  let gateActive = true;
  let pendingGate = {id: 'q1', at_seconds: 5};
  const blocked = [];
  const reached = [];
  let stateChanges = 0;

  const gatedCtrl = createTimedMarkerPlayback({
    player: gatedPlayer,
    getGateTarget: () => pendingGate,
    getDuration: () => 20,
    isActive: () => gateActive,
    onGateBlocked: (target, req) => blocked.push([target, req]),
    onGateReached: q => reached.push(q.id),
    onStateChange: () => { stateChanges += 1; }
  });

  // seekTo past gate triggers onGateBlocked and enforceGate
  assert.equal(gatedCtrl.seekTo(12), 5);
  assert.deepEqual(blocked, [[5, 12]]);
  assert.deepEqual(reached, ['q1']);

  // resume while gated returns false
  assert.equal(await gatedCtrl.resume(), false);

  // play, pause, seeking, timeupdate in gated mode
  gatedPlayer.dispatchEvent('play');
  gatedPlayer.dispatchEvent('pause');
  gatedPlayer.dispatchEvent('seeking');
  gatedPlayer.dispatchEvent('timeupdate');
  assert.ok(stateChanges > 0);

  // pendingGate null + currentTime > duration triggers else-if clamp branch
  pendingGate = null;
  gatedPlayer.currentTime = 25;
  assert.equal(gatedCtrl.enforceGate(), true);
  assert.equal(gatedPlayer.currentTime, 20);
  assert.equal(gatedPlayer.paused, true);

  // enforceGate when inactive pauses player and returns true
  gateActive = false;
  gatedPlayer.paused = false;
  assert.equal(gatedCtrl.enforceGate(), true);
  assert.equal(gatedPlayer.paused, true);

  gatedCtrl.destroy();
});

// 3. web/studio-question-controls.js: switch helpers, discardTimedInstructionsForQuiz, row seek, captureTime, openNewAt, openEditById
test('web/studio-question-controls.js covers quiz switch helpers and panel controls', async () => {
  const doc = makeDoc();

  // discardTimedInstructionsForQuiz
  assert.deepEqual(discardTimedInstructionsForQuiz(null), []);
  const kept = discardTimedInstructionsForQuiz([
    null,
    'bad',
    {id: 'c-q', is_teacher: true, is_study_material: true, comment_kind: 'question', body: 'Drop'},
    {id: 'c-t', is_teacher: true, is_study_material: true, timestamp: 5, body: 'Drop timed'},
    {id: 'c-s', is_teacher: true, is_study_material: true, body: 'Keep general', feedback: [{id: 'f1'}]},
    {id: 'c-stu', is_teacher: false, student_id: 's1', timestamp: 3, body: 'Keep student'}
  ]);
  assert.equal(kept.length, 2);
  assert.equal(kept[0].id, 'c-s');
  assert.equal(Object.hasOwn(kept[0], 'feedback'), false);
  assert.equal(kept[1].id, 'c-stu');

  // quizSwitchBlocker
  assert.match(quizSwitchBlocker({type: 'lesson'}, 'quiz'), /only be changed on assignments/);
  assert.match(quizSwitchBlocker({type: 'assignment', locked: true}, 'quiz'), /student has started/);
  assert.match(quizSwitchBlocker({type: 'assignment'}, 'quiz', {locked: true}), /student has started/);
  assert.match(quizSwitchBlocker({type: 'assignment', response_mode: 'video'}, 'quiz'), /Legacy assignments/);
  assert.match(quizSwitchBlocker({type: 'assignment'}, 'invalid'), /Unsupported assignment type/);
  assert.match(quizSwitchBlocker({type: 'assignment', publication_state: 'published'}, 'quiz'), /Add an instruction video/);
  assert.equal(quizSwitchBlocker({type: 'assignment', publication_state: 'draft'}, 'quiz'), '');

  // buildAssignmentTypeSwitchPatch
  assert.throws(
    () => buildAssignmentTypeSwitchPatch({type: 'assignment', student_started: true}, 'quiz'),
    err => err.code === 'READ_ONLY'
  );
  assert.throws(
    () => buildAssignmentTypeSwitchPatch({type: 'lesson'}, 'quiz'),
    err => err.code === 'INVALID_REQUEST'
  );
  const pubQuiz = buildAssignmentTypeSwitchPatch({
    type: 'assignment',
    publication_state: 'published',
    asset_id: 'v1',
    comments: [{id: 'c1', timestamp: 2}]
  }, 'quiz');
  assert.equal(pubQuiz.staged, true);
  assert.equal(pubQuiz.patch, null);
  assert.deepEqual(pubQuiz.comments, []);

  const draftQuiz = buildAssignmentTypeSwitchPatch({
    type: 'assignment',
    publication_state: 'draft',
    comments: [{id: 'c1', timestamp: 2}]
  }, 'quiz');
  assert.equal(draftQuiz.staged, false);
  assert.equal(draftQuiz.patch.assessment.type, 'quiz');

  const toSub = buildAssignmentTypeSwitchPatch({type: 'assignment', publication_state: 'draft'}, 'submission');
  assert.equal(toSub.staged, false);
  assert.equal(toSub.patch.assessment.type, 'submission');

  // bindAssessmentQuizPanel: row time seek, captureTime, openNewAt, openEditById
  const template = buildQuizHostTemplate(doc);
  const frag = template.content.cloneNode(true);
  const host = frag.querySelector('[data-quiz-panel-host]');
  const seeks = [];
  let item = {
    id: 'a1',
    type: 'assignment',
    publication_state: 'draft',
    assessment: {
      type: 'quiz',
      written_response_enabled: false,
      questions: [
        {id: 'q1', timestamp_ms: 4500, type: 'multiple_choice', question: 'What sign?', choices: ['Hello', 'Bye'], correct_choice: 0}
      ]
    }
  };
  const ac = new AbortController();
  const panel = bindAssessmentQuizPanel(host, {
    getItem: () => item,
    getPlayerSeconds: () => 12.345,
    canEdit: () => true,
    active: () => true,
    signal: ac.signal,
    onSavePatch: async patch => { item = {...item, ...patch}; return item; },
    onSeek: (sec, q) => seeks.push([sec, q.id])
  });

  panel.refresh(item);
  const rowTimeBtn = host.querySelector('[data-authoring-quiz-row-time]');
  assert.ok(rowTimeBtn);
  rowTimeBtn.click();
  assert.deepEqual(seeks, [[4.5, 'q1']]);

  panel.openNewAt(3.25);
  assert.equal(host.querySelector('[data-authoring-quiz-seconds]').value, '3.25');

  host.querySelector('[data-authoring-quiz-capture]').click();
  assert.equal(host.querySelector('[data-authoring-quiz-seconds]').value, '12.35');
  assert.equal(panel.isDirty(), true);
  panel.closeForm();

  panel.openEditById('q1');
  assert.equal(host.querySelector('[data-authoring-quiz-prompt]').value, 'What sign?');
  panel.openEditById('missing');
  item = {...item, assessment: {type: 'submission'}};
  panel.openEditById('q1');
  panel.setDisabled(true);
  panel.reset();
  ac.abort();
});

// 4. web/studio-authoring-quiz.js: full lifecycle (editable, staged published, read-only, errors, abort)
test('web/studio-authoring-quiz.js covers editable quiz lifecycle, staged switch, preview, read-only, and blockers', async () => {
  const doc = makeDoc();

  function makeHarness({
    item,
    entryOverrides = {},
    readOnly = false,
    canWriteFn = () => true,
    isLockedFn = () => false,
    isBusyFn = () => false,
    withHeading = true,
    withControlsHidden = true,
    savePatchImpl = null
  }) {
    const root = makeNode('div', doc);
    root.append(buildQuizHostTemplate(doc));
    const stage = makeNode('section', doc);
    if (withHeading) {
      const heading = makeNode('div', doc);
      heading.className = 'unit-stage-heading';
      stage.append(heading);
    } else {
      const watch = makeNode('div', doc);
      watch.className = 'unit-watch';
      stage.append(watch);
    }
    const unitControls = makeNode('div', doc);
    unitControls.className = 'unit-controls';
    unitControls.hidden = withControlsHidden;
    stage.append(unitControls);
    const markers = makeNode('div', doc);
    markers.setAttribute('data-evaluation-markers', '');
    stage.append(markers);

    const evalPanelEl = makeNode('aside', doc);
    let activeOnClose = null;
    const evalPanel = {
      panel: evalPanelEl,
      openCustomPanel(modeName, {onClose} = {}) {
        evalPanelEl.dataset.panelMode = modeName;
        activeOnClose = onClose || null;
        evalPanelEl.hidden = false;
      },
      closeCustomPanel() {
        delete evalPanelEl.dataset.panelMode;
        activeOnClose = null;
        evalPanelEl.hidden = true;
      },
      triggerClose() {
        if (activeOnClose && activeOnClose() === false) return false;
        this.closeCustomPanel();
        return true;
      }
    };

    const player = makeNode('video', doc);
    player.duration = 60;
    player.currentTime = 5;
    const seeks = [];
    const previews = [];
    let syncQuizModeCalls = 0;
    const discussion = {
      evaluationPanel: evalPanel,
      seekTo(sec) { seeks.push(sec); player.currentTime = sec; },
      syncQuizMode() { syncQuizModeCalls += 1; },
      previewQuiz(qs) { previews.push(qs); }
    };

    let currentItem = item;
    const savedPatches = [];
    const commentsChanged = [];
    const reports = [];
    const ac = new AbortController();
    const entry = {id: item.id, is_assignment: true, locked: false, ...entryOverrides};

    const api = mountAuthoringQuiz({
      root,
      stage,
      discussion,
      player,
      entry,
      getItem: () => currentItem,
      canWrite: canWriteFn,
      readOnly,
      isLocked: isLockedFn,
      isBusy: isBusyFn,
      active: () => !ac.signal.aborted,
      signal: ac.signal,
      onSavePatch: async patch => {
        savedPatches.push(patch);
        if (savePatchImpl) {
          currentItem = await savePatchImpl(patch, currentItem);
        } else {
          currentItem = {...currentItem, ...patch};
        }
        return currentItem;
      },
      onEntryCommentsChanged: updated => commentsChanged.push(updated),
      report: msg => reports.push(msg)
    });

    return {
      root, stage, markers, evalPanel, player, seeks, previews,
      savedPatches, commentsChanged, reports, ac, api,
      getItem: () => currentItem,
      setItem: next => { currentItem = next; },
      getSyncCalls: () => syncQuizModeCalls
    };
  }

  // Missing evaluationPanel throws
  assert.throws(() => mountAuthoringQuiz({
    root: makeNode('div', doc),
    stage: makeNode('div', doc),
    discussion: {},
    player: makeNode('video', doc),
    entry: {is_assignment: true},
    getItem: () => ({}),
    canWrite: () => true,
    readOnly: false,
    active: () => true
  }), /Shared Studio feedback panel is unavailable/);

  // Editable draft assignment: toggle cancel, cancel event, confirm to quiz, add question, preview, marker hit, switch back
  let busy = false;
  const h = makeHarness({
    item: {id: 'a-draft', type: 'assignment', publication_state: 'draft', comments: [{id: 'c1', timestamp: 2}]},
    isBusyFn: () => busy
  });
  const toggle = h.stage.querySelector('[data-quiz-mode-toggle]');
  const openBtn = h.stage.querySelector('[data-open-quiz-questions]');
  const quickAddBtn = h.stage.querySelector('[data-quiz-quick-add]');
  const switchDialog = h.stage.querySelector('[data-quiz-switch-dialog]');
  const swCancel = switchDialog.querySelector('[data-quiz-switch-cancel]');
  const swConfirm = switchDialog.querySelector('[data-quiz-switch-confirm]');
  const quizHost = h.evalPanel.panel.querySelector('[data-quiz-panel-host]');
  const previewBtn = quizHost.querySelector('[data-quiz-preview]');

  assert.equal(h.api.isQuizMode(), false);
  assert.equal(openBtn.hidden, true);

  // Busy preflight blocker
  busy = true;
  toggle.checked = true;
  toggle.dispatchEvent('change');
  await settle();
  assert.equal(toggle.checked, false);
  assert.match(h.reports.at(-1), /Finish the current edit/);
  busy = false;

  // Same-state change is a no-op
  toggle.checked = false;
  toggle.dispatchEvent('change');
  await settle();

  // Open switch dialog then cancel via button; also test re-entrant change while switching
  toggle.checked = true;
  toggle.dispatchEvent('change');
  assert.equal(switchDialog.open, true);
  assert.equal(h.api.isSaving(), true);
  toggle.checked = true;
  toggle.dispatchEvent('change');
  swCancel.click();
  await settle();
  assert.equal(switchDialog.open, false);
  assert.equal(toggle.checked, false);

  // Open switch dialog then cancel via dialog 'cancel' event
  toggle.checked = true;
  toggle.dispatchEvent('change');
  switchDialog.dispatchEvent('cancel');
  await settle();
  assert.equal(toggle.checked, false);

  // Open switch dialog, become busy before confirm -> rechecked blocker
  toggle.checked = true;
  toggle.dispatchEvent('change');
  busy = true;
  swConfirm.click();
  await settle();
  assert.equal(toggle.checked, false);
  assert.match(h.reports.at(-1), /Finish the current edit/);
  busy = false;

  // Confirm switch to Quiz mode
  toggle.checked = true;
  toggle.dispatchEvent('change');
  swConfirm.click();
  await settle();
  assert.equal(h.api.isQuizMode(), true);
  assert.equal(h.savedPatches.length, 1);
  assert.equal(h.commentsChanged.length, 1);
  assert.equal(h.evalPanel.panel.dataset.panelMode, 'questions');

  // Preview with 0 questions reports message
  previewBtn.click();
  assert.match(h.reports.at(-1), /Add a quiz question first/);

  // Add Quick Question via toolbar button and save a question
  quickAddBtn.click();
  quizHost.querySelector('[data-authoring-quiz-prompt]').value = 'What does this mean?';
  quizHost.querySelector('[data-authoring-quiz-seconds]').value = '5';
  quizHost.querySelector('[data-authoring-quiz-choices]').value = 'Hello\nGoodbye';
  quizHost.querySelector('[data-authoring-quiz-choices]').dispatchEvent('input');
  quizHost.querySelector('[data-authoring-quiz-save]').click();
  await settle();
  assert.equal(h.getItem().assessment.questions.length, 1);
  assert.equal(h.markers.dataset.markerMode, 'quiz');
  assert.equal(h.markers.children.length, 1);

  // Preview with 1 question calls discussion.previewQuiz
  previewBtn.click();
  assert.equal(h.previews.length, 1);
  assert.equal(h.previews[0][0].prompt, 'What does this mean?');

  // Marker click seeks & opens panel
  h.api.closeQuestionsPanel(true);
  assert.equal(quizHost.hidden, true);
  h.markers.children[0].click();
  assert.equal(h.seeks.at(-1), 5);
  assert.equal(quizHost.hidden, false);

  // Playback timeupdate hit seeks & opens panel
  h.api.closeQuestionsPanel(true);
  h.player.paused = false;
  h.player.currentTime = 0;
  h.player.dispatchEvent('timeupdate');
  h.player.currentTime = 5.02;
  h.player.dispatchEvent('timeupdate');
  assert.equal(h.seeks.at(-1), 5);
  assert.equal(quizHost.hidden, false);

  // Open via Questions button & close via evalPanel onClose
  openBtn.click();
  assert.equal(h.evalPanel.triggerClose(), true);
  assert.equal(quizHost.hidden, true);

  // Switch back to regular assignment
  toggle.checked = false;
  toggle.dispatchEvent('change');
  swConfirm.click();
  await settle();
  assert.equal(h.api.isQuizMode(), false);
  assert.equal(h.markers.dataset.markerMode, undefined);
  assert.equal(h.markers.hidden, true);
  h.ac.abort();

  // Published assignment: staged switch -> cancel staged -> re-stage -> commit first question -> clear staged
  const pub = makeHarness({
    item: {id: 'a-pub', type: 'assignment', publication_state: 'published', asset_id: 'v1', comments: [{id: 'c1', timestamp: 1}]},
    withHeading: false,
    withControlsHidden: false
  });
  const pubToggle = pub.stage.querySelector('[data-quiz-mode-toggle]');
  const pubConfirm = pub.stage.querySelector('[data-quiz-switch-confirm]');
  const pubHost = pub.evalPanel.panel.querySelector('[data-quiz-panel-host]');
  const cancelStagedBtn = pubHost.querySelector('[data-quiz-cancel-staged]');

  pubToggle.checked = true;
  pubToggle.dispatchEvent('change');
  pubConfirm.click();
  await settle();
  assert.equal(pub.api.isQuizMode(), true);
  assert.equal(pub.api.isDirty(), true);
  assert.match(pub.reports.at(-1), /Quiz mode staged/);

  // Cancel staged via button
  cancelStagedBtn.click();
  assert.equal(pub.api.isQuizMode(), false);
  assert.match(pub.reports.at(-1), /Cancelled switch to Quiz mode/);

  // Stage again, then toggle off while staged -> exercises applyConfirmedSwitch(!wantQuiz && stagedQuiz)
  pubToggle.checked = true;
  pubToggle.dispatchEvent('change');
  pubConfirm.click();
  await settle();
  pubToggle.checked = false;
  pubToggle.dispatchEvent('change');
  pubConfirm.click();
  await settle();
  // Save first question while staged -> merges staged comments & clears stagedQuiz
  pub.api.openAddQuickQuestion();
  pubHost.querySelector('[data-authoring-quiz-prompt]').value = 'First pub question';
  pubHost.querySelector('[data-authoring-quiz-seconds]').value = '4';
  pubHost.querySelector('[data-authoring-quiz-choices]').value = 'Yes\nNo';
  pubHost.querySelector('[data-authoring-quiz-choices]').dispatchEvent('input');
  pubHost.querySelector('[data-authoring-quiz-save]').click();
  await settle();
  assert.equal(pub.savedPatches.length, 1);
  assert.deepEqual(pub.savedPatches[0].comments, []);
  assert.equal(pub.commentsChanged.length, 1);
  assert.equal(pub.api.isDirty(), false);
  pub.ac.abort();

  // Save error handling + abort during confirm dialog
  const errH = makeHarness({
    item: {id: 'a-err', type: 'assignment', publication_state: 'draft', comments: []},
    savePatchImpl: async () => { throw new Error('Network down'); }
  });
  const errToggle = errH.stage.querySelector('[data-quiz-mode-toggle]');
  const errConfirm = errH.stage.querySelector('[data-quiz-switch-confirm]');
  errToggle.checked = true;
  errToggle.dispatchEvent('change');
  errConfirm.click();
  await settle();
  assert.equal(errToggle.checked, false);
  assert.match(errH.reports.at(-1), /Network down/);

  // Abort while dialog is open
  errToggle.checked = true;
  errToggle.dispatchEvent('change');
  errH.ac.abort();
  await settle();

  // Read-only mode with existing quiz questions & locked editable mode
  const ro = makeHarness({
    item: {
      id: 'a-ro',
      type: 'assignment',
      publication_state: 'published',
      assessment: {
        type: 'quiz',
        written_response_enabled: false,
        questions: [
          {id: 'q-ro', timestamp_ms: 3000, type: 'multiple_choice', question: 'Readonly?', choices: ['One', 'Two'], correct_choice: 0}
        ]
      }
    },
    readOnly: true
  });
  assert.equal(ro.stage.querySelector('[data-quiz-mode-toggle]'), null);
  const roHost = ro.evalPanel.panel.querySelector('[data-quiz-panel-host]');
  assert.equal(roHost.querySelector('[data-authoring-quiz-add]').hidden, true);
  assert.match(roHost.querySelector('[data-authoring-quiz-row-meta]').textContent, /1\. One · 2\. Two/);
  ro.api.openAddQuickQuestion();
  ro.api.refresh();
  ro.ac.abort();

  // Locked assignment title & disabled toggle
  const lockedH = makeHarness({
    item: {id: 'a-lock', type: 'assignment', publication_state: 'draft'},
    isLockedFn: () => true
  });
  assert.equal(lockedH.stage.querySelector('[data-quiz-mode-toggle]').disabled, true);
  assert.match(lockedH.stage.querySelector('[data-quiz-mode-toggle]').title, /cannot be changed/);
  lockedH.ac.abort();
});

// 5. web/teacher-studio-evaluation.js: cover renderEvaluationMarkers (line 7), custom panel mode (lines 307-310, 440-454), open({show:false})
test('web/teacher-studio-evaluation.js covers renderEvaluationMarkers export, custom panel lifecycle, and open guards', t => {
  const restore = saveGlobals(['document', 'confirm', 'requestAnimationFrame']);
  t.after(restore);

  const doc = makeDoc();
  globalThis.document = doc;
  globalThis.confirm = () => true;
  globalThis.requestAnimationFrame = fn => { fn(); return 1; };

  // Line 7: re-exported renderEvaluationMarkers
  const standaloneList = makeNode('div', doc);
  renderEvaluationMarkers(standaloneList, [{id: 'ev-1', start: 2, end: 2, status: 'published', note: 'Nice'}]);
  assert.equal(standaloneList.children.length, 1);

  const source = makeNode('section', doc);
  source.id = 'feedback-panel';
  const ids = [
    'feedback-clip-video', 'feedback-resize-handle', 'close-feedback', 'feedback-start',
    'feedback-text-editor', 'feedback-clip-edit-controls', 'feedback-clip-preview',
    'private-note', 'feedback-note', 'editor-record', 'editor-upload', 'remove-feedback',
    'done-feedback', 'attached-clips', 'feedback-note-display', 'published-feedback-text',
    'feedback-clip-empty', 'editor-library', 'feedback-save-library', 'no-feedback',
    'feedback-editor', 'published-feedback-note'
  ];
  for (const id of ids) {
    const el = makeNode('div', doc);
    el.setAttribute('id', id);
    if (id === 'feedback-start') {
      const wrap = makeNode('div', doc);
      wrap.className = 'feedback-timestamp';
      wrap.append(el);
      source.append(wrap);
    } else if (id === 'private-note') {
      const details = makeNode('details', doc);
      details.append(el);
      source.append(details);
    } else {
      source.append(el);
    }
  }
  doc.registerId('feedback-panel', source);

  const root = makeNode('div', doc);
  const comments = makeNode('div', doc);
  comments.className = 'unit-comments';
  const markers = makeNode('div', doc);
  markers.setAttribute('data-evaluation-markers', '');
  root.append(comments, markers);
  const player = makeNode('video', doc);
  player.duration = 60;

  const api = mountTeacherEvaluation(root, {
    player,
    storage: {cachedPlaybackUrl: () => '', bindPlayer: async () => {}},
    notify: () => {},
    allowAuthoring: true
  });
  assert.ok(api);

  // openCustomPanel + close-feedback button respecting onClose returning false then true
  let allowClose = false;
  assert.equal(api.openCustomPanel('questions', {
    label: 'Quiz Questions',
    onClose: () => allowClose
  }), true);
  assert.equal(api.panel.dataset.panelMode, 'questions');
  assert.equal(api.panel.getAttribute('aria-label'), 'Quiz Questions');
  assert.equal(api.panel.hidden, false);

  const closeBtn = api.panel.querySelector('#studio-evaluation-close-feedback');
  closeBtn.onclick();
  assert.equal(api.panel.dataset.panelMode, 'questions');
  assert.equal(api.panel.hidden, false);

  allowClose = true;
  closeBtn.onclick();
  assert.equal(api.panel.dataset.panelMode, undefined);
  assert.equal(api.panel.hidden, true);

  // Opening evaluation while custom panel mode is active closes custom panel first, and show:false renders timeline only
  api.openCustomPanel('questions');
  const ctx = {
    key: 'ev-ctx-1',
    title: 'Eval 1',
    entries: [{id: 'e1', start: 3, end: 3, note: 'Good', private_note: '', status: 'draft', clips: []}],
    canView: () => true,
    canEdit: () => false,
    seek: () => true,
    save: async () => []
  };
  assert.equal(api.open(ctx, {createNew: true}), false);
  assert.equal(api.open(ctx, {show: false}), true);
  assert.equal(api.panel.dataset.panelMode, undefined);
  assert.equal(markers.children.length, 1);

  api.destroy();
  assert.equal(api.openCustomPanel('questions'), false);
  assert.equal(api.open(ctx), false);
});

// 6. web/unified-recorder.js: cover maxDurationSeconds limit UI (lines 55-59) & auto-stop timer render (lines 136-143)
test('web/unified-recorder.js renders time limit help and auto-stops recording at maxDurationSeconds', async t => {
  const restore = saveGlobals(['document', 'window', 'navigator', 'MediaRecorder', 'confirm', 'crypto', 'MutationObserver', 'File', 'URL']);
  t.after(restore);

  const doc = makeDoc();
  const created = [];
  const origCreate = doc.createElement.bind(doc);
  doc.createElement = tag => {
    const el = origCreate(tag);
    created.push(el);
    return el;
  };
  globalThis.document = doc;
  globalThis.MutationObserver = class { observe() {} disconnect() {} };
  globalThis.confirm = () => true;
  globalThis.URL = {createObjectURL: () => 'blob:rec', revokeObjectURL() {}};
  globalThis.MediaRecorder = class {
    start() {}
    stop() { this.onstop?.(); }
    static isTypeSupported() { return true; }
  };
  Object.defineProperty(globalThis, 'navigator', {
    value: {
      mediaDevices: {
        getUserMedia: async () => ({
          getTracks: () => [{stop() {}}],
          getVideoTracks: () => [{stop() {}, addEventListener() {}, getSettings: () => ({width: 1280, height: 720})}]
        })
      }
    },
    configurable: true
  });
  Object.defineProperty(globalThis, 'crypto', {value: {randomUUID: () => 'rec-limit-1'}, configurable: true});
  globalThis.window = {
    history: {state: {}, pushState() {}, back() {}},
    addEventListener() {},
    removeEventListener() {}
  };

  let recorderRef = null;
  let stopCalls = 0;
  const hooks = registerHooks({
    resolve(url, ctx, next) {
      if (ctx.parentURL?.includes('/unified-recorder.js')) {
        if (url.endsWith('/playback-speed.js')) {
          return {shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent('export const attachPlaybackSpeedControls=()=>({hidden:false});')};
        }
        if (url.endsWith('/camera-recorder.js')) {
          return {
            shortCircuit: true,
            url: 'data:text/javascript,' + encodeURIComponent(`
              export const createCameraRecorder = opts => {
                const inst = {
                  elapsed: 0,
                  start() { opts.onStateChange?.('recording'); },
                  stop() { globalThis.__recStopHook?.(); opts.onStateChange?.('stopping'); },
                  pause() { opts.onStateChange?.('paused'); },
                  resume() { opts.onStateChange?.('recording'); },
                  dispose() {}
                };
                globalThis.__recInstHook?.(inst, opts);
                return inst;
              };
            `)
          };
        }
        if (url.endsWith('/media-inspection.js')) {
          return {shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent('export const inspectVideoBlob=async()=>1;')};
        }
        if (url.endsWith('/recorder-countdown.js')) {
          return {shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent('export const createRecordingCountdown=()=>({start:({onComplete})=>onComplete(),cancel(){}});')};
        }
      }
      return next(url, ctx);
    }
  });
  let recorderOpts = null;
  globalThis.__recInstHook = (inst, opts) => { recorderRef = inst; recorderOpts = opts; };
  globalThis.__recStopHook = () => { stopCalls += 1; };
  t.after(() => {
    hooks.deregister();
    delete globalThis.__recInstHook;
    delete globalThis.__recStopHook;
  });

  const {recordCameraVideo} = await import('../../web/unified-recorder.js?cov-limit=1');
  await recordCameraVideo({
    onSubmit: async () => true,
    continuousRecordingOnly: true,
    maxDurationSeconds: 10
  });
  await settle();

  // Lines 55-59: time limit help text rendered
  const limitHelp = created.find(el => el.dataset?.testid === 'recorder-time-limit');
  assert.ok(limitHelp);
  assert.match(limitHelp.textContent, /Time limit: 0:10/);

  // Start recording -> enter recording phase -> hit limitSeconds -> auto-stop
  const recordBtn = created.find(el => el.tagName === 'BUTTON' && el.textContent === 'Record');
  assert.ok(recordBtn);
  recordBtn.click();
  await settle();
  assert.ok(recorderRef);

  const statusEl = created.find(el => el.tagName === 'P' && el.getAttribute('role') === 'status');
  assert.match(statusEl.textContent, /Rec · 0:00 \/ 0:10/);

  recorderRef.elapsed = 10.5;
  recorderOpts.onStateChange('recording');
  assert.equal(stopCalls, 1);
  assert.match(statusEl.textContent, /0:10 \/ 0:10/);

  // Close dialog cleanly so elapsedTimer is cleared
  const cancelBtn = created.find(el => el.tagName === 'BUTTON' && (el.textContent === 'Cancel' || el.textContent === 'Close'));
  cancelBtn?.click();
  const dlg = created.find(el => el.tagName === 'DIALOG');
  if (dlg?.open) dlg.close();
});
