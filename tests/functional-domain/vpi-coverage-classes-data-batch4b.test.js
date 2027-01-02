import test from 'node:test';
import assert from 'node:assert/strict';
import {applyCommand} from '../../web/classes-data/render-model.js';
import {newEntityId} from '../../shared/classes-data/model.js';

const NOW = Date.UTC(2026, 9, 10, 12, 0, 0);
const START = Date.UTC(2026, 8, 1, 0, 0, 0);
const END = Date.UTC(2026, 11, 1, 23, 59, 0);

function makeWorkspace() {
  const c1 = newEntityId();
  const u1 = newEntityId();
  const u2 = newEntityId();
  const l1 = newEntityId();
  const a1 = newEntityId();
  const a2 = newEntityId();
  return {
    ids: {c1, u1, u2, l1, a1, a2},
    workspace: {
      schema_version: 1,
      teacher_id: newEntityId(),
      revision: 1,
      classes: [{
        id: c1,
        title: 'ASL 101',
        publication_state: 'published',
        starts_at: START,
        ends_at: END,
        revision: 1,
        timezone: 'America/New_York',
        deadline_time: '23:59',
        tags: [],
        favorite: false,
        units: [
          {
            id: u1,
            title: 'Unit 1',
            publication_state: 'published',
            starts_at: START,
            ends_at: END,
            items: [
              {id: l1, type: 'lesson', title: 'Lesson 1', publication_state: 'published', starts_at: START, ends_at: END, comments: []},
              {id: a1, type: 'assignment', title: 'Assign 1', publication_state: 'published', starts_at: START, ends_at: END, group_id: a1, version: 1, predecessor_id: null, grace_days: 0, closes_at: END, close_origin: 'scheduled', definition_revision: 'a'.repeat(64), comments: []}
            ]
          },
          {
            id: u2,
            title: 'Unit 2',
            publication_state: 'draft',
            starts_at: null,
            ends_at: null,
            items: [
              {id: a2, type: 'assignment', title: 'Assign 2', publication_state: 'draft', starts_at: null, ends_at: null, group_id: a2, version: 1, predecessor_id: null, grace_days: 0, closes_at: null, close_origin: null, definition_revision: 'b'.repeat(64), comments: []}
            ]
          }
        ]
      }]
    }
  };
}

test('web/classes-data/render-model.js applyCommand covers lifecycle, delete locks, reorder, copy, library inserts, detach, and guards', () => {
  const {ids, workspace: ws0} = makeWorkspace();
  const opts = {now: () => NOW, allocate: newEntityId};

  // rename, favorite, tags, patch (with timezone rebase and closes_at)
  let ws = applyCommand(ws0, {type: 'rename', target_id: ids.c1, title: 'ASL 101 Renamed'}, opts).workspace;
  ws = applyCommand(ws, {type: 'favorite', target_id: ids.c1, favorite: true}, opts).workspace;
  ws = applyCommand(ws, {type: 'tags', target_id: ids.c1, tags: ['Core']}, opts).workspace;
  ws = applyCommand(ws, {type: 'patch', target_id: ids.c1, fields: {timezone: 'America/Los_Angeles'}}, opts).workspace;
  ws = applyCommand(ws, {type: 'patch', target_id: ids.a1, fields: {closes_at: END - 1000}}, opts).workspace;

  // lifecycle: close -> reopen, draft, publish, publish_all
  ws = applyCommand(ws, {type: 'lifecycle', target_id: ids.a1, operation: 'close'}, opts).workspace;
  ws = applyCommand(ws, {type: 'lifecycle', target_id: ids.a1, operation: 'reopen'}, opts).workspace;
  ws = applyCommand(ws, {type: 'lifecycle', target_id: ids.u2, operation: 'publish_all'}, opts).workspace;
  ws = applyCommand(ws, {type: 'lifecycle', target_id: ids.u2, operation: 'draft'}, opts).workspace;
  ws = applyCommand(ws, {type: 'lifecycle', target_id: ids.u2, operation: 'publish'}, opts).workspace;
  assert.throws(() => applyCommand(ws, {type: 'lifecycle', target_id: ids.u2, operation: 'bogus'}, opts));
  assert.throws(() => applyCommand(ws, {type: 'lifecycle', target_id: ids.l1, operation: 'reopen'}, opts));

  // reorder units and items + invalid reorder
  ws = applyCommand(ws, {type: 'reorder', target_id: ids.c1, ids: [ids.u2, ids.u1]}, opts).workspace;
  ws = applyCommand(ws, {type: 'reorder', target_id: ids.u1, ids: [ids.a1, ids.l1]}, opts).workspace;
  assert.throws(() => applyCommand(ws, {type: 'reorder', target_id: ids.c1, ids: [ids.u1]}, opts));

  // create class, unit, lesson, assignment
  ws = applyCommand(ws, {type: 'create', kind: 'class', entity: {title: 'New Class'}}, opts).workspace;
  const newClassId = ws.classes[1].id;
  ws = applyCommand(ws, {type: 'create', target_id: newClassId, kind: 'unit', entity: {title: 'New Unit'}}, opts).workspace;
  const newUnitId = ws.classes[1].units[0].id;
  ws = applyCommand(ws, {type: 'create', target_id: newUnitId, kind: 'lesson', entity: {title: 'New Lesson'}}, opts).workspace;
  ws = applyCommand(ws, {type: 'create', target_id: newUnitId, kind: 'assignment', entity: {title: 'New Assign'}}, opts).workspace;

  // insert_from_library + create_from_library
  const libUnit = {id: newEntityId(), title: 'Lib Unit', publication_state: 'draft', starts_at: null, ends_at: null, items: []};
  ws = applyCommand(ws, {type: 'insert_from_library', target_id: newClassId, entity: libUnit}, opts).workspace;
  const libLesson = {id: newEntityId(), type: 'lesson', title: 'Lib Lesson', publication_state: 'draft', starts_at: null, ends_at: null, comments: []};
  ws = applyCommand(ws, {type: 'insert_from_library', target_id: newUnitId, entity: libLesson}, opts).workspace;
  const libClass = {id: newEntityId(), title: 'Lib Class', publication_state: 'draft', starts_at: null, ends_at: null, revision: 0, timezone: 'UTC', deadline_time: '23:59', tags: [], favorite: false, units: []};
  ws = applyCommand(ws, {type: 'create_from_library', entity: libClass}, opts).workspace;

  // copy active class + copy inactive class (and verify read-only guard on inactive class)
  const inactiveClass = {
    id: newEntityId(), title: 'Past Class', publication_state: 'published',
    starts_at: START - 86_400_000 * 60, ends_at: START - 86_400_000 * 10,
    revision: 1, timezone: 'UTC', deadline_time: '23:59', tags: [], favorite: false, units: []
  };
  ws = applyCommand(ws, {type: 'copy', target_id: ids.c1, title: 'Copied Active'}, opts).workspace;
  ws = applyCommand(ws, {type: 'copy', target_id: inactiveClass.id, title: 'Copied Inactive'}, {...opts, inactiveClasses: [inactiveClass]}).workspace;
  assert.throws(() => applyCommand(ws, {type: 'rename', target_id: inactiveClass.id, title: 'Nope'}, {...opts, inactiveClasses: [inactiveClass]}));

  // delete with locked assignment, locked unit, locked class, and unlocked delete
  const lockOpts = {...opts, lockedIds: new Set([ids.a1])};
  assert.throws(() => applyCommand(ws, {type: 'delete', target_id: ids.a1}, lockOpts), e => e.code === 'ASSIGNMENT_LOCKED');
  const delLockedUnit = applyCommand(ws, {type: 'delete', target_id: ids.u1}, lockOpts).workspace;
  assert.equal(delLockedUnit.classes[0].units.find(u => u.id === ids.u1).items.length, 1);
  const delLockedClass = applyCommand(ws, {type: 'delete', target_id: ids.c1}, lockOpts).workspace;
  assert.equal(delLockedClass.classes[0].units.length, 1);
  ws = applyCommand(ws, {type: 'delete', target_id: newClassId}, opts).workspace;

  // detach linked class + linked-ancestor guards
  const linkedWs = structuredClone(ws0);
  linkedWs.classes[0].library_id = newEntityId();
  linkedWs.classes[0].reuse_mode = 'link';
  assert.throws(() => applyCommand(linkedWs, {type: 'rename', target_id: ids.u1, title: 'No'}, opts), e => e.code === 'LINKED_ANCESTOR');
  assert.throws(() => applyCommand(linkedWs, {type: 'create', target_id: ids.c1, kind: 'unit', entity: {title: 'No'}}, opts), e => e.code === 'READ_ONLY');
  const detached = applyCommand(linkedWs, {type: 'detach', target_id: ids.c1}, opts).workspace;
  assert.equal(detached.classes[0].library_id, undefined);

  // unsupported command + missing target
  assert.throws(() => applyCommand(ws0, {type: 'bogus_cmd', target_id: ids.c1}, opts));
  assert.throws(() => applyCommand(ws0, {type: 'rename', target_id: 'missing', title: 'X'}, opts));
});
