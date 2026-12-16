import test from 'node:test';
import assert from 'node:assert/strict';
import {browserFixture} from './fixture.mjs';

function receipt(revision, text) {
  return {
    assignment_id: 'a', class_id: 'c', assignment_version: 'v1', started_at: 100,
    student_revision: revision, submitted_at: 100 + revision, locked: false,
    submitted_data: {written: {text, submitted_at: 100 + revision}}
  };
}

async function openWriting(page) {
  return page.evaluate(async () => {
    const {createStudentResponseStore} = await import('/classes-data/student-response-store.js');
    const {mountWrittenResponse} = await import('/written-response.js');
    const accountId = 'storage-student';
    const store = createStudentResponseStore({accountId, channelFactory: null, transport: {
      readResponse: id => globalThis.readAccepted(id),
      saveResponse: (id, body) => globalThis.submitWriting(id, body)
    }});
    globalThis.responses = store;
    const beforeRefresh = await store.hydrate();
    await mountWrittenResponse(document.querySelector('main'), {
      assignment: {id: 'a', class_id: 'c', class_blobs: true, definition_revision: 'v1'},
      accountId, studentResponseStore: store
    });
    return beforeRefresh;
  });
}

async function interruptReceipt(page, fault) {
  await page.evaluate(fault => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function(value, key) {
      if (this.name !== 'classes' || key !== 'a' || value.server?.student_revision !== 2) {
        return put.call(this, value, key);
      }
      IDBObjectStore.prototype.put = put;
      // Model a full store without exhausting the runner's disk. In the second
      // case interrupt a real successful request before its transaction commits.
      if (fault === 'quota') throw new DOMException('Storage quota exceeded', 'QuotaExceededError');
      const request = put.call(this, value, key);
      request.onsuccess = () => this.transaction.abort();
      return request;
    };
  }, fault);
}

for (const [fault, message] of [['quota', 'Storage quota exceeded'], ['abort', 'Workspace storage aborted.']]) {
  test('student writing survives ' + fault + ' while caching an accepted receipt', {timeout: 90000}, async t => {
    const {page} = await browserFixture(t);
    let accepted = receipt(1, 'First accepted answer');
    const submissions = [];
    await page.exposeFunction('readAccepted', id => id === 'a' ? accepted : null);
    await page.exposeFunction('submitWriting', (id, body) => {
      submissions.push({id, body});
      accepted = receipt(2, body.patch.written.text);
      return accepted;
    });
    assert.deepEqual(await openWriting(page), {});
    const snapshot = () => page.evaluate(() => globalThis.responses.hydrate());
    const original = await snapshot();
    assert.deepEqual(original.a.server, accepted);
    const writing = page.getByRole('textbox', {name: 'Written response'});
    const submitted = page.getByRole('heading', {name: 'Submitted writing'}).locator('..').locator('p');
    const status = page.getByRole('status');
    await writing.fill('Second answer');
    await interruptReceipt(page, fault);
    await page.getByRole('button', {name: 'Submit written response'}).click();
    await status.filter({hasText: message}).waitFor();
    assert.match(await status.innerText(), /Your draft is saved locally/);
    assert.equal(await writing.inputValue(), 'Second answer');
    const draftKey = JSON.stringify(['written-response-blob', 'storage-student', 'a', 'v1']);
    assert.equal(await page.evaluate(key => localStorage.getItem(key), draftKey), 'Second answer');
    assert.equal(await submitted.innerText(), 'First accepted answer');
    assert.deepEqual(await snapshot(), original, 'receipt must roll back atomically');
    assert.deepEqual(accepted, receipt(2, 'Second answer'));
    assert.equal(submissions[0].id, 'a');
    assert.equal(submissions[0].body.expected_student_revision, 1);

    // Distinct text proves that reopening recovers local work independently
    // from the accepted response. Refresh must never submit it automatically.
    await writing.fill('A newer private draft');
    await page.reload();
    assert.deepEqual(await openWriting(page), original, 'check durable state before refreshing from the server');
    assert.equal(await writing.inputValue(), 'A newer private draft');
    assert.match(await status.innerText(), /Local draft saved on this device/);
    assert.equal(await submitted.innerText(), 'Second answer');
    assert.deepEqual((await snapshot()).a.server, accepted);
    await page.reload();
    assert.deepEqual((await openWriting(page)).a.server, receipt(2, 'Second answer'));
    assert.equal(await writing.inputValue(), 'A newer private draft');
    assert.equal(submissions.length, 1);
  });
}
