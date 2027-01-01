import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture, assignment, courseFor, saveCourse, submission, decode, now} from './fixture.mjs';
import {planAssignmentSync} from '../../web/classes-data/assignment-splits.js';
import {definitionRevision} from '../../shared/classes-data/model.js';
import {loadParticipation} from '../../cloudflare/assignment-sync.js';

async function expectJson(result, status = 200) {
  const body = await result.json();
  assert.equal(result.status, status, JSON.stringify(body));
  return body;
}

const instructionText = item => item?.comments?.[0]?.content?.richText?.[0]?.children?.[0]?.text;
const submittedText = row => row?.submitted_data?.comments?.at(-1)?.content?.richText?.[0]?.children?.[0]?.text;

test('repeated linked Library refresh after a split updates only the active replacement and leaves prior split copies untouched', async t => {
  const context = fixture(t);
  const {call, users, snapshot, db, env} = context;
  const item = await assignment({library_id: 'library', reuse_mode: 'link'});
  db.exec("INSERT INTO library_blobs(entry_id,owner_id,library_type,revision,data,updated_at) VALUES('library','teacher','assignment',1,x'00',1000)");
  const course = courseFor(item);
  await saveCourse(env, course);
  for (const id of ['alice', 'bob', 'excluded']) context.enroll(id);

  // Alice starts and submits v1; Bob and excluded have not started.
  await expectJson(await call('/student/responses/original', users.alice, {method: 'POST', body: submission(item)}));
  const v1Work = snapshot();

  // First protected Library edit -> splits into independent original (Alice) + linked replacement-v2 (Bob, excluded).
  const v2Course = structuredClone(course);
  v2Course.units[0].items[0].comments[0].content.richText[0].children[0].text = 'Library v2 instructions';
  v2Course.units[0].items[0].definition_revision = await definitionRevision(v2Course.units[0].items[0]);
  const read = (classId, ids) => loadParticipation(env.DB, users.teacher.id, classId, ids);
  const firstOps = await planAssignmentSync(course, v2Course, read, now, () => 'replacement-v2');
  assert.equal(firstOps.length, 1);
  assert.deepEqual(firstOps[0].started, ['alice']);
  assert.deepEqual(firstOps[0].authorized.sort(), ['alice', 'bob', 'excluded']);
  await saveCourse(env, v2Course, {base: 1, saveId: 'split-1', sync_ops: firstOps});

  const afterSplit1 = decode(db.prepare("SELECT teacher_data FROM class_blobs WHERE class_id='course'").get().teacher_data);
  assert.deepEqual(
    afterSplit1.units[0].items.map(i => [i.id, instructionText(i), i.library_id || null, i.reuse_mode || null]),
    [
      ['original', 'Original instructions', null, null],
      ['replacement-v2', 'Library v2 instructions', 'library', 'link']
    ]
  );

  // Bob starts and submits on replacement-v2; excluded still has not started.
  const repV2 = afterSplit1.units[0].items.find(i => i.id === 'replacement-v2');
  await expectJson(await call('/student/responses/replacement-v2', users.bob, {
    method: 'POST',
    body: submission(repV2, 'bob-v2', 0, 'Bob v2 response')
  }));
  const v2Work = snapshot();

  // Second protected Library edit -> must leave Alice's independent 'original' completely untouched,
  // detach 'replacement-v2' for Bob, and create 'replacement-v3' linked for excluded.
  const v3Course = structuredClone(afterSplit1);
  const linkedTarget = v3Course.units[0].items.find(i => i.id === 'replacement-v2');
  linkedTarget.comments[0].content.richText[0].children[0].text = 'Library v3 instructions';
  linkedTarget.definition_revision = await definitionRevision(linkedTarget);
  const secondOps = await planAssignmentSync(afterSplit1, v3Course, read, now, () => 'replacement-v3');
  assert.equal(secondOps.length, 1);
  assert.equal(secondOps[0].id, 'replacement-v2');
  assert.deepEqual(secondOps[0].started, ['bob']);
  assert.deepEqual(secondOps[0].authorized.sort(), ['bob', 'excluded']);
  await saveCourse(env, v3Course, {base: 2, saveId: 'split-2', sync_ops: secondOps});

  const afterSplit2 = decode(db.prepare("SELECT teacher_data FROM class_blobs WHERE class_id='course'").get().teacher_data);
  assert.deepEqual(
    afterSplit2.units[0].items.map(i => [i.id, instructionText(i), i.library_id || null, i.reuse_mode || null]),
    [
      ['original', 'Original instructions', null, null],
      ['replacement-v2', 'Library v2 instructions', null, null],
      ['replacement-v3', 'Library v3 instructions', 'library', 'link']
    ]
  );

  // Verify exact student isolation & preserved work bytes across all three versions.
  const aliceClass = decode(new Uint8Array(await (await call('/student/classes/course', users.alice)).arrayBuffer()));
  const bobClass = decode(new Uint8Array(await (await call('/student/classes/course', users.bob)).arrayBuffer()));
  const excludedClass = decode(new Uint8Array(await (await call('/student/classes/course', users.excluded)).arrayBuffer()));
  assert.deepEqual(aliceClass.units[0].items.map(i => i.id), ['original']);
  assert.deepEqual(bobClass.units[0].items.map(i => i.id), ['replacement-v2']);
  assert.deepEqual(excludedClass.units[0].items.map(i => i.id), ['replacement-v3']);

  assert.equal(submittedText((await expectJson(await call('/student/responses/original', users.alice))).response), 'Accepted original signing response');
  assert.equal(submittedText((await expectJson(await call('/student/responses/replacement-v2', users.bob))).response), 'Bob v2 response');
  assert.equal((await expectJson(await call('/student/responses/replacement-v3', users.alice))).response, null);
  assert.equal((await expectJson(await call('/student/responses/replacement-v3', users.bob))).response, null);

  // Third protected Library edit when Carol has NOT started -> updates replacement-v3 in place without touching original or replacement-v2.
  const v4Course = structuredClone(afterSplit2);
  const v3Linked = v4Course.units[0].items.find(i => i.id === 'replacement-v3');
  v3Linked.comments[0].content.richText[0].children[0].text = 'Library v4 instructions';
  v3Linked.definition_revision = await definitionRevision(v3Linked);
  const thirdOps = await planAssignmentSync(afterSplit2, v4Course, read, now, () => 'should-not-split');
  assert.equal(thirdOps.length, 1);
  assert.equal(thirdOps[0].type, 'in_place_protected');
  assert.equal(thirdOps[0].id, 'replacement-v3');
  await saveCourse(env, v4Course, {base: 3, saveId: 'in-place-3', sync_ops: thirdOps});

  const afterV4 = decode(db.prepare("SELECT teacher_data FROM class_blobs WHERE class_id='course'").get().teacher_data);
  assert.deepEqual(
    afterV4.units[0].items.map(i => [i.id, instructionText(i)]),
    [
      ['original', 'Original instructions'],
      ['replacement-v2', 'Library v2 instructions'],
      ['replacement-v3', 'Library v4 instructions']
    ]
  );

  // Confirm all previously accepted work rows remain intact byte-for-byte.
  const finalSnap = snapshot();
  for (const prev of [v1Work, v2Work]) {
    for (const table of prev) {
      const currentRows = finalSnap.find(x => x.table === table.table).rows;
      for (const row of table.rows) {
        assert.ok(currentRows.some(r => JSON.stringify(r) === JSON.stringify(row)), `Retained row in ${table.table} must remain unchanged`);
      }
    }
  }
});
