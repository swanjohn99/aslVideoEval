import test from 'node:test';
import assert from 'node:assert/strict';
import {
  rebaseMediaWorkspace,
  mergeMediaWorkflowReceipt,
  queueFeedbackMedia,
  resolvePendingFeedbackMedia
} from '../../web/workspace-media-rebase.js';
import {
  LIBRARY_EXPORT_VERSION,
  libraryDescriptionWithoutImages,
  libraryDescriptionText,
  normalizedTags,
  rankLibraryEntries,
  filterLibraryEntries,
  libraryTagCounts,
  stripEmbeddedImages,
  exportLibraryEntries,
  prepareLibraryImport
} from '../../web/shared-library-operations.js';
import {
  nextUnansweredQuestion,
  clampQuizSeek,
  extractVideoQuestionCheckpoints
} from '../../web/quiz-core.js';
import {
  groupStudentReviews,
  reviewCounts,
  reviewCountLabel
} from '../../web/student-thread-review.js';
import {inspectVideoBlob} from '../../web/media-inspection.js';
import {
  attachmentMime,
  isCommentAttachment,
  commentAttachments,
  normalizeCommentRichText,
  commentPlainText,
  commentPreview,
  publishedCommentAttachmentIds
} from '../../shared/classes-data/comment-rich-text.js';
import {
  renderTagRow,
  renderTagChoices,
  positionTagPopover,
  tagFilterButton,
  configureFavoriteButton,
  createTagPicker,
  tagPickerElements,
  bindTagPicker,
  renderTagPickerControls
} from '../../web/collection-tags.js';
import {createAssessmentEditor} from '../../web/classes-data/assessment-editor.js';

function makeEl(tag = 'div') {
  const attrs = new Map();
  const classes = new Set();
  const listeners = new Map();
  const el = {
    tagName: tag.toUpperCase(),
    id: '',
    type: '',
    name: '',
    value: '',
    checked: false,
    disabled: false,
    hidden: false,
    textContent: '',
    placeholder: '',
    htmlFor: '',
    offsetWidth: 200,
    offsetHeight: 160,
    style: {},
    dataset: {},
    children: [],
    parentNode: null,
    classList: {
      add(...xs) { xs.forEach(x => classes.add(x)); },
      remove(...xs) { xs.forEach(x => classes.delete(x)); },
      contains: x => classes.has(x)
    },
    get className() { return [...classes].join(' '); },
    set className(v) { classes.clear(); for (const c of String(v || '').split(/\s+/).filter(Boolean)) classes.add(c); },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === 'id') el.id = String(v);
      if (k.startsWith('data-')) {
        const key = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        el.dataset[key] = String(v);
      }
    },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    removeAttribute(k) { attrs.delete(k); },
    append(...nodes) {
      for (const n of nodes) {
        if (n && typeof n === 'object') { n.parentNode = el; el.children.push(n); }
      }
    },
    replaceChildren(...nodes) {
      for (const c of el.children) if (c && typeof c === 'object') c.parentNode = null;
      el.children = [];
      el.append(...nodes);
    },
    remove() {
      if (!el.parentNode) return;
      el.parentNode.children = el.parentNode.children.filter(c => c !== el);
      el.parentNode = null;
    },
    addEventListener(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    dispatchEvent(ev) {
      for (const fn of listeners.get(ev.type) || []) fn(ev);
    },
    focus() {},
    showPopover() {},
    getBoundingClientRect: () => ({left: 20, bottom: 40, top: 10, right: 120, width: 100, height: 30}),
    closest(sel) {
      let cur = el;
      while (cur) {
        if (matches(cur, sel)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    querySelectorAll(sel) {
      const out = [];
      const walk = node => {
        for (const c of node.children || []) {
          if (c && typeof c === 'object' && c.tagName) {
            if (matches(c, sel)) out.push(c);
            walk(c);
          }
        }
      };
      walk(el);
      return out;
    },
    querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
    cloneNode() {
      const copy = makeEl(tag);
      copy.id = el.id;
      copy.type = el.type;
      copy.value = el.value;
      copy.className = el.className;
      copy.textContent = el.textContent;
      for (const [k, v] of attrs) copy.setAttribute(k, v);
      for (const c of el.children) if (c.cloneNode) copy.append(c.cloneNode(true));
      return copy;
    }
  };
  return el;
}

function matches(el, sel) {
  if (sel.startsWith('#')) return el.id === sel.slice(1);
  if (sel.startsWith('.')) return el.classList.contains(sel.slice(1));
  const attr = sel.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
  if (attr) return attr[2] === undefined ? el.getAttribute(attr[1]) !== null : el.getAttribute(attr[1]) === attr[2];
  const tagAttr = sel.match(/^([a-z0-9]+)\[type="([^"]+)"\]$/i);
  if (tagAttr) return el.tagName === tagAttr[1].toUpperCase() && el.type === tagAttr[2];
  return el.tagName === sel.toUpperCase();
}

test('workspace-media-rebase.js covers rebase, receipt merge, queueFeedbackMedia, and resolvePendingFeedbackMedia', async () => {
  assert.throws(() => rebaseMediaWorkspace({local: null, remote: {}}), TypeError);
  assert.throws(() => mergeMediaWorkflowReceipt({workspace: null, receipt: {}}), TypeError);

  const base = {
    session: {user: 'u1'},
    extra: 'old',
    library: [{id: '1', title: 'Old'}, {id: '2', title: 'Same'}],
    assignments: [{id: 'a1', title: 'A1', response_policy: 'old'}]
  };
  const local = {
    session: {user: 'u1-local'},
    extra: 'new-local',
    library: [{id: '1', title: 'Local1'}, {id: '2', title: 'Same'}, {id: '3', title: 'Added'}],
    assignments: [{id: 'a1', title: 'A1-local', replacement_policy: 'stale'}]
  };
  const remote = {
    session: {user: 'u1-remote'},
    extra: 'old',
    library: [{id: '1', title: 'Remote1'}, {id: '2', title: 'Remote2'}],
    assignments: [{id: 'a1', title: 'A1-remote', response_policy: 'server-policy'}],
    submissions: 'not-an-array'
  };
  const r1 = rebaseMediaWorkspace({base, local, remote, preferLocal: true});
  assert.equal(r1.conflicts.length, 2);
  assert.equal(r1.state.session.user, 'u1-local');
  assert.equal(r1.state.extra, 'new-local');
  assert.equal(r1.state.assignments[0].response_policy, 'server-policy');
  assert.equal('replacement_policy' in r1.state.assignments[0], false);

  const r2 = rebaseMediaWorkspace({base, local, remote, preferLocal: false});
  assert.equal(r2.state.library.find(x => x.id === '1').title, 'Remote1');

  const ws = {library: [{id: '1', title: 'T'}]};
  assert.equal(mergeMediaWorkflowReceipt({workspace: ws, receipt: {}, expectedRevision: 1, currentRevision: 2}).reason, 'stale-revision');
  assert.equal(mergeMediaWorkflowReceipt({workspace: ws, receipt: {}}).reason, 'no-target');
  assert.equal(mergeMediaWorkflowReceipt({workspace: ws, receipt: {destination: {collection: 'missing', id: '1'}}}).reason, 'unknown-collection');
  assert.equal(mergeMediaWorkflowReceipt({workspace: ws, receipt: {target: {collection: 'library', id: '9'}}}).reason, 'target-removed');
  assert.equal(mergeMediaWorkflowReceipt({workspace: ws, receipt: {target: {collection: 'library', id: '1'}, values: {title: 'New'}}, edits: {'1': {title: true}}}).reason, 'foreground-edit');
  const applied = mergeMediaWorkflowReceipt({workspace: ws, receipt: {target: {collection: 'library', id: '1'}, patch: {title: 'Updated'}}});
  assert.equal(applied.applied, true);
  assert.equal(applied.state.library[0].title, 'Updated');

  assert.equal(await queueFeedbackMedia({}), null);
  await assert.rejects(() => queueFeedbackMedia({file: new Blob(['a'])}));
  const pending = await queueFeedbackMedia({
    file: new Blob(['a']),
    details: {k: 1},
    session: {enqueue: async () => ({pending: true, job_id: 'j1'})}
  });
  assert.equal(pending.status, 'pending');
  const ready = await queueFeedbackMedia({
    file: new Blob(['a']),
    upload: async () => ({pending: false, asset: {id: 'a1'}})
  });
  assert.equal(ready.status, 'ready');

  assert.equal(await resolvePendingFeedbackMedia(null), null);
  let resolvedAsset = null;
  await resolvePendingFeedbackMedia(pending, {
    session: {awaitSynced: async () => ({asset: {id: 'a2'}})},
    onResolved: a => { resolvedAsset = a; }
  });
  assert.equal(resolvedAsset.id, 'a2');
  await resolvePendingFeedbackMedia(ready, {onResolved: a => { resolvedAsset = a; }});
  assert.equal(resolvedAsset.id, 'a1');
});

test('shared-library-operations.js covers sanitization, ranking, tag counts, export, and import validation', () => {
  assert.deepEqual(libraryDescriptionWithoutImages('hello'), [{type: 'p', children: [{type: 'text', text: 'hello'}]}]);
  assert.deepEqual(libraryDescriptionWithoutImages(''), []);
  assert.deepEqual(libraryDescriptionWithoutImages([{type: 'p', children: [{type: 'img'}, {type: 'br'}, {type: 'text', text: 'ok'}]}]), [{type: 'p', children: [{type: 'br'}, {type: 'text', text: 'ok'}]}]);
  assert.throws(() => libraryDescriptionWithoutImages(123));
  assert.throws(() => libraryDescriptionWithoutImages([{type: 'attachment'}]));
  assert.throws(() => libraryDescriptionWithoutImages([{type: 'script', children: []}]));
  assert.throws(() => libraryDescriptionWithoutImages([null]));
  let deep = [{type: 'text', text: 'x'}];
  for (let i = 0; i < 14; i++) deep = [{type: 'p', children: deep}];
  assert.throws(() => libraryDescriptionWithoutImages(deep));

  assert.equal(libraryDescriptionText([{type: 'p', children: [{type: 'text', text: 'hi'}, {type: 'attachment', name: 'a.pdf'}]}]), 'hi a.pdf');
  assert.equal(libraryDescriptionText('raw'), 'raw');
  assert.equal(libraryDescriptionText(null), '');

  assert.deepEqual(normalizedTags({tags: 'a, b , a, '}), ['a', 'b']);
  const entries = [
    {id: '1', title: 'Greetings', tags: ['Core'], favorite: true, description: [{type: 'p', children: [{type: 'text', text: 'Wave hello'}]}]},
    {id: '2', title: 'Greetings Extended', tags: ['Core', 'Unit 2'], favorite: false, description: 'Extra'},
    {id: '3', title: 'Other', tags: ['Unit 2'], favorite: false, description: 'Contains greetings word'}
  ];
  const ranked = rankLibraryEntries(entries, {query: 'greetings', tags: ['Core']});
  assert.equal(ranked.titleMatches.length, 2);
  assert.equal(filterLibraryEntries(entries, {query: 'greetings'}).length, 3);
  assert.equal(filterLibraryEntries(entries, {favoritesOnly: true}).length, 1);
  assert.deepEqual(libraryTagCounts(entries), [{tag: 'Core', count: 2}, {tag: 'Unit 2', count: 2}]);
  assert.equal(stripEmbeddedImages('<p>ok<picture><img src="x"></picture><img src="y"><svg><path/></svg></p>'), '<p>ok</p>');

  const exported = exportLibraryEntries(
    [{id: '1', title: 'A', tags: ['T'], favorite: true, description: 'Body', assignment: {mode: 'v'}, asset_id: 'as1', media_file: 'media/a.mp4'}],
    {libraryType: 'assignment', selectedIds: ['1']}
  );
  assert.ok(exported.includes(`"version": ${LIBRARY_EXPORT_VERSION}`));

  const imp = prepareLibraryImport(exported, [{id: 'old', title: 'Existing'}], {
    libraryType: 'assignment',
    onDuplicate: 'update',
    resolveAsset: id => id === 'as1',
    resolveMedia: f => f === 'media/a.mp4'
  });
  assert.equal(imp.records.length, 1);
  assert.equal(imp.records[0].importAction, 'create');

  const mixed = prepareLibraryImport({
    format: 'clipresponse-library',
    version: 2,
    libraryType: 'unit',
    entries: [
      {title: ''},
      {title: 'x'.repeat(201)},
      {title: 'Dup', description: 'one'},
      {title: 'Dup', description: 'two'},
      {title: 'Existing', description: 'skip me'},
      {title: 'TooManyTags', description: 'body', tags: Array.from({length: 13}, (_, i) => 't' + i)},
      {title: 'MissingMedia', description: '', asset_id: 'missing', media_file: 'media/missing.mp4'},
      {title: 'WithWarn', description: 'text', asset_id: 'missing'}
    ]
  }, [{id: 'e1', title: 'Existing'}], {libraryType: 'unit', onDuplicate: 'skip'});
  assert.equal(mixed.records.length, 2);
  assert.ok(mixed.skipped.length >= 5);
  assert.ok(mixed.warnings.length >= 2);
  assert.throws(() => prepareLibraryImport({format: 'bad'}, []));
  assert.throws(() => prepareLibraryImport(exported, [], {libraryType: 'assignment', onDuplicate: 'bad'}));
});

test('quiz-core.js, student-thread-review.js, and media-inspection.js cover all branches', async () => {
  const comments = [
    {id: 'q2', comment_kind: 'question', timestamp: 20, body: 'Second', question: {prompt: 'P2', choices: ['A']}, parent_comment_id: null},
    {id: 'q1', comment_kind: 'question', timestamp: 10, body: 'First', parent_comment_id: null},
    {id: 'qDraft', comment_kind: 'question', timestamp: 5, status: 'draft', parent_comment_id: null},
    {id: 'a1', is_teacher: false, author_id: 's1', parent_comment_id: 'q1', body: 'Ans1'},
    {id: 'aOther', is_teacher: false, author_id: 's2', parent_comment_id: 'q2', body: 'Ans2'},
    {id: 'aDraft', is_teacher: false, author_id: 's1', parent_comment_id: 'q2', status: 'draft', body: 'Draft'}
  ];
  const {questions, answeredIds, answersByQuestionId} = extractVideoQuestionCheckpoints(comments, {studentId: 's1'});
  assert.equal(questions.length, 2);
  assert.equal(nextUnansweredQuestion(questions, answeredIds).id, 'q2');
  assert.equal(nextUnansweredQuestion(questions, new Set(['q1', 'q2'])), null);
  assert.equal(answersByQuestionId.get('q1'), 'Ans1');
  assert.equal(clampQuizSeek(25, questions[1], 60), 20);
  assert.equal(clampQuizSeek(25, null, 60), 25);
  assert.equal(clampQuizSeek(25, null, NaN), 0);

  const groups = groupStudentReviews([
    {id: '1', author_id: 's1', author_name: 'Alice', created_at: 200},
    {id: '2', author_id: 's1', author_name: 'Alice', created_at: 100},
    {id: '3', author_id: 's2', created_at: 300},
    {id: '4', is_teacher: true, author_id: 't1', created_at: 400},
    {id: '5', status: 'draft', author_id: 's3', created_at: 500}
  ], [{student_id: 's2', reviewed_at: 1000, student_revision: 2}]);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].student_id, 's1');
  const counts = reviewCounts(groups);
  assert.deepEqual(counts, {remaining: 1, reviewed: 1, unknown: 0});
  assert.equal(reviewCountLabel(null), '');
  assert.equal(reviewCountLabel({unknown: 1, remaining: 0, reviewed: 0}), 'Review count pending refresh');
  assert.equal(reviewCountLabel(counts), '1 remaining');
  assert.equal(reviewCountLabel({unknown: 0, remaining: 0, reviewed: 2}), 'All reviewed');
  assert.equal(reviewCountLabel({unknown: 0, remaining: 0, reviewed: 0}), '0 remaining');

  let disposed = false;
  const inspected = await inspectVideoBlob(new Blob(['mp4']), async ({track}) => track.codec, {
    loadModule: async () => ({
      ALL_FORMATS: ['mp4'],
      BlobSource: class { constructor(b) { this.b = b; } },
      Input: class {
        async getPrimaryVideoTrack() { return {codec: 'avc1'}; }
        dispose() { disposed = true; }
      }
    })
  });
  assert.equal(inspected, 'avc1');
  assert.equal(disposed, true);
});

test('comment-rich-text.js covers normalization, attachments, links, plain text, preview, and published IDs', () => {
  const att = {
    type: 'attachment',
    id: 'attachment:00000000-0000-4000-8000-000000000001',
    name: 'photo.png',
    size: 1024,
    created_at: 1000,
    alt: '  Handshape  '
  };
  assert.equal(attachmentMime('photo.png'), 'image/png');
  assert.equal(attachmentMime('doc.exe'), null);
  assert.equal(isCommentAttachment(att), true);
  assert.equal(commentAttachments([{type: 'p', children: [att]}]).length, 1);

  const normalized = normalizeCommentRichText([
    {type: 'p', children: [{type: 'text', text: 'Hello '}, {type: 'br'}, {type: 'a', href: 'https://example.org', children: [{type: 'text', text: 'link'}]}, att]}
  ]);
  assert.equal(normalized.length, 1);
  assert.ok(commentPlainText(normalized, {includeFiles: true}).includes('[photo.png]'));
  assert.ok(!commentPlainText(normalized, {includeFiles: false}).includes('[photo.png]'));
  assert.ok(commentPreview({rich_text: normalized}, 8).endsWith('…'));
  assert.equal(commentPreview({body: 'Plain fallback'}), 'Plain fallback');
  assert.deepEqual(publishedCommentAttachmentIds([
    {status: 'published', rich_text: [att]},
    {status: 'draft', rich_text: [{...att, id: 'attachment:00000000-0000-4000-8000-000000000002'}]}
  ]), [att.id]);

  assert.throws(() => normalizeCommentRichText('not-array'));
  assert.throws(() => normalizeCommentRichText([{type: 'script', children: []}]));
  assert.throws(() => normalizeCommentRichText([{type: 'a', href: 'javascript:alert(1)', children: []}]));
  assert.throws(() => normalizeCommentRichText([{type: 'a', href: 'not a url', children: []}]));
  assert.throws(() => normalizeCommentRichText([{...att, size: 11 * 1024 * 1024}]));
  assert.throws(() => normalizeCommentRichText([{type: 'text', text: 'a'.repeat(5001)}]));
});

test('collection-tags.js and assessment-editor.js cover tag rows, choices, popovers, favorites, and editor modes', t => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  t.after(() => {
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
    if (prevWin === undefined) delete globalThis.window; else globalThis.window = prevWin;
  });

  const pickerTpl = makeEl('div');
  pickerTpl.setAttribute('data-tag-part', 'tag-popover');
  for (const part of ['existing-tags', 'new-tag-input', 'tag-count', 'tag-note', 'add-tag', 'cancel-tags', 'save-tags']) {
    const child = makeEl(part.includes('input') ? 'input' : part.includes('tag') ? 'button' : 'div');
    child.setAttribute('data-tag-part', part);
    pickerTpl.append(child);
  }
  const newLabel = makeEl('label');
  newLabel.setAttribute('data-new-tag-label', '');
  pickerTpl.append(newLabel);

  const assessTpl = makeEl('div');
  const h3 = makeEl('h3');
  const legacy = makeEl('div'); legacy.setAttribute('data-legacy', '');
  const quiz = makeEl('div'); quiz.setAttribute('data-quiz', '');
  const guidance = makeEl('p'); guidance.setAttribute('data-guidance', '');
  const choices = makeEl('fieldset'); choices.className = 'classes-response-choices';
  for (const mode of ['choice', 'video', 'written']) {
    const lbl = makeEl('label');
    const radio = makeEl('input'); radio.type = 'radio'; radio.value = mode;
    const span = makeEl('span'); span.className = 'classes-choice-label';
    lbl.append(radio, span);
    choices.append(lbl);
  }
  const inheritField = makeEl('label'); inheritField.setAttribute('data-inherit-field', '');
  const inheritInput = makeEl('input'); inheritInput.type = 'checkbox';
  const inheritSpan = makeEl('span');
  inheritField.append(inheritInput, inheritSpan);
  const row = makeEl('div'); row.className = 'classes-assessment-row';
  const cont = makeEl('input'); cont.type = 'checkbox'; cont.setAttribute('data-continuous', '');
  const timed = makeEl('input'); timed.type = 'checkbox'; timed.setAttribute('data-timed', '');
  const limitInline = makeEl('div'); limitInline.className = 'classes-limit-inline';
  const limit = makeEl('input'); limit.setAttribute('data-limit', '');
  const attempts = makeEl('input'); attempts.setAttribute('data-attempts', '');
  limitInline.append(limit);
  row.append(cont, timed, limitInline, attempts);
  assessTpl.append(h3, legacy, quiz, guidance, choices, inheritField, row);

  const templates = new Map([
    ['collection-tag-picker-template', {content: {firstElementChild: pickerTpl}}],
    ['classes-assessment-template', {content: {firstElementChild: assessTpl}}]
  ]);
  globalThis.window = {innerWidth: 1024, innerHeight: 768};
  globalThis.document = {
    createElement: tag => makeEl(tag),
    createTextNode: text => ({nodeType: 3, textContent: text}),
    getElementById: id => templates.get(id) || null
  };

  // collection-tags.js
  let edited = 0;
  const host = makeEl('div');
  renderTagRow(host, ['Core'], {clickable: true, showEditButton: true, onEdit: () => { edited++; }});
  host.children[0].onclick();
  host.children[1].onclick();
  assert.equal(edited, 2);
  renderTagRow(host, ['Core'], {clickable: false, showEditButton: false, onEdit: () => {}});
  assert.equal(host.children.length, 1);

  let nextDraft = null;
  renderTagChoices(host, {known: ['Alpha', 'Beta'], draft: ['Alpha'], onChange: d => { nextDraft = d; }});
  host.children[0].onclick();
  assert.deepEqual(nextDraft, []);
  host.children[1].onclick();
  assert.deepEqual(nextDraft, ['Alpha', 'Beta']);

  const pop = createTagPicker('cls', {noun: 'class', inline: false});
  const els = tagPickerElements(pop, 'cls');
  let added = null, canceled = 0, saved = 0;
  bindTagPicker(els, {onAdd: v => { added = v; }, onCancel: () => { canceled++; }, onSave: () => { saved++; }});
  els.input.value = 'NewTag';
  els.add.dispatchEvent({type: 'click'});
  els.input.dispatchEvent({type: 'keydown', key: 'Enter', preventDefault() {}});
  els.cancel.dispatchEvent({type: 'click'});
  els.save.dispatchEvent({type: 'click'});
  assert.equal(added, 'NewTag');
  assert.equal(canceled, 1);
  assert.equal(saved, 1);
  renderTagPickerControls(els, {known: ['Core'], draft: ['Core'], changed: true, onChange: () => {}});
  positionTagPopover(pop, host);

  const inlinePop = createTagPicker('inl', {inline: true});
  assert.equal(inlinePop.getAttribute('role'), 'group');
  const fBtn = tagFilterButton({tag: 'Core', count: 3, selected: true, onToggle: () => {}});
  assert.equal(fBtn.getAttribute('aria-pressed'), 'true');
  const fav = configureFavoriteButton(makeEl('button'), {favorite: true, onToggle: () => {}});
  assert.equal(fav.textContent, '★');
  configureFavoriteButton(fav, {favorite: false, onToggle: () => {}});
  assert.equal(fav.textContent, '☆');

  // assessment-editor.js: libraryMode
  let changes = 0;
  const libEd = createAssessmentEditor({expected_response_format: 'video'}, {libraryMode: true, onChange: () => { changes++; }});
  assert.deepEqual(libEd.changedPatch(), {});
  libEd.setDisabled(true);
  libEd.element.querySelectorAll('input[type="radio"]')[2].checked = true;
  libEd.element.querySelectorAll('input[type="radio"]')[1].checked = false;
  libEd.element.querySelectorAll('input[type="radio"]')[2].onchange();
  assert.deepEqual(libEd.changedPatch(), {expected_response_format: 'written'});
  assert.ok(changes >= 1);

  // assessment-editor.js: class mode with inherited response mode
  const clsEd = createAssessmentEditor({}, {inheritedResponseMode: 'video', onChange: () => { changes++; }});
  assert.equal(clsEd.getValue().response_mode, 'video');
  assert.deepEqual(clsEd.changedPatch(), {});
  const radios = clsEd.element.querySelectorAll('input[type="radio"]');
  radios[1].checked = false;
  radios[2].checked = true;
  radios[2].onchange();
  const timedBox = clsEd.element.querySelector('[data-timed]');
  timedBox.checked = true;
  timedBox.onchange();
  const limitInput = clsEd.element.querySelector('[data-limit]');
  limitInput.value = '90';
  limitInput.oninput();
  const attemptsInput = clsEd.element.querySelector('[data-attempts]');
  attemptsInput.value = '3';
  attemptsInput.oninput();
  const patch = clsEd.changedPatch();
  assert.equal(patch.assessment.response_mode, 'written');
  assert.equal(patch.assessment.time_limit_seconds, 90);
  assert.equal(patch.assessment.max_attempts, 3);
  assert.equal(patch.response_mode_override, 'written');
  const inhInput = clsEd.element.querySelector('[data-inherit-field]').querySelector('input');
  inhInput.checked = true;
  inhInput.onchange();
  assert.equal(clsEd.getValue().response_mode, 'video');
  clsEd.setDisabled(true);

  // assessment-editor.js: class mode without inherited response mode
  const plainEd = createAssessmentEditor({assessment: {type: 'submission', response_mode: 'written', continuous_recording: true, timed_recording: false, time_limit_seconds: null, max_attempts: null}});
  assert.equal(plainEd.getValue().continuous_recording, true);
});
