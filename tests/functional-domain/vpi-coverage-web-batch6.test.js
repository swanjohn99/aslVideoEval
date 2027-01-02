import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeLibraryEntryForComparison,
  analyzeLibraryZipDuplicates,
  confirmLibraryZipImport
} from '../../web/library-import-duplicates.js';
import {renderTimedMarkers, createTimedMarkerPlayback} from '../../web/studio-timed-markers.js';
import {clampQuizSeek} from '../../web/quiz-core.js';
import {renderTagRow} from '../../web/collection-tags.js';
import {inspectVideoBlob} from '../../web/media-inspection.js';
import {collectStudentPrefetchAssets} from '../../web/student-media-prefetch.js';
import {attachPlaybackSpeedControls} from '../../web/playback-speed.js';
import {hasTeachingDescription, renderTeachingDescription, renderVideoTextContent} from '../../web/teaching-description.js';

function makeDom() {
  class FakeEl {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase();
      this.children = [];
      this.childNodes = this.children;
      this.dataset = {};
      this.attrs = new Map();
      this.listeners = new Map();
      this.hidden = false;
      this.disabled = false;
      this.textContent = '';
      this.className = '';
      this.parentElement = null;
      this.controls = true;
      this.playbackRate = 1;
      this.paused = true;
      this.currentTime = 0;
      this.classList = {
        set: new Set(),
        add(...cs) { cs.forEach(c => this.set.add(c)); },
        toggle(c, on) { if (on) this.set.add(c); else this.set.delete(c); }
      };
    }
    setAttribute(k, v) { this.attrs.set(k, String(v)); }
    getAttribute(k) { return this.attrs.get(k) ?? null; }
    append(...nodes) {
      for (const n of nodes) {
        if (n && n.isFragment) { this.append(...n.children); continue; }
        if (n) { n.parentElement = this; this.children.push(n); }
      }
    }
    after(...nodes) { this._after = nodes; }
    replaceChildren(...nodes) { this.children.length = 0; this.append(...nodes); }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      const list = this.listeners.get(type);
      if (list) this.listeners.set(type, list.filter(f => f !== fn));
    }
    dispatchEvent(ev) {
      for (const fn of this.listeners.get(ev.type) || []) fn(ev);
    }
    focus() { this._focused = true; }
  }
  const doc = {
    activeElement: null,
    fullscreenElement: null,
    fullscreenEnabled: false,
    defaultView: {alert() {}},
    createElement(tag) {
      const el = new FakeEl(tag);
      el.ownerDocument = doc;
      return el;
    },
    createTextNode(text) { return {nodeType: 3, textContent: text}; },
    createDocumentFragment() {
      const frag = {isFragment: true, children: [], append(...ns) { this.children.push(...ns); }};
      return frag;
    }
  };
  return {doc, FakeEl};
}

test('web/library-import-duplicates.js covers leaf normalization, legacy/canonical comments, quiz, and confirm fallback', async () => {
  const fp = {
    video: async id => `v:${id}`,
    attachment: async node => `a:${node?.id}`
  };
  const lessonEntry = {
    library_type: 'lesson',
    title: 'Lesson 1',
    tags: ['ASL', {name: 'Intro'}],
    favorite: true,
    asset_id: 'vid-1',
    description: [{type: 'attachment', id: 'att-1', name: 'notes.pdf', size: 10}],
    comments: [
      {body: 'Legacy comment', comment_kind: 'general', timestamp_ms: 1000, asset_id: 'vid-2', rich_text: []},
      {
        id: 'c1',
        purpose: 'instruction',
        content: {richText: [{type: 'text', text: 'Canonical'}], videos: [{instanceId: 'vi1', assetId: 'vid-3'}]}
      }
    ],
    annotations: [
      {
        id: 'a1',
        purpose: 'timedInstruction',
        videoInstanceId: 'vi1',
        timestampMs: 500,
        content: {richText: [], videos: []}
      }
    ],
    quiz: {written_response_enabled: true, questions: [{id: 'q1', prompt: 'P'}]}
  };
  const sig = await normalizeLibraryEntryForComparison(lessonEntry, fp);
  assert.ok(sig.includes('Lesson 1'));
  assert.ok(sig.includes('v:vid-3'));

  const dup = await analyzeLibraryZipDuplicates({
    archiveEntries: [{title: 'Lesson 1', description: []}, {title: 'Lesson 1', description: [{type: 'text', text: 'Diff'}]}],
    existingEntries: [{title: 'Lesson 1', description: []}],
    libraryType: 'lesson'
  });
  assert.equal(dup.counts.identical, 1);
  assert.equal(dup.counts.sameTitleDifferentContent, 1);

  const prevConfirm = globalThis.confirm;
  globalThis.confirm = () => false;
  try {
    const res = await confirmLibraryZipImport({heading: 'Lessons', preview: {entries: [{}], videos: 0, attachments: 0}, duplicates: dup});
    assert.equal(res.confirmed, false);
  } finally {
    globalThis.confirm = prevConfirm;
  }
});

test('web/studio-timed-markers.js covers default callbacks and focus restoration', () => {
  const {doc} = makeDom();
  const list = doc.createElement('div');
  doc.activeElement = {dataset: {feedbackId: 'e1'}};
  renderTimedMarkers(list, [
    {id: 'e1', timestampMs: 1000, endTimestampMs: 2500, status: 'draft', label: 'Note', content: {richText: [], videos: []}},
    {id: 'e2', timestampMs: 3000, status: 'published', content: {richText: [], videos: []}}
  ], {selectedId: 'e1', getQuizCorrectness: id => id === 'e2' ? {isCorrect: true} : {isCorrect: false}});
  assert.equal(list.children[0]._focused, true);

  const player = doc.createElement('video');
  const ctl = createTimedMarkerPlayback({player, markerList: list});
  ctl.renderMarkers();
  player.dispatchEvent({type: 'timeupdate'});
  player.dispatchEvent({type: 'seeked'});
  player.dispatchEvent({type: 'play'});
  player.dispatchEvent({type: 'pause'});
  ctl.destroy();
});

test('web/quiz-core.js, collection-tags.js, media-inspection.js, student-media-prefetch.js, playback-speed.js, teaching-description.js cover remaining branches', async () => {
  // quiz-core
  assert.equal(clampQuizSeek(NaN, {at_seconds: NaN}, 10), 0);
  assert.equal(clampQuizSeek(5, null, -1), 0);

  // collection-tags
  const {doc} = makeDom();
  const prevDoc = globalThis.document;
  globalThis.document = doc;
  try {
    const host = doc.createElement('div');
    renderTagRow(host, null, {showEditButton: false});
    assert.equal(host.children.length, 0);

    // playback-speed (default container=null + fullscreen fallback)
    const video = doc.createElement('video');
    attachPlaybackSpeedControls(video);
    assert.ok(video._after?.length === 1);

    // teaching-description
    assert.equal(hasTeachingDescription([{type: 'img', src: 'data:image/jpeg;base64,AA=='}]), true);
    assert.equal(hasTeachingDescription([{type: 'p', children: [{type: 'text', text: 'hi'}]}]), true);
    assert.equal(hasTeachingDescription([]), false);
    const parent = doc.createElement('div');
    const textSec = doc.createElement('section');
    const vidEl = doc.createElement('div');
    const res = renderVideoTextContent(parent, {
      videoNodes: [vidEl],
      hasVideo: true,
      textSection: textSec,
      nodes: [{type: 'p', children: [{type: 'text', text: 'Hello'}]}, {type: 'br'}],
      fallback: 'Fallback'
    });
    assert.equal(res.hasVideo, true);
    assert.equal(res.hasText, true);
    assert.equal(renderTeachingDescription(doc.createElement('div'), [], {fallback: 'Plain'}), true);
    assert.equal(renderTeachingDescription(doc.createElement('div'), [], {fallback: '   '}), false);
  } finally {
    globalThis.document = prevDoc;
  }

  // student-media-prefetch
  const pref = collectStudentPrefetchAssets({
    knownAssetIds: ['a1'],
    classes: [{
      units: [{
        assignments: [{
          comments: [
            {status: 'draft', content: {videos: [{assetId: 'a1'}]}},
            {status: 'published', content: {videos: [{assetId: ''}, {assetId: 'local:x'}, {assetId: 'a1'}]}}
          ]
        }]
      }]
    }]
  });
  assert.deepEqual(pref.flat(), ['a1']);

  // media-inspection default loadMediabunny
  await assert.rejects(() => inspectVideoBlob(new Blob([new Uint8Array([0, 1, 2])]), () => 'ok'));
});
