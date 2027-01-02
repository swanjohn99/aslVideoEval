import test from 'node:test';
import assert from 'node:assert/strict';
import {gzipJson, gunzipJson, runBatch} from '../../cloudflare/gzip-json.js';
import {collectMediaAssetIds} from '../../cloudflare/media-references.js';
import {commentAttachments} from '../../shared/classes-data/comment-rich-text.js';
import {evaluateStudioPolicy} from '../../shared/classes-data/studio-policy.js';
import {validateSync, accessStatements} from '../../cloudflare/assignment-sync.js';
import {
  SharedContentError,
  resolveAuthoredRevisions,
  resolveLibraryEntries,
  resolveAuthoredRevision,
  prepareAuthoredRevision,
  sharedContentRoute
} from '../../cloudflare/shared-content.js';
import {newEntityId, definitionRevision} from '../../shared/classes-data/model.js';
import {projectStudentClass} from '../../shared/classes-data/class-projection.js';

const NOW = Date.UTC(2026, 9, 10, 12, 0, 0);
const START = Date.UTC(2026, 8, 1, 0, 0, 0);
const END = Date.UTC(2026, 11, 1, 23, 59, 0);

function makeInstructionComment(owner, {id = newEntityId(), text = 'Prompt', video = null} = {}) {
  return {
    id,
    owner,
    authorId: 't1',
    authorRole: 'teacher',
    purpose: 'instruction',
    parentId: null,
    videoInstanceId: null,
    timestampMs: null,
    status: 'published',
    content: {
      richText: video ? [] : [{type: 'p', children: [{type: 'text', text}]}],
      videos: video ? [video] : []
    },
    createdAt: 1000,
    updatedAt: 1000
  };
}

function makeTimedAnnotation(owner, videoInstanceId, {id = newEntityId()} = {}) {
  return {
    id,
    owner,
    authorId: 't1',
    authorRole: 'teacher',
    purpose: 'timedInstruction',
    status: 'published',
    videoInstanceId,
    timestampMs: 500,
    content: {richText: [{type: 'p', children: [{type: 'text', text: 'Note'}]}], videos: []},
    createdAt: 1000,
    updatedAt: 1000
  };
}

test('gzip-json.js, media-references.js, comment-rich-text.js, and studio-policy.js remaining gaps', async () => {
  const bytes = await gzipJson({hello: 'world'}, {maxJsonBytes: 1024, maxBlobBytes: 1024, onTooLarge: () => Error('too big')});
  assert.deepEqual(await gunzipJson(bytes, 1024), {hello: 'world'});
  assert.deepEqual(await runBatch({}, []), []);
  assert.deepEqual(await runBatch({batch: async s => s.map(() => 'ok')}, [1]), ['ok']);
  assert.deepEqual(await runBatch({}, [{all: async () => 'one'}]), ['one']);

  assert.deepEqual(collectMediaAssetIds({asset_id: 'a-legacy', assetId: 'a-new'}), ['a-legacy', 'a-new']);
  assert.deepEqual(commentAttachments(null), []);
  assert.deepEqual(commentAttachments([null, {type: 'p'}]), []);

  // studio-policy.js readOnly + hasActivityLock branches
  const videoSel = {purpose: 'instruction'};
  const pRoQuiz = evaluateStudioPolicy({
    role: 'teacher',
    mode: 'authoring',
    itemType: 'assignment',
    isPublished: true,
    readOnly: true,
    isOwnerEditable: true,
    selectedRecord: videoSel,
    selectedVideoInstanceId: 'v1',
    isQuizMode: true
  });
  assert.equal(pRoQuiz.can('quizMode'), false);
  assert.ok(pRoQuiz.reason('quizMode').length > 0);
  const pLockedQuiz = evaluateStudioPolicy({
    role: 'teacher',
    mode: 'authoring',
    itemType: 'assignment',
    isPublished: true,
    readOnly: false,
    isOwnerEditable: true,
    hasActivityLock: true,
    selectedRecord: videoSel,
    selectedVideoInstanceId: 'v1',
    isQuizMode: true
  });
  assert.equal(pLockedQuiz.can('quizMode'), false);
  const pRoLesson = evaluateStudioPolicy({role: 'teacher', itemType: 'lesson', isPublished: true, hasAccess: true, readOnly: true, isOwnerEditable: true});
  assert.equal(pRoLesson.can('addDiscussionComment'), false);
  const pRoStudent = evaluateStudioPolicy({role: 'student', itemType: 'assignment', isPublished: true, hasAccess: true, readOnly: true, isOwnerEditable: false});
  assert.equal(pRoStudent.can('addWrittenSubmission'), false);
  const pLockedStudent = evaluateStudioPolicy({role: 'student', itemType: 'assignment', isPublished: true, hasAccess: true, readOnly: false, assignmentLockedForStudent: true});
  assert.equal(pLockedStudent.actions.addWrittenSubmission.code, 'SUBMISSION_LOCKED');
});

test('cloudflare/assignment-sync.js covers direct_split validation, conflicts, and accessStatements', async () => {
  const classId = newEntityId();
  const unitId = newEntityId();
  const assignId = newEntityId();
  const newAssignId = newEntityId();
  const owner = {scope: 'class', classId, itemId: assignId};
  const newOwner = {scope: 'class', classId, itemId: newAssignId};

  const origAssign = {
    id: assignId,
    type: 'assignment',
    title: 'A1',
    publication_state: 'published',
    starts_at: START,
    ends_at: END,
    group_id: assignId,
    version: 1,
    predecessor_id: null,
    grace_days: 0,
    closes_at: END,
    close_origin: 'manual',
    definition_revision: '',
    comments: [makeInstructionComment(owner, {text: 'Original'})]
  };
  origAssign.definition_revision = await definitionRevision(origAssign);

  const before = {
    id: classId,
    title: 'ASL 101',
    publication_state: 'published',
    starts_at: START,
    ends_at: END,
    revision: 1,
    timezone: 'UTC',
    deadline_time: '23:59',
    tags: [],
    favorite: false,
    units: [{id: unitId, title: 'U1', publication_state: 'published', starts_at: START, ends_at: END, items: [origAssign]}]
  };

  const draftCopy = {
    ...structuredClone(origAssign),
    id: newAssignId,
    publication_state: 'draft',
    version: 2,
    predecessor_id: assignId,
    closes_at: null,
    close_origin: null,
    comments: [makeInstructionComment(newOwner, {text: 'Revised'})]
  };
  draftCopy.definition_revision = await definitionRevision(draftCopy);

  const after = structuredClone(before);
  after.units[0].items.push(draftCopy);
  const student = projectStudentClass(after);

  const grants = await validateSync(before, after, student, [{
    type: 'direct_split',
    id: assignId,
    newId: newAssignId,
    authorized: ['s1', 's2'],
    started: ['s1']
  }], NOW);
  assert.equal(grants.length, 2);

  // Conflict when no unstarted students remain
  await assert.rejects(
    () => validateSync(before, after, student, [{
      type: 'direct_split',
      id: assignId,
      newId: newAssignId,
      authorized: ['s1'],
      started: ['s1']
    }], NOW),
    err => err.code === 'SPLIT_CONFLICT'
  );

  // Unknown op type rejects
  await assert.rejects(
    () => validateSync(before, after, student, [{type: 'unknown_op', id: assignId}], NOW)
  );

  // Invalid direct_split when original is linked or unchanged snapshot
  const badAfter = structuredClone(after);
  badAfter.units[0].items[1].publication_state = 'published';
  await assert.rejects(() => validateSync(before, badAfter, projectStudentClass(badAfter), [{
    type: 'direct_split', id: assignId, newId: newAssignId, authorized: ['s1', 's2'], started: ['s1']
  }], NOW));

  // accessStatements
  assert.deepEqual(accessStatements({prepare: () => ({bind: () => ({})})}, [], classId, 't1', 1, 's1', NOW), []);
  const stmts = accessStatements({prepare: sql => ({bind: (...p) => ({sql, p})})}, grants, classId, 't1', 2, 'save-1', NOW);
  assert.ok(stmts.length > 0);
});

test('cloudflare/shared-content.js covers resolvers, prepareAuthoredRevision, and sharedContentRoute', async () => {
  const err = new SharedContentError('conflict', 409);
  assert.equal(err.code, 'CONTENT_CHANGED');

  const entries = new Map();
  const revisions = new Map();
  const docs = new Map();
  const assets = new Set(['asset-ok']);
  let batchChanges = 1;

  const makeEnv = () => ({
    DB: {
      prepare(sql) {
        return {
          bind(...args) {
            return {
              sql,
              args,
              async first() {
                if (sql.includes('FROM assets')) return assets.has(args[0]) ? {1: 1} : null;
                if (sql.includes('FROM rich_text_documents')) {
                  for (const d of docs.values()) if (d.owner_id === args[0] && d.content_json === args[1]) return d;
                  return null;
                }
                if (sql.includes('FROM teaching_library_entries WHERE id=? AND owner_id=?')) {
                  const e = entries.get(args[0]);
                  return e && e.owner_id === args[1] ? e : null;
                }
                if (sql.includes('FROM teaching_library_entries WHERE id=?')) return entries.get(args[0]) || null;
                if (sql.includes('FROM authored_revisions r JOIN rich_text_documents d')) {
                  const r = revisions.get(args[0]);
                  if (!r) return null;
                  return {...r, content_json: docs.get(r.rich_text_document_id)?.content_json || '[]'};
                }
                return null;
              },
              async all() {
                if (sql.includes('FROM teaching_library_entries WHERE id IN')) {
                  const ids = JSON.parse(args[0]);
                  return {results: ids.map(i => entries.get(i)).filter(Boolean)};
                }
                if (sql.includes('FROM teaching_library_entries WHERE owner_id=?')) {
                  return {results: [...entries.values()].filter(e => e.owner_id === args[0])};
                }
                if (sql.includes('FROM authored_revisions r JOIN rich_text_documents d')) {
                  const ids = JSON.parse(args[0]);
                  return {
                    results: ids.map(i => {
                      const r = revisions.get(i);
                      return r ? {...r, content_json: docs.get(r.rich_text_document_id)?.content_json || '[]'} : null;
                    }).filter(Boolean)
                  };
                }
                return {results: []};
              }
            };
          }
        };
      },
      async batch(stmts) {
        const res = [];
        for (const s of stmts) {
          if (s.sql.startsWith('INSERT INTO rich_text_documents')) {
            docs.set(s.args[0], {id: s.args[0], owner_id: s.args[1], content_json: s.args[2]});
            res.push({meta: {changes: 1}});
          } else if (s.sql.startsWith('INSERT INTO authored_revisions')) {
            revisions.set(s.args[0], {
              id: s.args[0], owner_id: s.args[1], title: s.args[2],
              rich_text_document_id: s.args[3], video_asset_id: s.args[4],
              assignment_settings_json: s.args[5], quiz_set_id: s.args[6], created_at: s.args[7]
            });
            res.push({meta: {changes: 1}});
          } else if (s.sql.startsWith('INSERT INTO teaching_library_entries')) {
            entries.set(s.args[0], {
              id: s.args[0], owner_id: s.args[1], library_type: s.args[2],
              current_revision_id: s.args[3], tags_json: s.args[4], favorite: s.args[5]
            });
            res.push({meta: {changes: 1}});
          } else if (s.sql.startsWith('UPDATE teaching_library_entries SET tags_json')) {
            const e = entries.get(s.args[3]);
            if (e) {
              if (s.args[0] !== null) e.tags_json = s.args[0];
              if (s.args[1] !== null) e.favorite = s.args[1];
            }
            res.push({meta: {changes: batchChanges}});
          } else if (s.sql.startsWith('UPDATE teaching_library_entries SET current_revision_id')) {
            const e = entries.get(s.args[5]);
            if (e && batchChanges) e.current_revision_id = s.args[0];
            res.push({meta: {changes: batchChanges}});
          } else if (s.sql.startsWith('DELETE FROM teaching_library_entries')) {
            if (batchChanges) entries.delete(s.args[0]);
            res.push({meta: {changes: batchChanges}});
          } else {
            res.push({meta: {changes: 1}});
          }
        }
        return res;
      }
    }
  });

  const env = makeEnv();
  const user = {id: 'u1'};
  const libOwner = {scope: 'library', libraryType: 'assignment', entryId: newEntityId()};
  const vidId = newEntityId();
  const cm = makeInstructionComment(libOwner, {video: {instanceId: vidId, assetId: 'asset-ok'}});
  const ann = makeTimedAnnotation(libOwner, vidId);

  // Unmatched path returns null
  assert.equal(await sharedContentRoute(new Request('http://x/api/other'), env, user, '/api/other'), null);
  assert.deepEqual(await resolveAuthoredRevisions(env, []), []);

  // POST create assignment entry
  const createRes = await sharedContentRoute(new Request('http://x/api/teaching-library', {
    method: 'POST',
    body: JSON.stringify({
      id: 'entry-1',
      library_type: 'assignment',
      tags: ['Core'],
      favorite: true,
      content: {
        title: 'Assign Template',
        description: [{type: 'p', children: [{type: 'text', text: 'Desc'}]}],
        asset_id: 'asset-ok',
        comments: [cm],
        annotations: [ann]
      }
    })
  }), env, user, '/api/teaching-library');
  assert.equal(createRes.status, 201);
  const created = await createRes.json();
  assert.equal(created.id, 'entry-1');

  // Re-posting same ID returns reused: true
  const reuseRes = await sharedContentRoute(new Request('http://x/api/teaching-library', {
    method: 'POST',
    body: JSON.stringify({id: 'entry-1', library_type: 'assignment', content: {title: 'Dup'}})
  }), env, user, '/api/teaching-library');
  assert.equal((await reuseRes.json()).reused, true);

  // GET list, GET single, GET impact, GET edit-impact
  assert.equal((await (await sharedContentRoute(new Request('http://x/api/teaching-library'), env, user, '/api/teaching-library')).json()).entries.length, 1);
  assert.equal((await (await sharedContentRoute(new Request('http://x/api/teaching-library/entry-1'), env, user, '/api/teaching-library/entry-1')).json()).id, 'entry-1');
  assert.equal((await (await sharedContentRoute(new Request('http://x/api/teaching-library/entry-1/impact'), env, user, '/api/teaching-library/entry-1/impact')).json()).pinned_assignments, 0);
  assert.ok((await (await sharedContentRoute(new Request('http://x/api/teaching-library/entry-1/edit-impact'), env, user, '/api/teaching-library/entry-1/edit-impact')).json()).token);

  // resolveAuthoredRevision for student & resolveLibraryEntries
  const studentRev = await resolveAuthoredRevision(env, {library_id: 'entry-1'}, 'assignment', true);
  assert.equal(studentRev.reuse_mode, 'link');
  assert.equal((await resolveLibraryEntries(env, [entries.get('entry-1')])).length, 1);

  // PATCH tags/favorite only
  const tagRes = await sharedContentRoute(new Request('http://x/api/teaching-library/entry-1', {
    method: 'PATCH',
    body: JSON.stringify({tags: ['ASL 1'], favorite: false})
  }), env, user, '/api/teaching-library/entry-1');
  assert.equal((await tagRes.json()).ok, true);

  // PATCH authored content
  const rev1 = entries.get('entry-1').current_revision_id;
  const editRes = await sharedContentRoute(new Request('http://x/api/teaching-library/entry-1', {
    method: 'PATCH',
    body: JSON.stringify({
      content_revision_id: rev1,
      content: {title: 'Assign Template v2', description: [{type: 'p', children: [{type: 'text', text: 'Desc'}]}]}
    })
  }), env, user, '/api/teaching-library/entry-1');
  assert.equal(editRes.status, 200);

  // Validation error branches
  await assert.rejects(() => sharedContentRoute(new Request('http://x/api/teaching-library/missing'), env, user, '/api/teaching-library/missing'), e => e.status === 404);
  await assert.rejects(() => sharedContentRoute(new Request('http://x/api/teaching-library/entry-1', {method: 'PUT'}), env, user, '/api/teaching-library/entry-1'), e => e.status === 405);
  await assert.rejects(() => sharedContentRoute(new Request('http://x/api/teaching-library/entry-1', {method: 'PATCH', body: JSON.stringify({tags: [], content: {title: 'X'}})}), env, user, '/api/teaching-library/entry-1'));
  await assert.rejects(() => sharedContentRoute(new Request('http://x/api/teaching-library/entry-1', {method: 'PATCH', body: JSON.stringify({badKey: 1})}), env, user, '/api/teaching-library/entry-1'));
  await assert.rejects(() => sharedContentRoute(new Request('http://x/api/teaching-library/entry-1', {method: 'PATCH', body: JSON.stringify({favorite: 'yes'})}), env, user, '/api/teaching-library/entry-1'));
  await assert.rejects(() => sharedContentRoute(new Request('http://x/api/teaching-library/entry-1', {method: 'PATCH', body: JSON.stringify({content_revision_id: 'stale', content: {title: 'X'}})}), env, user, '/api/teaching-library/entry-1'), e => e.status === 409);
  await assert.rejects(() => sharedContentRoute(new Request('http://x/api/teaching-library', {method: 'POST', body: JSON.stringify({id: 'e2', library_type: 'bogus', content: {title: 'X'}})}), env, user, '/api/teaching-library'));
  await assert.rejects(() => prepareAuthoredRevision(env, user, null, 'lesson'));
  await assert.rejects(() => prepareAuthoredRevision(env, user, {title: 'T', asset_id: 'missing-asset'}, 'lesson'), e => e.status === 403);
  await assert.rejects(() => prepareAuthoredRevision(env, user, {title: 'T', comments: 'bad'}, 'lesson'));
  await assert.rejects(() => prepareAuthoredRevision(env, user, {title: 'T', comments: [cm, cm]}, 'lesson'));
  await assert.rejects(() => prepareAuthoredRevision(env, user, {title: 'T', comments: [cm], annotations: [ann, ann]}, 'lesson'));
  await assert.rejects(() => prepareAuthoredRevision(env, user, {title: 'T', assessment: {type: 'bad'}}, 'assignment'));
  await assert.rejects(() => resolveAuthoredRevision(env, {}, 'lesson'), e => e.status === 409);
  await assert.rejects(() => resolveAuthoredRevision(env, {content_revision_id: 'missing-rev'}, 'lesson'), e => e.status === 409);

  // DELETE conflict then success
  batchChanges = 0;
  await assert.rejects(() => sharedContentRoute(new Request('http://x/api/teaching-library/entry-1', {method: 'DELETE'}), env, user, '/api/teaching-library/entry-1'), e => e.status === 409);
  batchChanges = 1;
  const delRes = await sharedContentRoute(new Request('http://x/api/teaching-library/entry-1', {method: 'DELETE'}), env, user, '/api/teaching-library/entry-1');
  assert.equal((await delRes.json()).ok, true);
});
