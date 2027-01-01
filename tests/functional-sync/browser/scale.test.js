import test from 'node:test';
import assert from 'node:assert/strict';
import AxeBuilder from '@axe-core/playwright';
import {assignment, courseFor} from '../../functional-authorization/fixture.mjs';
import {browserFixture} from './fixture.mjs';

async function largeClass() {
  const course = courseFor(await assignment());
  const [unit] = course.units;
  course.units = await Promise.all(Array.from({length: 10}, async (_, index) => ({
    ...unit, id: 'unit-' + index, title: 'Unit ' + index,
    items: await Promise.all(Array.from({length: 30}, (_, number) => {
      const id = 'task-' + index + '-' + number;
      return assignment({id, group_id: id, title: 'Practice ' + id});
    }))
  })));
  return course;
}

async function openLastAssignment(page, course, accountId) {
  return page.evaluate(async ({course, accountId}) => {
    const {encodeClass, decodeStudentClass} = await import('/classes-data/workspace-compression-worker.js');
    const {createStudentResponseStore} = await import('/classes-data/student-response-store.js');
    const {mountWrittenResponse} = await import('/written-response.js');
    const start = performance.now();
    const {student_bytes} = await encodeClass(course);
    const projected = await decodeStudentClass(student_bytes);
    const ids = projected.units.flatMap(unit => unit.items.map(item => item.id));
    const elapsed = performance.now() - start;
    const item = projected.units.at(-1).items.at(-1);
    const store = createStudentResponseStore({accountId, channelFactory: null, transport: {
      readResponse: () => globalThis.readAccepted(),
      saveResponse: (id, body) => globalThis.submitWriting(id, body)
    }});
    const cached = (await store.hydrate())[item.id]?.server;
    await mountWrittenResponse(document.querySelector('main'), {
      assignment: {...item, class_id: projected.id, class_blobs: true}, accountId, studentResponseStore: store
    });
    return {ids, cached, bytes: student_bytes.byteLength, ms: +elapsed.toFixed(2)};
  }, {course, accountId});
}

async function tabTo(page, target) {
  await page.keyboard.press('Tab');
  assert.ok(await target.evaluate(node => node === document.activeElement), 'Tab must reach ' + target);
}

test('chromium recovers writing by keyboard at the end of a large class', {timeout: 150000}, async t => {
  const {page, context} = await browserFixture(t);
  const course = await largeClass();
  const ids = course.units.flatMap(unit => unit.items.map(item => item.id));
  const last = course.units.at(-1).items.at(-1);
  const capabilities = await page.evaluate(() => ({
    indexedDB: !!globalThis.indexedDB, compression: !!globalThis.CompressionStream,
    decompression: !!globalThis.DecompressionStream, locks: !!navigator.locks
  }));
  console.log('Recovery engine', 'chromium', context.browser().version(), JSON.stringify(capabilities));
  let accepted;
  const attempts = [];
  const commentRecord = (authorId, text, createdAt, updatedAt = createdAt) => ({
    id: 'written-orig',
    owner: {scope: 'class', classId: course.id, itemId: last.id},
    authorId,
    authorRole: 'student',
    purpose: 'writtenSubmission',
    content: {richText: [{type: 'p', children: [{type: 'text', text}]}], videos: []},
    status: 'published',
    parentId: null,
    videoInstanceId: null,
    timestampMs: null,
    createdAt,
    updatedAt
  });
  await page.exposeFunction('readAccepted', () => accepted);
  await page.exposeFunction('submitWriting', (id, body) => {
    attempts.push({id, body});
    if (attempts.length === 1) throw Error('Connection interrupted');
    const nextText = body.patch.updateComment?.content?.richText?.[0]?.children?.[0]?.text
      || body.patch.appendComment?.content?.richText?.[0]?.children?.[0]?.text
      || '';
    accepted = {...accepted, student_revision: 2, submitted_at: 102,
      last_student_request_id: body.client_request_id,
      submitted_data: {comments: [commentRecord(accepted.submitted_data.comments[0].authorId, nextText, 101, 102)]}};
    return accepted;
  });
  const input = page.getByRole('textbox', {name: 'Written response'});
  const button = page.getByRole('button', {name: 'Submit written response'});
  const status = page.getByRole('status');
  const submitted = page.getByRole('heading', {name: 'Submitted writing'}).locator('..').locator('p');
  for (let sample = 1; sample <= 3; sample++) {
    const account = 'student-' + sample;
    accepted = {assignment_id: last.id, class_id: course.id, assignment_version: last.definition_revision,
      started_at: 100, student_revision: 1, submitted_at: 101, locked: false,
      submitted_data: {comments: [commentRecord(account, 'Original', 101)]}};
    attempts.length = 0;
    await page.reload();
    const result = await openLastAssignment(page, course, account);
    assert.deepEqual(result.ids, ids);
    assert.equal(result.cached, undefined);
    console.log('Class projection', JSON.stringify({engine: 'chromium', sample, units: course.units.length,
      assignments: ids.length, compressedBytes: result.bytes, ms: result.ms}));
    const answer = 'Original plus new writing ' + sample;
    await tabTo(page, input);
    await page.keyboard.press('End');
    await page.keyboard.type(' plus new writing ' + sample);
    assert.equal(await input.inputValue(), answer);
    await tabTo(page, button);
    await page.keyboard.press('Enter');
    await status.filter({hasText: /Saved on this device|Connection interrupted/}).waitFor();
    assert.match(await status.innerText(), /Saved on this device|draft is saved locally/);
    assert.equal(await submitted.innerText(), 'Original');

    await page.reload();
    const reopened = await openLastAssignment(page, course, account);
    assert.deepEqual(reopened.ids, ids);
    assert.deepEqual(reopened.cached, accepted);
    assert.equal(await input.inputValue(), answer);
    assert.equal(attempts.length, 1);
    await tabTo(page, input);
    await tabTo(page, button);
    await page.keyboard.press('Space');
    await status.filter({hasText: 'Written response submitted.'}).waitFor();
    assert.ok(attempts.length >= 2);
    for (const {id, body} of attempts) {
      assert.equal(id, last.id);
      assert.equal(body.class_id, course.id);
      assert.equal(body.assignment_version, last.definition_revision);
      assert.ok(body.expected_student_revision === 1 || body.expected_student_revision === 2);
      const sentText = body.patch.updateComment?.content?.richText?.[0]?.children?.[0]?.text
        || body.patch.appendComment?.content?.richText?.[0]?.children?.[0]?.text;
      assert.equal(sentText, answer);
    }
    assert.equal(await submitted.innerText(), answer);
    if (sample === 1) {
      const names = await new AxeBuilder({page}).withRules(['button-name', 'link-name']).analyze();
      assert.deepEqual(names.violations, []);
    }
    await page.reload();
    assert.deepEqual((await openLastAssignment(page, course, account)).cached, accepted);
    assert.equal(await submitted.innerText(), answer);
    assert.ok(attempts.length >= 2);
  }
});
