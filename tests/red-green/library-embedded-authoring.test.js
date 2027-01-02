import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {setImmediate as settle} from 'node:timers/promises';
import {mountClassLibrary} from '../../web/class-library-ui.js';

class Element {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.fields = new Map();
    this.attrs = new Map();
    this.value = '';
    this.dataset = {};
    this.disabled = false;
    this.isConnected = true;
    this.title = '';
    this.textContent = '';
  }
  append(...nodes) { this.children.push(...nodes); }
  insertBefore(node, ref) {
    const i = this.children.indexOf(node);
    if (i >= 0) this.children.splice(i, 1);
    const at = ref ? this.children.indexOf(ref) : -1;
    if (at < 0) this.children.push(node);
    else this.children.splice(at, 0, node);
  }
  after(node) { this.append(node); }
  setAttribute(name, value) { this.attrs.set(name, String(value)); }
  getAttribute(name) { return this.attrs.has(name) ? this.attrs.get(name) : null; }
  toggleAttribute(name, force) {
    const on = force === undefined ? !this.attrs.has(name) : Boolean(force);
    if (on) this.attrs.set(name, '');
    else this.attrs.delete(name);
    return on;
  }
  hasAttribute(name) { return this.attrs.has(name); }
  replaceChildren(...nodes) { this.children = nodes; }
  querySelector(selector) {
    if (!this.fields.has(selector)) this.fields.set(selector, new Element(selector));
    return this.fields.get(selector);
  }
  querySelectorAll(tags) {
    const allowed = tags.split(',');
    return this.children.flatMap(child => [
      ...(allowed.includes(child.tag) ? [child] : []),
      ...child.querySelectorAll(tags)
    ]);
  }
}

test('Library Edit in Studio launches embedded authoring context, exposes accessible read-only reason, persists via workspace.save, and retires standalone Library edit routes', async t => {
  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement: tag => new Element(tag),
    getElementById: id => ({
      content: {firstElementChild: {cloneNode: () => new Element(id)}}
    })
  };
  t.after(() => {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  });

  const entry = {
    library_type: 'unit',
    id: 'unit-1',
    title: 'Unit One',
    revision: 1,
    tags: [],
    favorite: false,
    items: [
      {id: 'lesson-1', type: 'lesson', title: 'Lesson One', comments: []},
      {id: 'linked-1', type: 'lesson', title: 'Linked Lesson', library_id: 'ext-1', reuse_mode: 'link'}
    ]
  };

  let readOnly = true;
  const launches = [];
  const workspace = {
    isReadOnly: () => readOnly,
    list: async () => [entry],
    records: async () => [],
    refresh: async () => {}
  };

  const host = new Element('main');
  mountClassLibrary(host, {
    workspace,
    type: 'unit',
    catalog: {save: async () => {}},
    onOpenStudio: async payload => { launches.push(payload); }
  });
  await settle();
  const readerPage = host.children.at(-1);
  assert.equal(readerPage.querySelector('.teaching-library-toolbar').hasAttribute('data-read-only'), true);
  const readerButtons = readerPage.querySelector('[data-entries]').children[0]
    .querySelector('[data-outline]').querySelectorAll('button');
  assert.equal(readerButtons.find(node => node.textContent === 'Edit in Studio'), undefined);
  const readerViewBtn = readerButtons.find(node => node.textContent === 'View in Studio');
  assert.equal(readerViewBtn.disabled, false);
  assert.equal(readerViewBtn.dataset.studioOpen, 'true');
  assert.equal(readerViewBtn.getAttribute('aria-description'), null);
  assert.equal(readerViewBtn.title, '');

  // Editable Library invokes onOpenStudio with structured {entry, node, returnFocus} rather than a Studio popup URL.
  readOnly = false;
  const prevOnline = Object.getOwnPropertyDescriptor(globalThis.navigator, 'onLine');
  Object.defineProperty(globalThis.navigator, 'onLine', {value: false, configurable: true});
  t.after(() => {
    if (prevOnline) Object.defineProperty(globalThis.navigator, 'onLine', prevOnline);
    else delete globalThis.navigator.onLine;
  });

  const editorHost = new Element('main');
  mountClassLibrary(editorHost, {
    workspace,
    type: 'unit',
    catalog: {save: async () => {}},
    onOpenStudio: async payload => { launches.push(payload); }
  });
  await settle();
  const editorPage = editorHost.children.at(-1);
  const editorEditBtn = editorPage.querySelector('[data-entries]').children[0]
    .querySelector('[data-outline]').querySelectorAll('button')
    .find(node => node.textContent === 'Edit in Studio');

  assert.equal(editorEditBtn.disabled, false, 'Embedded authoring must remain launchable offline');
  await editorEditBtn.onclick();
  assert.equal(launches.length, 1);
  assert.equal(typeof launches[0], 'object');
  assert.equal(launches[0].entry.id, 'unit-1');
  assert.equal(launches[0].node.id, 'lesson-1');
  assert.equal(launches[0].returnFocus, editorEditBtn);

  // Verify the shared Library authoring adapter enforces ownership, links, canonical IDs, and patch persistence.
  const {
    loadLibraryAuthoringTarget,
    saveLibraryAuthoringPatch,
    libraryStudioDisabledReason
  } = await import('../../web/classes-data/library-authoring-source.js');

  assert.match(libraryStudioDisabledReason({readOnly: true}), /read-only/i);
  assert.match(libraryStudioDisabledReason({readOnly: false, blocked: true}), /pending/i);
  assert.equal(libraryStudioDisabledReason({readOnly: false, blocked: false}), '');

  let stored = structuredClone(entry);
  const savedDocs = [];
  const adapterWorkspace = {
    isReadOnly: () => false,
    records: async () => [],
    get: async id => (id === stored.id ? structuredClone(stored) : null),
    save: async next => {
      savedDocs.push(structuredClone(next));
      stored = {...structuredClone(next), revision: next.revision + 1};
      return {status: 'saved', record: {id: stored.id, revision: stored.revision}};
    }
  };

  const resolved = await loadLibraryAuthoringTarget({
    accountId: 'teacher-1',
    workspace: adapterWorkspace,
    entryId: 'unit-1',
    nodeId: 'lesson-1',
    canEdit: () => true
  });
  assert.deepEqual(resolved.source, {
    accountId: 'teacher-1',
    workspace: 'unit',
    documentId: 'unit-1',
    nodeId: 'lesson-1'
  });
  assert.equal(resolved.breadcrumb, 'Unit One / Lesson One');

  await assert.rejects(
    () => loadLibraryAuthoringTarget({
      accountId: 'teacher-1',
      workspace: adapterWorkspace,
      entryId: 'unit-1',
      nodeId: 'linked-1',
      canEdit: () => true
    }),
    /Owned Library item is unavailable/
  );

  const patchResult = await saveLibraryAuthoringPatch({
    accountId: 'teacher-1',
    workspace: adapterWorkspace,
    entryId: 'unit-1',
    nodeId: 'lesson-1',
    patch: {comments: [{
      id: 'c-1',
      owner: {scope: 'library', entryId: 'unit-1', libraryType: 'unit', itemId: 'lesson-1'},
      authorId: 'teacher-1',
      authorRole: 'teacher',
      purpose: 'instruction',
      status: 'published',
      content: {richText: [{type: 'p', children: [{type: 'text', text: 'Hello'}]}], videos: []},
      parentId: null,
      videoInstanceId: null,
      timestampMs: null,
      createdAt: 5000,
      updatedAt: 5000
    }]},
    isActive: () => true,
    now: 5000
  });
  assert.equal(savedDocs.length, 1);
  assert.equal(patchResult.item.comments[0].content.richText[0].children[0].text, 'Hello');
  assert.equal(patchResult.entry.items[1].id, 'linked-1');

  // Verify standalone Library edit routes and lock transfer are retired.
  const appJs = readFileSync(new URL('../../web/app.js', import.meta.url), 'utf8');
  const libraryPageJs = readFileSync(new URL('../../web/library-page.js', import.meta.url), 'utf8');
  assert.doesNotMatch(appJs, /studioBlobLibrary|openBlobLibrary|renderLibraryDiscussion|saveLibraryEntryContent/);
  assert.match(appJs, /legacyLibraryEditUrl/);
  assert.doesNotMatch(libraryPageJs, /openLibraryItemInStudio|Resume Library|canNavigateExistingStudioTab/);
});
