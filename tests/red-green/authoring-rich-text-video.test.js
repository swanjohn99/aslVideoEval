import test from 'node:test';
import assert from 'node:assert/strict';
import {launchClassesAuthoringSource} from '../../web/classes-data/classes-authoring-source.js';
import {mountAuthoring} from '../../web/studio-authoring.js';

function fakeDashboard() {
  const lesson = {id: 'lesson-1', type: 'lesson', title: 'Lesson 1', publication_state: 'draft', comments: []};
  const assignment = {id: 'assign-1', type: 'assignment', title: 'Assign 1', publication_state: 'published', comments: []};
  const course = {
    id: 'class-1',
    title: 'ASL 101',
    units: [{id: 'unit-1', title: 'Unit 1', content_items: [lesson, assignment]}]
  };
  return {
    accountId: 'teacher-1',
    editable: true,
    dashboard: {classes_teaching: [course]},
    classStates: {'class-1': {revision: 1, dirty: false, pending: false, sending: false}}
  };
}

test('Embedded Authoring activates for supported Classes lessons, retains legacy route for assignments, and wires editor actions', async () => {
  const state = fakeDashboard();
  let mounted = 0;
  let launched = 0;
  const baseOps = {
    current: () => state,
    online: () => true,
    save: async () => {},
    mount: async () => { mounted++; return {mounted: true}; },
    shouldMount: resolved => resolved.kind === 'lesson',
    launch: async () => { launched++; return {launched: true}; }
  };

  await launchClassesAuthoringSource(
    {accountId: 'teacher-1', kind: 'assignment', classId: 'class-1', unitId: 'unit-1', itemId: 'assign-1'},
    baseOps
  );
  assert.equal(launched, 1, 'RED-GREEN: launchClassesAuthoringSource must retain the legacy route when shouldMount returns false');
  assert.equal(mounted, 0);

  await launchClassesAuthoringSource(
    {accountId: 'teacher-1', kind: 'lesson', classId: 'class-1', unitId: 'unit-1', itemId: 'lesson-1'},
    baseOps
  );
  assert.equal(mounted, 1, 'Supported lesson workflow must mount embedded Authoring');
  assert.equal(launched, 1);

  // Verify mountAuthoring enables interactive editor controls when options.editor is provided.
  const controls = new Map();
  const makeControl = () => Object.assign(new EventTarget(), {
    focus() {},
    dataset: {},
    hidden: false,
    disabled: false,
    textContent: '',
    value: '',
    setAttribute(name, value) { this[name] = value; },
    removeAttribute(name) { delete this[name]; },
    replaceChildren() {},
    append() {},
    classList: {toggle() {}, add() {}, remove() {}}
  });
  const list = {rows: [], replaceChildren() { this.rows = []; }, append(row) { this.rows.push(row); }};
  const empty = {hidden: true};
  const template = {content: {cloneNode() {
    const button = makeControl(), body = makeControl();
    return {button, body, querySelector(key) { return key.includes('-select') ? button : body; }};
  }}};
  const root = {
    hidden: true,
    inert: true,
    querySelector(key) {
      if (key.includes('-list')) return list;
      if (key.includes('-empty')) return empty;
      if (key.includes('-row')) return template;
      if (!controls.has(key)) controls.set(key, makeControl());
      return controls.get(key);
    }
  };
  const item = state.dashboard.classes_teaching[0].units[0].content_items[0];
  const session = await mountAuthoring(root, {
    source: {accountId: 'teacher-1', workspace: 'classes', documentId: 'class-1', nodeId: 'lesson-1'},
    canEdit: () => true,
    locks: {request: (name, opts, grant) => grant({name})},
    backLabel: '← Back to Classes',
    breadcrumb: 'ASL 101 / Unit 1 / Lesson 1',
    item,
    actions: {back: () => session.dispose()},
    editor: {
      getItem: () => item,
      savePatch: async () => item,
      canDelete: () => true
    }
  });
  assert.ok(session);
  assert.equal(root.querySelector('[data-authoring-text]').disabled, false, 'Editor option must enable Add instructions action');
  assert.equal(root.querySelector('[data-authoring-record]').disabled, false, 'Editor option must enable Record instruction video action');
  assert.equal(root.querySelector('[data-authoring-upload]').disabled, false, 'Editor option must enable Upload instruction video action');
  session.dispose();
});
