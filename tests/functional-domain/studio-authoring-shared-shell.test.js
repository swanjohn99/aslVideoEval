import test from 'node:test';
import assert from 'node:assert/strict';
import {mountAuthoring} from '../../web/studio-authoring.js';
import {
  bindAssessmentQuizPanel,
  bindQuestionCheckpointControls,
  syncQuestionChoicesSelect
} from '../../web/studio-question-controls.js';
import {composerModeLabels} from '../../web/studio-composer-labels.js';
import {createActiveAppSession} from '../../web/active-app-session.js';
import {authoringInstructionRows, authoringItemInstructions} from '../../web/studio-authoring-instructions.js';
import {
  canDeleteInstruction,
  buildEditInstructionPatch,
  buildReplaceVideoPatch,
  finalizeAuthoringVideoJob
} from '../../web/studio-authoring-mutations.js';
import {
  time,
  updateStudioPlayback,
  updateStudioTimeline,
  bindStudioTransport,
  appendStudioMarkers
} from '../../web/studio-transport.js';

function fakeElement(tag = 'div') {
  const listeners = new Map();
  const attrs = new Map();
  const children = [];
  const props = new Map();
  const el = {
    tagName: tag.toUpperCase(),
    className: '',
    textContent: '',
    title: '',
    type: '',
    value: '',
    max: 1,
    hidden: false,
    inert: false,
    disabled: false,
    checked: false,
    paused: true,
    currentTime: 0,
    dataset: {},
    style: {
      top: '',
      left: '',
      removeProperty(name) { if (name === 'top') this.top = ''; }
    },
    onclick: null,
    ondblclick: null,
    oninput: null,
    children,
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.get(k) ?? null; },
    hasAttribute(k) { return attrs.has(k); },
    toggleAttribute(k, force) {
      const next = force === undefined ? !attrs.has(k) : Boolean(force);
      if (next) attrs.set(k, '');
      else attrs.delete(k);
      return next;
    },
    append(...nodes) { children.push(...nodes); },
    replaceChildren(...nodes) { children.splice(0, children.length, ...nodes); },
    focus() {},
    click() { el.onclick?.({preventDefault() {}, stopPropagation() {}}); },
    addEventListener(type, fn, opts) {
      const list = listeners.get(type) || [];
      list.push({fn, once: Boolean(opts?.once)});
      listeners.set(type, list);
      opts?.signal?.addEventListener('abort', () => {
        listeners.set(type, (listeners.get(type) || []).filter(item => item.fn !== fn));
      }, {once: true});
    },
    dispatchEvent(event) {
      const list = [...(listeners.get(event.type) || [])];
      for (const item of list) {
        item.fn(event);
        if (item.once) listeners.set(event.type, (listeners.get(event.type) || []).filter(x => x !== item));
      }
    },
    getBoundingClientRect: () => ({height: 44}),
    querySelector(sel) {
      if (!props.has(sel)) {
        const child = fakeElement(sel);
        child.ownerDocument = el.ownerDocument;
        props.set(sel, child);
      }
      return props.get(sel);
    }
  };
  return el;
}

test('studio-transport formats times, updates playback/timeline, binds transport, and appends markers', () => {
  assert.equal(time(-5), '00:00');
  assert.equal(time(125.9), '02:05');

  const els = new Map();
  const $ = sel => {
    if (!els.has(sel)) els.set(sel, fakeElement(sel));
    return els.get(sel);
  };
  const player = fakeElement('video');
  const range = fakeElement('input');

  player.paused = true;
  updateStudioPlayback($, player);
  assert.equal($('[data-play]').textContent, '▶');
  assert.equal($('[data-play]').getAttribute('aria-label'), 'Play video');

  player.paused = false;
  updateStudioPlayback($, player);
  assert.equal($('[data-play]').textContent, '❚❚');
  assert.equal($('[data-play]').getAttribute('aria-label'), 'Pause video');

  player.currentTime = 12;
  updateStudioTimeline($, player, range, 0);
  assert.equal($('[data-current]').textContent, '00:12');
  assert.equal($('[data-duration]').textContent, '00:00');
  assert.equal(range.max, 1);
  assert.equal(range.value, 12);

  updateStudioTimeline($, player, range, 60);
  assert.equal(range.max, 60);

  const seeks = [];
  let fullscreenClicked = 0;
  $('[data-fullscreen]').onclick = () => { fullscreenClicked++; };
  const ac = new AbortController();
  const onChange = () => {};
  const onFullscreenError = () => {};
  const opts = bindStudioTransport($, player, range, s => seeks.push(s), {
    initialRate: 1.5,
    onChange,
    onFullscreenError,
    signal: ac.signal
  });
  assert.equal(opts.initialRate, 1.5);
  assert.equal(opts.onChange, onChange);
  assert.equal(opts.onFullscreenError, onFullscreenError);

  $('[data-back]').onclick();
  $('[data-forward]').onclick();
  range.value = '30';
  range.oninput();
  player.ondblclick();
  assert.deepEqual(seeks, [11.9, 12.1, 30]);
  assert.equal(fullscreenClicked, 1);

  ac.abort();
  assert.equal($('[data-back]').onclick, null);
  assert.equal($('[data-forward]').onclick, null);
  assert.equal(player.ondblclick, null);
  assert.equal(range.oninput, null);

  const prevDoc = globalThis.document;
  globalThis.document = {createElement: tag => fakeElement(tag)};
  try {
    const markers = fakeElement('div');
    appendStudioMarkers(markers, [
      {timestamp: 15, author_name: 'Teacher', body: 'Check sign'},
      {timestamp: 90, body: 'Fallback label'}
    ], 60, s => seeks.push(s));
    assert.equal(markers.children.length, 2);
    assert.equal(markers.children[0].style.left, '25%');
    assert.match(markers.children[0].title, /00:15 · Teacher: Check sign/);
    assert.equal(markers.children[1].style.left, '100%');
    assert.match(markers.children[1].title, /01:30 · Instruction: Fallback label/);
    markers.children[0].onclick();
    assert.equal(seeks.at(-1), 15);
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }
});

test('mountAuthoring fits and cleans up ResizeObserver for prototype banner', async () => {
  const prevRO = globalThis.ResizeObserver;
  let observed = 0, disconnected = 0;
  globalThis.ResizeObserver = class {
    constructor(cb) { this.cb = cb; }
    observe() { observed++; }
    disconnect() { disconnected++; }
  };
  try {
    const banner = fakeElement('aside');
    const root = fakeElement('section');
    root.ownerDocument = {
      defaultView: {scrollX: 0, scrollY: 0, scrollTo() {}},
      querySelector: sel => sel === 'body > aside[data-prototype-banner]' ? banner : null
    };
    const session = await mountAuthoring(root, {
      source: {accountId: 't-1', workspace: 'library', documentId: 'l-1', nodeId: 'l-1'},
      item: {id: 'l-1', title: 'Lesson 1', comments: []},
      readOnly: true,
      canEdit: () => false,
      backLabel: '← Back',
      breadcrumb: 'Lesson 1',
      actions: {back() {}}
    });
    assert.ok(session);
    assert.equal(observed, 1);
    assert.equal(root.style.top, '44px');
    session.dispose();
    assert.equal(disconnected, 1);
    assert.equal(root.style.top, '');
  } finally {
    if (prevRO === undefined) delete globalThis.ResizeObserver;
    else globalThis.ResizeObserver = prevRO;
  }
});

test('bindAssessmentQuizPanel handles Escape cancel and buildQuizAssessmentPatch validation error', async () => {
  const prevDoc = globalThis.document;
  globalThis.document = {createElement: tag => fakeElement(tag)};
  const root = fakeElement('div');
  const form = root.querySelector('[data-authoring-quiz-form]');
  const errors = [];
  const statuses = [];
  const ac = new AbortController();
  let item = {
    id: 'a-1',
    kind: 'assignment',
    is_assignment: true,
    publication_state: 'published',
    assessment: {type: 'quiz', written_response_enabled: false, questions: []}
  };
  const panel = bindAssessmentQuizPanel(root, {
    getItem: () => item,
    canEdit: () => true,
    active: () => true,
    signal: ac.signal,
    getPlayerSeconds: () => 5,
    onSavePatch: async () => item,
    onStatus: msg => statuses.push(msg),
    onError: msg => errors.push(msg)
  });
  try {
    panel.refresh(item);
    root.querySelector('[data-authoring-quiz-add]').dispatchEvent({type: 'click'});
    assert.equal(form.hidden, false);

    // Escape closes the form cleanly when not dirty.
    let prevented = false, stopped = false;
    form.dispatchEvent({type: 'keydown', key: 'Escape', preventDefault() { prevented = true; }, stopPropagation() { stopped = true; }});
    assert.equal(prevented, true);
    assert.equal(stopped, true);
    assert.equal(form.hidden, true);

    // Invalid empty prompt submission on a published assignment triggers tryBuildQuizPatch error branch.
    root.querySelector('[data-authoring-quiz-add]').dispatchEvent({type: 'click'});
    root.querySelector('[data-authoring-quiz-type]').value = 'written_response';
    root.querySelector('[data-authoring-quiz-prompt]').value = '';
    root.querySelector('[data-authoring-quiz-save]').dispatchEvent({type: 'click'});
    await new Promise(r => setImmediate(r));
    assert.ok(errors.some(msg => msg.length > 0));
  } finally {
    ac.abort();
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }
});

test('covers question controls, composer labels, active-app-session fallback, and authoring instructions', () => {
  // syncQuestionChoicesSelect with missing createElement
  const bareSelect = fakeElement('select');
  bareSelect.ownerDocument = {};
  const bareChoices = fakeElement('textarea');
  bareChoices.value = 'One\nTwo';
  assert.deepEqual(syncQuestionChoicesSelect(bareChoices, bareSelect), ['One', 'Two']);

  // bindQuestionCheckpointControls toggle, choices input, select change, setDisabled
  const cpRoot = fakeElement('div');
  cpRoot.ownerDocument = {createElement: tag => fakeElement(tag)};
  const toggle = cpRoot.querySelector('[data-question-toggle]');
  const fields = cpRoot.querySelector('[data-question-fields]');
  const choicesEl = cpRoot.querySelector('[data-question-choices]');
  const selectEl = cpRoot.querySelector('[data-question-correct]');
  selectEl.ownerDocument = cpRoot.ownerDocument;
  let changes = 0;
  const ac = new AbortController();
  const cp = bindQuestionCheckpointControls(cpRoot, {onChange: () => { changes++; }, signal: ac.signal});
  toggle.checked = true;
  toggle.dispatchEvent({type: 'change'});
  assert.equal(fields.hidden, false);
  toggle.checked = false;
  toggle.dispatchEvent({type: 'change'});
  assert.equal(fields.hidden, true);
  choicesEl.value = 'A\nB';
  choicesEl.dispatchEvent({type: 'input'});
  selectEl.dispatchEvent({type: 'change'});
  cp.setDisabled(true);
  assert.equal(selectEl.disabled, true);
  cp.setDisabled(false);
  assert.equal(selectEl.disabled, false);
  choicesEl.value = '';
  cp.setDisabled(false);
  assert.equal(selectEl.disabled, true);
  assert.equal(changes, 4);
  ac.abort();

  // bindAssessmentQuizPanel missing-section fallback and full panel lifecycle
  const emptyPanel = bindAssessmentQuizPanel({querySelector: () => null});
  emptyPanel.refresh();
  emptyPanel.reset();
  assert.equal(emptyPanel.isDirty(), false);
  assert.equal(emptyPanel.isSaving(), false);
  emptyPanel.setDisabled(true);

  const prevDoc = globalThis.document;
  globalThis.document = {createElement: tag => fakeElement(tag)};
  const quizRoot = fakeElement('div');
  const saved = [];
  const quizItem = {
    id: 'a-2',
    kind: 'assignment',
    is_assignment: true,
    publication_state: 'draft',
    assessment: {type: 'quiz', written_response_enabled: false, questions: []}
  };
  const quizAc = new AbortController();
  const panel = bindAssessmentQuizPanel(quizRoot, {
    getItem: () => quizItem,
    canEdit: () => true,
    active: () => true,
    signal: quizAc.signal,
    onSavePatch: async patch => { saved.push(patch); return quizItem; }
  });
  try {
    panel.refresh({id: 'l-1', kind: 'lesson'});
    assert.equal(quizRoot.querySelector('[data-authoring-assessment-quiz]').hidden, true);
    panel.refresh(quizItem);
    assert.equal(panel.isDirty(), false);
    assert.equal(panel.isSaving(), false);
    panel.setDisabled(true);
    assert.equal(quizRoot.querySelector('[data-authoring-quiz-add]').disabled, true);
    panel.setDisabled(false);
    assert.equal(quizRoot.querySelector('[data-authoring-quiz-add]').disabled, false);
    quizRoot.querySelector('[data-authoring-quiz-written]').checked = true;
    quizRoot.querySelector('[data-authoring-quiz-written]').dispatchEvent({type: 'change'});
    assert.equal(saved.length, 1);
  } finally {
    quizAc.abort();
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }

  // studio-composer-labels hasVideo true/false
  assert.equal(composerModeLabels({isStudyMaterial: true, hasVideo: true}).heading, 'Add timestamped instructions');
  assert.equal(composerModeLabels({isStudyMaterial: true, hasVideo: false}).heading, 'Add instructions');

  // active-app-session default locks fallback when navigator lacks locks
  const prevNav = globalThis.navigator;
  Object.defineProperty(globalThis, 'navigator', {value: {}, configurable: true});
  try {
    const s = createActiveAppSession({});
    assert.equal(s.snapshot().state, 'idle');
  } finally {
    Object.defineProperty(globalThis, 'navigator', {value: prevNav, configurable: true});
  }

  // studio-authoring-instructions rows coverage
  const rows = authoringInstructionRows(authoringItemInstructions({
    id: 'l-1',
    title: 'L',
    description: 'Desc',
    asset_id: 'a-1',
    comments: [{id: 'c-1', is_teacher: true, is_study_material: true, body: 'Note'}]
  }));
  assert.ok(rows.length >= 1);
});

test('covers studio-authoring-mutations branches dropped by prototype media test', async () => {
  // canDeleteInstruction all branches (line 25)
  assert.equal(canDeleteInstruction(null), false);
  assert.equal(canDeleteInstruction({id: '1'}, {canDelete: false}), false);
  assert.equal(canDeleteInstruction({id: '1', is_prompt: true}), false);
  assert.equal(canDeleteInstruction({id: '1', comment_kind: 'question'}), false);
  assert.equal(canDeleteInstruction({id: '1', body: 'ok'}), true);

  // buildEditInstructionPatch and buildReplaceVideoPatch
  const baseItem = {
    id: 'l-1',
    comments: [
      {id: 'c-1', body: 'Old', comment_kind: 'text'},
      {id: 'c-2', body: 'Keep', asset_id: 'a-old', comment_kind: 'video'}
    ]
  };
  const edited = buildEditInstructionPatch(baseItem, 'c-1', {body: 'New'});
  assert.equal(edited.unchanged, false);
  assert.equal(edited.patch.comments[0].body, 'New');
  const replaced = buildReplaceVideoPatch(baseItem, 'c-2', {assetId: 'a-new', now: 123});
  assert.equal(replaced.unchanged, false);
  assert.equal(replaced.patch.comments[1].video_replaced_at, 123);

  // finalizeAuthoringVideoJob all branches (lines 252-273)
  await assert.rejects(() => finalizeAuthoringVideoJob({jobId: 'j0'}, {}), /unavailable/);

  const abortedPre = await finalizeAuthoringVideoJob(
    {jobId: 'j1', mode: 'add'},
    {media: {awaitVideoSynced: async () => ({asset_id: 'a-1'})}, active: () => false}
  );
  assert.equal(abortedPre.aborted, true);

  await assert.rejects(
    () => finalizeAuthoringVideoJob(
      {jobId: 'j2', mode: 'add'},
      {media: {awaitVideoSynced: async () => ({})}}
    ),
    /did not confirm/
  );

  const unchanged = await finalizeAuthoringVideoJob(
    {jobId: 'j3', mode: 'replace', targetId: 'c-2'},
    {
      media: {awaitVideoSynced: async () => ({asset_id: 'a-old'})},
      getItem: () => baseItem,
      savePatch: async () => { throw Error('should not save'); }
    }
  );
  assert.equal(unchanged.unchanged, true);

  const ac = new AbortController();
  const abortedPost = await finalizeAuthoringVideoJob(
    {jobId: 'j4', mode: 'add', commentId: 'c-new', body: 'Clip'},
    {
      media: {awaitVideoSynced: async () => ({asset_id: 'a-2'})},
      getItem: () => baseItem,
      signal: ac.signal,
      active: () => { ac.abort(); return true; },
      savePatch: async () => { throw Error('should not save'); }
    }
  );
  assert.equal(abortedPost.aborted, true);

  const savedAdd = await finalizeAuthoringVideoJob(
    {jobId: 'j5', mode: 'add', commentId: 'c-add', body: 'Added clip', timestamp: 5, parentCommentId: null},
    {
      media: {awaitVideoSynced: async () => ({receipt: {asset_id: 'a-3'}})},
      getItem: () => baseItem,
      now: () => 500,
      savePatch: async patch => ({...baseItem, ...patch})
    }
  );
  assert.equal(savedAdd.unchanged, false);
  assert.equal(savedAdd.assetId, 'a-3');

  const savedFallback = await finalizeAuthoringVideoJob(
    {jobId: 'j6', mode: 'replace', targetId: 'c-2'},
    {
      media: {awaitVideoSynced: async () => ({asset: {id: 'a-4'}})},
      getItem: () => baseItem,
      now: () => 600,
      savePatch: async () => null
    }
  );
  assert.equal(savedFallback.unchanged, false);
  assert.equal(savedFallback.item, baseItem);
});
