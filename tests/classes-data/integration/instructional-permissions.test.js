import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NODE_MODES,
  isDirectLink,
  findControllingLinkedAncestor,
  resolveInstructionalPermissions,
  describeDetachTransition,
  formatDetachConfirmation
} from '../../../shared/classes-data/instructional-permissions.js';
import {detachLinkInPlace} from '../../../shared/classes-data/library-model.js';
import {applyCommand} from '../../../web/classes-data/render-model.js';
import {
  resolveClassesAuthoringSource,
  launchClassesAuthoringSource
} from '../../../web/classes-data/classes-authoring-source.js';
import {bindStudioAuthoringCallout} from '../../../web/classes-data/views/node-editor.js';

function makeNestedLinkedTree() {
  const assignment1 = {
    id: 'a-1',
    type: 'assignment',
    kind: 'assignment',
    title: 'Assignment 1',
    library_id: 'lib-a1',
    reuse_mode: 'link',
    source: {mode: 'link', library_id: 'lib-a1'},
    source_chain: ['lib-c', 'lib-u1', 'lib-a1'],
    template_slot_id: 'slot-a1',
    publication_state: 'draft',
    starts_at: null,
    ends_at: null,
    grace_days: 2,
    comments: [{id: 'c-1', body: 'Linked assignment instructions'}],
    assessment: {
      type: 'submission',
      response_mode: 'video',
      continuous_recording: false,
      timed_recording: false,
      time_limit_seconds: null,
      max_attempts: null
    },
    expected_response_format: 'choice',
    response_mode_override: 'video',
    definition_revision: 'rev-a1'
  };
  const lesson1 = {
    id: 'l-1',
    type: 'lesson',
    kind: 'lesson',
    title: 'Lesson 1',
    source_chain: ['lib-c', 'lib-u1'],
    template_slot_id: 'slot-l1',
    publication_state: 'draft',
    starts_at: null,
    ends_at: null,
    comments: [{id: 'c-2', body: 'Unit-owned lesson instructions'}]
  };
  const unit1 = {
    id: 'u-1',
    title: 'Unit 1',
    library_id: 'lib-u1',
    reuse_mode: 'link',
    source: {mode: 'link', library_id: 'lib-u1'},
    source_chain: ['lib-c', 'lib-u1'],
    template_slot_id: 'slot-u1',
    publication_state: 'draft',
    starts_at: null,
    ends_at: null,
    items: [assignment1, lesson1],
    content_items: [assignment1, lesson1]
  };
  const assignment2 = {
    id: 'a-2',
    type: 'assignment',
    kind: 'assignment',
    title: 'Assignment 2',
    source_chain: ['lib-c'],
    template_slot_id: 'slot-a2',
    publication_state: 'draft',
    starts_at: null,
    ends_at: null,
    grace_days: 0,
    comments: [{id: 'c-3', body: 'Class-owned assignment instructions'}],
    assessment: {type: 'submission', response_mode: 'choice'},
    definition_revision: 'rev-a2'
  };
  const unit2 = {
    id: 'u-2',
    title: 'Unit 2',
    source_chain: ['lib-c'],
    template_slot_id: 'slot-u2',
    publication_state: 'draft',
    starts_at: null,
    ends_at: null,
    items: [assignment2],
    content_items: [assignment2]
  };
  const classA = {
    id: 'c-a',
    title: 'Class A',
    library_id: 'lib-c',
    reuse_mode: 'link',
    source: {mode: 'link', library_id: 'lib-c'},
    source_chain: ['lib-c'],
    publication_state: 'draft',
    starts_at: null,
    ends_at: null,
    timezone: 'UTC',
    deadline_time: '23:59',
    tags: [],
    favorite: false,
    units: [unit1, unit2]
  };
  return {classA, unit1, unit2, assignment1, lesson1, assignment2};
}

test('isDirectLink distinguishes direct links from copies and inherited source_chain nodes', () => {
  assert.equal(isDirectLink(null), false);
  assert.equal(isDirectLink({id: 'x', title: 'Owned'}), false);
  assert.equal(isDirectLink({id: 'x', source_chain: ['lib-1'], template_slot_id: 'slot-1'}), false);
  assert.equal(isDirectLink({id: 'x', library_id: 'lib-1', reuse_mode: 'copy'}), false);
  assert.equal(isDirectLink({id: 'x', library_id: 'lib-1', source: {mode: 'copy'}}), false);
  assert.equal(isDirectLink({id: 'x', library_id: 'lib-1', reuse_mode: 'link'}), true);
  assert.equal(isDirectLink({id: 'x', source: {mode: 'link', library_id: 'lib-1'}}), true);
  assert.equal(isDirectLink({id: 'x', library_id: 'lib-1'}), true);
});

test('parameterized permission matrix across workspaces, node types, provenance, and read-only precedence', () => {
  const workspaces = ['classes', 'class', 'unit', 'lesson', 'assignment'];
  const kinds = ['class', 'unit', 'lesson', 'assignment'];
  const ownedNode = {id: 'n-1', title: 'Owned', comments: []};
  const linkedNode = {id: 'n-2', title: 'Linked', library_id: 'lib-1', reuse_mode: 'link', comments: []};
  const copyNode = {id: 'n-3', title: 'Copy', library_id: 'lib-1', reuse_mode: 'copy', comments: []};
  const linkedParent = {id: 'p-1', title: 'Parent', library_id: 'lib-p', reuse_mode: 'link'};

  for (const workspace of workspaces) {
    const isClasses = workspace === 'classes';
    for (const kind of kinds) {
      // 1. Owned editable
      const rw = resolveInstructionalPermissions({workspace, kind, node: ownedNode, ancestors: []});
      assert.equal(rw.mode, NODE_MODES.READ_WRITE);
      assert.equal(rw.actions.showDetach, false);
      assert.equal(rw.actions.canDetach, false);
      assert.equal(rw.actions.canEditSchedule, isClasses);
      assert.equal(rw.actions.canEditPublication, isClasses);
      if (kind === 'lesson' || kind === 'assignment') {
        assert.equal(rw.studio.visible, true);
        assert.equal(rw.studio.mode, 'edit');
        assert.equal(rw.studio.label, 'Edit in Studio');
        assert.equal(rw.studio.enabled, true);
      } else {
        assert.equal(rw.studio.visible, false);
      }

      // 2. Copy without linked ancestor is read/write
      const cp = resolveInstructionalPermissions({workspace, kind, node: copyNode, ancestors: []});
      assert.equal(cp.mode, NODE_MODES.READ_WRITE);
      assert.equal(cp.directLink, false);

      // 3. Direct link in editable workspace
      const dl = resolveInstructionalPermissions({
        workspace, kind, node: linkedNode, ancestors: [], isRoot: isClasses ? kind === 'class' : false
      });
      assert.equal(dl.mode, NODE_MODES.LINKED);
      assert.equal(dl.activeLinkBoundary, true);
      assert.equal(dl.inheritedLock, false);
      assert.equal(dl.actions.showDetach, true);
      assert.equal(dl.actions.canDetach, true);
      assert.equal(dl.actions.canEditSchedule, isClasses);
      if (isClasses && (kind === 'lesson' || kind === 'assignment')) {
        assert.equal(dl.studio.visible, true);
        assert.equal(dl.studio.mode, 'view');
        assert.equal(dl.studio.label, 'View in Studio');
        assert.equal(dl.studio.enabled, true);
      }

      // 4. Inherited link under linked ancestor suppresses Detach even if node is directly linked
      const inh = resolveInstructionalPermissions({
        workspace, kind, node: linkedNode, ancestors: [{kind: 'class', node: linkedParent}], isRoot: false
      });
      assert.equal(inh.mode, NODE_MODES.LINKED);
      assert.equal(inh.activeLinkBoundary, false);
      assert.equal(inh.inheritedLock, true);
      assert.equal(inh.controllingAncestor.id, 'p-1');
      assert.equal(inh.actions.showDetach, false);
      assert.equal(inh.actions.canDetach, false);
      assert.equal(inh.actions.canDelete, false);
      assert.equal(inh.indicator.type, 'inherited-lock');

      // 5. Full read-only workspace takes precedence over linked mode
      const ro = resolveInstructionalPermissions({
        workspace, kind, node: linkedNode, ancestors: [], workspaceReadOnly: true, isRoot: false
      });
      assert.equal(ro.mode, NODE_MODES.READ_ONLY);
      assert.equal(ro.actions.canDetach, false);
      assert.equal(ro.actions.canEditSchedule, false);
      assert.equal(ro.actions.canEditPublication, false);
      assert.equal(ro.actions.canRename, false);
      assert.equal(ro.actions.canDelete, false);
      if (isClasses && (kind === 'lesson' || kind === 'assignment')) {
        assert.equal(ro.studio.mode, 'view');
        assert.equal(ro.studio.label, 'View in Studio');
        assert.equal(ro.studio.enabled, true);
      }
    }
  }
});

test('staged parent-first detachment example transitions permissions and preserves independent links and metadata', () => {
  const {classA, unit1, unit2, assignment1} = makeNestedLinkedTree();

  // Stage 0: Class A is the outermost controlling link
  const pClass0 = resolveInstructionalPermissions({workspace: 'classes', kind: 'class', node: classA, ancestors: []});
  const pUnit1_0 = resolveInstructionalPermissions({workspace: 'classes', kind: 'unit', node: unit1, ancestors: [{kind: 'class', node: classA}]});
  const pAssn1_0 = resolveInstructionalPermissions({workspace: 'classes', kind: 'assignment', node: assignment1, ancestors: [{kind: 'class', node: classA}, {kind: 'unit', node: unit1}]});
  const pUnit2_0 = resolveInstructionalPermissions({workspace: 'classes', kind: 'unit', node: unit2, ancestors: [{kind: 'class', node: classA}]});

  assert.equal(pClass0.actions.showDetach, true);
  assert.equal(pClass0.actions.canDetach, true);
  assert.equal(pUnit1_0.actions.showDetach, false);
  assert.equal(pUnit1_0.actions.canDetach, false);
  assert.equal(pUnit1_0.controllingAncestor.kind, 'class');
  assert.equal(pAssn1_0.actions.showDetach, false);
  assert.equal(pAssn1_0.controllingAncestor.kind, 'class');
  assert.equal(pAssn1_0.studio.label, 'View in Studio');
  assert.equal(pAssn1_0.studio.enabled, true);
  assert.equal(pUnit2_0.inheritedLock, true);

  // Detach confirmation counts are exact
  assert.deepEqual(describeDetachTransition(classA), {ownedCount: 2, independentLinkedCount: 1});
  const promptText = formatDetachConfirmation('class', classA, {workspace: 'classes'});
  assert.match(promptText, /Class A/);
  assert.match(promptText, /2 included items will become editable/);
  assert.match(promptText, /1 independently linked child item will remain linked/);

  // Domain guard rejects nested Unit 1 and Assignment 1 detach before Class A detaches
  assert.throws(() => detachLinkInPlace(classA, 'u-1'), err => err.code === 'LINKED_ANCESTOR');
  assert.throws(() => detachLinkInPlace(classA, 'a-1'), err => err.code === 'LINKED_ANCESTOR');

  // Stage 1: Detach Class A
  const afterClassDetach = detachLinkInPlace(classA, 'c-a');
  const u1After = afterClassDetach.units.find(u => u.id === 'u-1');
  const u2After = afterClassDetach.units.find(u => u.id === 'u-2');
  const a1After = u1After.items.find(i => i.id === 'a-1');
  const l1After = u1After.items.find(i => i.id === 'l-1');
  const a2After = u2After.items.find(i => i.id === 'a-2');

  assert.equal(resolveInstructionalPermissions({workspace: 'classes', kind: 'unit', node: u2After, ancestors: [{kind: 'class', node: afterClassDetach}]}).mode, NODE_MODES.READ_WRITE);
  assert.equal(resolveInstructionalPermissions({workspace: 'classes', kind: 'assignment', node: a2After, ancestors: [{kind: 'class', node: afterClassDetach}, {kind: 'unit', node: u2After}]}).studio.label, 'Edit in Studio');

  const pUnit1_1 = resolveInstructionalPermissions({workspace: 'classes', kind: 'unit', node: u1After, ancestors: [{kind: 'class', node: afterClassDetach}]});
  assert.equal(pUnit1_1.activeLinkBoundary, true);
  assert.equal(pUnit1_1.actions.showDetach, true);
  assert.equal(pUnit1_1.actions.canDetach, true);

  const pAssn1_1 = resolveInstructionalPermissions({workspace: 'classes', kind: 'assignment', node: a1After, ancestors: [{kind: 'class', node: afterClassDetach}, {kind: 'unit', node: u1After}]});
  assert.equal(pAssn1_1.inheritedLock, true);
  assert.equal(pAssn1_1.controllingAncestor.kind, 'unit');
  assert.equal(pAssn1_1.actions.showDetach, false);

  const pLesson1_1 = resolveInstructionalPermissions({workspace: 'classes', kind: 'lesson', node: l1After, ancestors: [{kind: 'class', node: afterClassDetach}, {kind: 'unit', node: u1After}]});
  assert.equal(pLesson1_1.inheritedLock, true);
  assert.equal(pLesson1_1.studio.label, 'View in Studio');

  // Stage 2: Detach Unit 1
  const afterUnitDetach = detachLinkInPlace(afterClassDetach, 'u-1');
  const u1Final = afterUnitDetach.units.find(u => u.id === 'u-1');
  const a1Final = u1Final.items.find(i => i.id === 'a-1');
  const l1Final = u1Final.items.find(i => i.id === 'l-1');

  const pLesson1_2 = resolveInstructionalPermissions({workspace: 'classes', kind: 'lesson', node: l1Final, ancestors: [{kind: 'class', node: afterUnitDetach}, {kind: 'unit', node: u1Final}]});
  assert.equal(pLesson1_2.mode, NODE_MODES.READ_WRITE);
  assert.equal(pLesson1_2.studio.label, 'Edit in Studio');

  const pAssn1_2 = resolveInstructionalPermissions({workspace: 'classes', kind: 'assignment', node: a1Final, ancestors: [{kind: 'class', node: afterUnitDetach}, {kind: 'unit', node: u1Final}]});
  assert.equal(pAssn1_2.activeLinkBoundary, true);
  assert.equal(pAssn1_2.actions.showDetach, true);
  assert.equal(pAssn1_2.actions.canDetach, true);
  assert.equal(a1Final.id, assignment1.id);
  assert.equal(a1Final.definition_revision, 'rev-a1');
  assert.equal(a1Final.grace_days, 2);
  assert.equal(a1Final.assessment.response_mode, 'video');
});

test('applyCommand rejects unauthorized linked mutations while allowing class administration', () => {
  const {classA} = makeNestedLinkedTree();
  const ws = {schema_version: 1, teacher_id: 't-1', revision: 1, classes: [classA]};

  // Prohibited structural and instructional commands fail safely without mutating
  assert.throws(() => applyCommand(ws, {type: 'rename', target_id: 'u-1', title: 'Hacked'}), err => err.code === 'LINKED_ANCESTOR');
  assert.throws(() => applyCommand(ws, {type: 'delete', target_id: 'u-1'}), err => err.code === 'LINKED_ANCESTOR');
  assert.throws(() => applyCommand(ws, {type: 'detach', target_id: 'u-1'}), err => err.code === 'LINKED_ANCESTOR');
  assert.throws(() => applyCommand(ws, {type: 'create', kind: 'lesson', target_id: 'u-1', entity: {title: 'New'}}), err => err.code === 'READ_ONLY');
  assert.throws(() => applyCommand(ws, {type: 'reorder', target_id: 'c-a', ids: ['u-2', 'u-1']}), err => err.code === 'READ_ONLY');
  assert.throws(() => applyCommand(ws, {type: 'patch', target_id: 'l-1', fields: {description: {text: 'Edited'}}}), err => err.code === 'READ_ONLY');
  assert.throws(() => applyCommand(ws, {type: 'replace', target_id: 'a-1', fields: {description: {text: 'Split'}}}), err => err.code === 'LINKED_ANCESTOR');

  // Authorized class administration succeeds on linked occurrences
  const published = applyCommand(ws, {type: 'lifecycle', target_id: 'u-1', operation: 'publish'});
  assert.equal(published.workspace.classes[0].units[0].publication_state, 'published');

  const scheduled = applyCommand(published.workspace, {type: 'patch', target_id: 'a-1', fields: {grace_days: 5}});
  assert.equal(scheduled.workspace.classes[0].units[0].items[0].grace_days, 5);

  const renamedClass = applyCommand(scheduled.workspace, {type: 'rename', target_id: 'c-a', title: 'Fall ASL 1'});
  assert.equal(renamedClass.workspace.classes[0].title, 'Fall ASL 1');
});

test('resolveClassesAuthoringSource enables View in Studio for linked leaves in editable Classes and rejects bare links or edit bypass', async () => {
  const {classA} = makeNestedLinkedTree();
  const bareLesson = {id: 'l-bare', type: 'lesson', kind: 'lesson', title: 'Bare', library_id: 'lib-l', reuse_mode: 'link'};
  classA.units[0].content_items.push(bareLesson);

  const current = {
    accountId: 't-1',
    editable: true,
    readOnly: false,
    dashboard: {classes_teaching: [classA]},
    classStates: {'c-a': {revision: 1}}
  };

  // Linked lesson under linked unit/class resolves in readOnly mode for View in Studio
  const resolved = resolveClassesAuthoringSource(current, {
    accountId: 't-1', kind: 'lesson', classId: 'c-a', unitId: 'u-1', itemId: 'l-1'
  });
  assert.equal(resolved.readOnly, true);
  assert.equal(resolved.item.id, 'l-1');
  assert.equal(resolved.permissions.studio.label, 'View in Studio');

  // Edit bypass with requireEdit: true is rejected
  assert.throws(() => resolveClassesAuthoringSource(current, {
    accountId: 't-1', kind: 'lesson', classId: 'c-a', unitId: 'u-1', itemId: 'l-1', requireEdit: true
  }), /no longer available/);

  // Bare link without materialized comments is rejected with a clear error
  assert.throws(() => resolveClassesAuthoringSource(current, {
    accountId: 't-1', kind: 'lesson', classId: 'c-a', unitId: 'u-1', itemId: 'l-bare'
  }), /saved instructions are no longer available/i);

  // launchClassesAuthoringSource mounts read-only viewer and never falls back to edit URL
  let mountedPayload = null;
  await launchClassesAuthoringSource(
    {accountId: 't-1', kind: 'assignment', classId: 'c-a', unitId: 'u-1', itemId: 'a-1'},
    {
      current: () => current,
      online: () => false, // offline viewing of materialized snapshot works!
      save: () => { throw Error('must not save'); },
      launch: () => { throw Error('must not launch edit URL'); },
      mount: res => { mountedPayload = res; return res; },
      shouldMount: () => true
    }
  );
  assert.equal(mountedPayload.readOnly, true);
  assert.equal(mountedPayload.item.id, 'a-1');

  await assert.rejects(() => launchClassesAuthoringSource(
    {accountId: 't-1', kind: 'assignment', classId: 'c-a', unitId: 'u-1', itemId: 'a-1'},
    {
      current: () => current,
      online: () => true,
      save: () => {},
      launch: () => {},
      mount: null
    }
  ), /no longer available/);
});

test('bindStudioAuthoringCallout exposes View in Studio for linked leaves and dispatches handler', () => {
  const paragraph = {textContent: ''};
  const attrs = new Map();
  const btn = {
    textContent: 'Edit in Studio',
    disabled: false,
    title: '',
    onclick: null,
    setAttribute: (k, v) => attrs.set(k, v),
    removeAttribute: k => attrs.delete(k)
  };
  let removed = false;
  let closed = false;
  let opened = 0;
  const callout = {
    querySelector: sel => (sel === 'p' ? paragraph : btn),
    remove: () => { removed = true; }
  };
  const dialog = {close: () => { closed = true; }};
  const linkedUnit = {id: 'u-1', library_id: 'lib-u', reuse_mode: 'link'};
  const lesson = {id: 'l-1', type: 'lesson', title: 'Linked Lesson', comments: []};

  bindStudioAuthoringCallout({
    callout,
    kind: 'lesson',
    item: lesson,
    unit: linkedUnit,
    course: {id: 'c-1'},
    renameOnly: false,
    canEdit: () => true,
    onEditInStudio: () => { opened += 1; },
    editInStudioDisabledReason: () => '',
    studioLabel: 'View in Studio',
    studioReadOnly: true,
    dialog
  });

  assert.equal(removed, false);
  assert.equal(btn.textContent, 'View in Studio');
  assert.equal(btn.disabled, false);
  assert.match(paragraph.textContent, /controlled by the linked Library source/i);
  btn.onclick();
  assert.equal(closed, true);
  assert.equal(opened, 1);
});

test('findControllingLinkedAncestor always selects the outermost linked ancestor', () => {
  const outer = {id: 'c-1', title: 'Outer Class', library_id: 'lib-c', reuse_mode: 'link'};
  const inner = {id: 'u-1', title: 'Inner Unit', library_id: 'lib-u', reuse_mode: 'link'};
  const found = findControllingLinkedAncestor([{kind: 'class', node: outer}, {kind: 'unit', node: inner}]);
  assert.equal(found.id, 'c-1');
  assert.equal(found.kind, 'class');
  assert.equal(found.title, 'Outer Class');
});
