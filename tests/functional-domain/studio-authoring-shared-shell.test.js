import test from 'node:test';
import assert from 'node:assert/strict';
import {mountAuthoring} from '../../web/studio-authoring.js';
import {composerModeLabels} from '../../web/studio-composer-labels.js';
import {createActiveAppSession} from '../../web/active-app-session.js';
import {
  buildEditInstructionPatch,
  buildReplaceVideoPatch
} from '../../web/studio-authoring-mutations.js';
import {commentDisplayText, createRichTextParagraph} from '../../shared/classes-data/studio-records.js';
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

test('covers composer labels and active-app-session fallback', () => {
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
});

test('covers canonical studio-authoring-mutations edit and video replacement', () => {
  const owner = {scope: 'class', classId: 'c-1', itemId: 'l-1'};
  const baseItem = {
    id: 'l-1',
    class_id: 'c-1',
    type: 'lesson',
    comments: [
      {
        id: 'c-1', owner, authorId: 'teacher', authorRole: 'teacher', purpose: 'instruction', status: 'published',
        content: {richText: createRichTextParagraph('Old'), videos: []},
        parentId: null, videoInstanceId: null, timestampMs: null, createdAt: 100, updatedAt: 100
      },
      {
        id: 'c-2', owner, authorId: 'teacher', authorRole: 'teacher', purpose: 'instruction', status: 'published',
        content: {richText: [], videos: [{instanceId: 'vi-old', assetId: 'a-old'}]},
        parentId: null, videoInstanceId: null, timestampMs: null, createdAt: 100, updatedAt: 100
      }
    ],
    annotations: []
  };
  const edited = buildEditInstructionPatch(baseItem, 'c-1', {body: 'New'}, {now: 120});
  assert.equal(edited.unchanged, false);
  assert.equal(commentDisplayText(edited.patch.comments[0]), 'New');
  const replaced = buildReplaceVideoPatch(baseItem, 'c-2', {assetId: 'a-new', now: 123});
  assert.equal(replaced.unchanged, false);
  assert.equal(replaced.patch.comments[1].content.videos[0].assetId, 'a-new');
  assert.notEqual(replaced.videoInstanceId, 'vi-old');
});
