import test from 'node:test';
import assert from 'node:assert/strict';
import {classroomBrowser} from '../../helpers/classroom-browser.mjs';
import {syntheticVideo} from '../../classroom-functional/support.mjs';

async function createDraftLesson(page) {
  await page.goto('/classes');
  await page.getByRole('button', {name: 'Create class', exact: true}).click();
  await page.getByRole('dialog').locator('[data-name]').fill('ASL Authoring Class');
  await page.getByRole('dialog').getByRole('button', {name: 'Create class', exact: true}).click();
  await page.getByRole('button', {name: 'Expand to show units for ASL Authoring Class'}).click();
  await page.getByText('+Unit ⌄', {exact: true}).click();
  await page.getByRole('button', {name: 'Create new unit', exact: true}).click();
  await page.getByRole('dialog').locator('[data-name]').fill('Unit One');
  await page.getByRole('dialog').getByRole('button', {name: 'Create unit', exact: true}).click();
  await page.getByRole('button', {name: 'Expand to show lessons and assignments for Unit One'}).click();
  await page.getByText('+Lesson ⌄', {exact: true}).click();
  await page.getByRole('button', {name: 'Create new lesson', exact: true}).click();
  await page.getByRole('dialog').locator('[data-name]').fill('Greeting signs');
  await page.getByRole('dialog').getByRole('button', {name: 'Create lesson', exact: true}).click();
  await page.getByRole('dialog').waitFor({state: 'detached'});
  await page.getByText('All changes saved', {exact: true}).waitFor();
}

test('Classes embedded Authoring supports rich-text CRUD, player selection, controlled recording, denied permission, upload cancellation, Back guards, and zero Evaluation requests', {timeout: 180000}, async t => {
  const {session} = await classroomBrowser(t);
  const teacher = await session('teacher');
  const {page} = teacher;

  // Instrument getUserMedia with a controllable fake stream / denial toggle.
  await page.addInitScript(() => {
    window.__mediaRequests = 0;
    window.__denyCamera = false;
    window.__stoppedTracks = 0;
    const ensureDevices = () => {
      if (!navigator.mediaDevices) Object.defineProperty(navigator, 'mediaDevices', {value: {}, configurable: true});
    };
    ensureDevices();
    navigator.mediaDevices.getUserMedia = async () => {
      window.__mediaRequests++;
      if (window.__denyCamera) {
        const err = new DOMException('Permission denied', 'NotAllowedError');
        throw err;
      }
      const canvas = document.createElement('canvas');
      canvas.width = 160;
      canvas.height = 120;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#0369a1';
      ctx.fillRect(0, 0, 160, 120);
      const stream = canvas.captureStream(10);
      for (const track of stream.getTracks()) {
        const origStop = track.stop.bind(track);
        track.stop = () => { window.__stoppedTracks++; return origStop(); };
      }
      return stream;
    };
  });

  await createDraftLesson(page);

  // Track any forbidden Evaluation or submission requests.
  const forbiddenRequests = [];
  page.on('request', req => {
    const url = req.url();
    if (/\/api\/student\/|\/teacher-comments|\/student-comments|\/evaluations|\/responses|\/attempts/.test(url)) {
      forbiddenRequests.push(url);
    }
  });

  // 1. Default /classes (without ?authoring=embedded) activates embedded Authoring for lessons.
  const editLessonBtn = page.getByRole('button', {name: 'Edit Greeting signs in Studio', exact: true});
  await editLessonBtn.click();
  const root = page.locator('[data-authoring]');
  const backBtn = root.getByRole('button', {name: '← Back to Classes'});
  await backBtn.waitFor();
  assert.equal(await page.evaluate(() => window.__mediaRequests), 0, 'Camera/mic must not be requested on mount');

  // 2. Keyboard entry, rich-text add, dirty Back guard (both Back button and browser Back), and Save.
  await root.getByRole('button', {name: '+ Add instruction'}).click();
  const editorInput = root.locator('[data-authoring-editor] [contenteditable="true"]');
  await editorInput.waitFor();
  await page.keyboard.type('Sign hello with a clear palm orientation.');

  // Back button and browser Back are both blocked while dirty.
  await backBtn.click();
  await root.locator('[data-authoring-status]').filter({hasText: /Save or discard your draft/}).waitFor();
  await page.goBack();
  await root.locator('[data-authoring-status]').filter({hasText: /Save or discard your draft/}).waitFor();
  assert.equal(await root.evaluate(el => el.hidden), false);

  await root.locator('[data-authoring-editor] [data-submit]').click();
  const cards = root.locator('[data-comments] .unit-comment');
  await cards.filter({hasText: 'Sign hello with a clear palm orientation.'}).first().waitFor({state: 'visible'});
  assert.equal(await cards.count(), 1);

  // 3. Edit + Cancel preserves original text; Edit + Save updates text cleanly.
  await cards.first().getByRole('button', {name: 'Edit comment text', exact: true}).click();
  const inlineEditor = root.locator('[data-focused-text-body] [contenteditable="true"]');
  await inlineEditor.waitFor();
  await inlineEditor.fill('Unsaved edit to cancel');
  await root.locator('[data-focused-text-body]').getByRole('button', {name: 'Cancel', exact: true}).click();
  await cards.filter({hasText: 'Sign hello with a clear palm orientation.'}).first().waitFor({state: 'visible'});

  await cards.first().getByRole('button', {name: 'Edit comment text', exact: true}).click();
  await inlineEditor.waitFor();
  await inlineEditor.fill('Updated greeting guidance.');
  await root.locator('[data-focused-text-body]').getByRole('button', {name: 'Save changes', exact: true}).click();
  await cards.filter({hasText: 'Updated greeting guidance.'}).first().waitFor({state: 'visible'});

  // 4. Denied camera permission shows error and releases recording state cleanly.
  await root.getByRole('button', {name: '+ Add instruction'}).click();
  await page.evaluate(() => { window.__denyCamera = true; });
  await root.locator('[data-authoring-record]').click();
  const recordDialog = page.locator('dialog.unified-record-dialog');
  await recordDialog.waitFor();
  assert.equal(await page.evaluate(() => window.__mediaRequests), 1);
  await recordDialog.getByText(/Camera unavailable/).waitFor();
  await recordDialog.getByRole('button', {name: 'Close'}).click();
  await recordDialog.waitFor({state: 'detached'});

  // 5. Controlled camera device recording blocks Back while active and stops tracks on Close.
  await page.evaluate(() => { window.__denyCamera = false; });
  await root.locator('[data-authoring-record]').click();
  await recordDialog.waitFor();
  await recordDialog.getByText(/Position yourself/).waitFor();
  const blockedDuringRecording = await page.evaluate(() => {
    const btn = document.querySelector('[data-authoring-back]');
    btn.click();
    return document.querySelector('[data-authoring-status]')?.textContent || '';
  });
  assert.match(blockedDuringRecording, /Finish or cancel the recording/);
  await recordDialog.getByRole('button', {name: 'Close'}).click();
  await recordDialog.waitFor({state: 'detached'});
  assert.ok(await page.evaluate(() => window.__stoppedTracks >= 1), 'Closing recorder must release camera tracks');

  // 6. Upload preview and cancellation does not enqueue or add a row.
  const clip = await syntheticVideo(page);
  await root.locator('[data-authoring-file]').setInputFiles(clip);
  const previewDialog = page.locator('dialog.student-record-dialog');
  await previewDialog.waitFor();
  await previewDialog.getByRole('button', {name: 'Cancel', exact: true}).click();
  await previewDialog.waitFor({state: 'detached'});
  assert.equal(await cards.count(), 1);

  // 7. Upload video instruction, verify player selection, and switch back to text clearing player.
  await root.locator('[data-authoring-file]').setInputFiles(clip);
  await previewDialog.waitFor();
  await previewDialog.getByRole('button', {name: 'Use video', exact: true}).click();
  await previewDialog.waitFor({state: 'detached'});
  await cards.filter({hasText: /Replace video/}).first().waitFor({timeout: 60000});
  assert.equal(await cards.count(), 2);
  await cards.filter({hasText: /Replace video/}).first().click();
  assert.equal(await root.locator('[data-authoring-player]').isVisible(), true);

  // Switch to the text instruction and verify player is hidden and cleared.
  await cards.filter({hasText: 'Updated greeting guidance.'}).first().click();
  assert.equal(await root.locator('[data-authoring-player]').isVisible(), false);
  assert.equal(await root.locator('[data-authoring-player]').getAttribute('src'), null);

  // 8. Delete the text instruction and verify only the video instruction remains.
  await cards.filter({hasText: 'Updated greeting guidance.'}).first().getByRole('button', {name: 'Delete', exact: true}).click();
  await page.waitForFunction(() => document.querySelectorAll('[data-authoring] [data-comments] .unit-comment').length === 1);

  // 9. Exit via Back and re-enter (repeated entry) verifying saved instruction persists.
  await backBtn.click();
  await backBtn.waitFor({state: 'hidden'});
  await editLessonBtn.click();
  await backBtn.waitFor();
  await cards.first().waitFor();
  assert.equal(await cards.count(), 1);
  await backBtn.click();
  await backBtn.waitFor({state: 'hidden'});

  assert.deepEqual(forbiddenRequests, [], 'Embedded Authoring must never start Evaluation or student submission requests');
});
