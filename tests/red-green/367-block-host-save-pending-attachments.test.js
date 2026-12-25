import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {launchBrowser} from '../../scripts/browser-launch.cjs';

const LESSON_MARKUP = `<!doctype html>
<section id="lesson-root">
  <input id="unit-lesson-title" type="text">
  <video id="unit-lesson-video-preview"></video>
  <p id="unit-lesson-no-video"></p>
  <button id="unit-lesson-record" type="button">Record</button>
  <button id="unit-lesson-upload" type="button">Upload</button>
  <input id="unit-lesson-video-file" type="file" hidden>
  <button id="unit-lesson-remove-video" type="button">Remove video</button>
  <p id="unit-lesson-media-status"></p>
  <div>
    <button type="button" data-unit-format="bold">B</button>
    <button id="unit-lesson-insert-image" type="button">Insert image</button>
    <input id="unit-lesson-image-file" type="file" multiple hidden>
  </div>
  <div id="unit-lesson-description" role="textbox" aria-multiline="true" contenteditable="false"></div>
  <button id="unit-lesson-clear-description" type="button">Clear</button>
  <button id="unit-lesson-from-unit" type="button">From unit</button>
  <button id="unit-lesson-from-assignment" type="button">From assignment</button>
  <button id="unit-lesson-save-library" type="button">Save to Library</button>
</section>`;

test('Lesson Save to Library blocks while rich-text attachment preparation is pending and saves complete content once ready', async t => {
  const browser = await launchBrowser(chromium);
  t.after(() => browser.close());
  const context = await browser.newContext();
  await context.route('http://localhost/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({contentType: 'text/html', body: LESSON_MARKUP});
    if (!/^\/(web|shared)\/[a-zA-Z0-9_/-]+\.js$/.test(path)) return route.fulfill({status: 404});
    try {
      const body = await readFile(new URL('../..' + path, import.meta.url), 'utf8');
      return route.fulfill({contentType: 'text/javascript', body});
    } catch {
      return route.fulfill({status: 404});
    }
  });
  const page = await context.newPage();
  await page.goto('http://localhost/');

  const result = await page.evaluate(async () => {
    const {createLessonContentEditor} = await import('/web/lesson-content-editor.js');
    const {prepareAttachmentImage} = await import('/web/image-optimization-client.js');

    const canvas = new OffscreenCanvas(32, 24);
    canvas.getContext('2d').fillRect(0, 0, 32, 24);
    const pngFile = new File([await canvas.convertToBlob({type: 'image/png'})], 'diagram.png', {type: 'image/png'});

    let releaseNext = null;
    let shouldFail = false;
    const stored = new Map();
    const notices = [];
    const savedSnapshots = [];
    let currentDescription = [{type: 'p', children: [{type: 'text', text: 'Initial notes'}]}];

    const storage = {
      user: {id: 'teacher-1'},
      registerAttachment() {},
      attachmentBlob: async node => stored.get(node.id),
      cachedPlaybackUrl: async () => '',
      async saveAttachment(file, {signal}) {
        await new Promise(resolve => { releaseNext = resolve; });
        if (signal?.aborted) throw Object.assign(new Error('Cancelled'), {name: 'AbortError', code: 'IMAGE_CANCELLED'});
        if (shouldFail) throw new Error('Image preparation failed.');
        const prepared = await prepareAttachmentImage(file, {signal});
        const node = {
          type: 'attachment',
          id: 'attachment:' + crypto.randomUUID(),
          name: prepared.file.name,
          size: prepared.file.size,
          created_at: Date.now()
        };
        stored.set(node.id, prepared.file);
        return node;
      }
    };

    const lessonEditor = createLessonContentEditor({
      root: document.querySelector('#lesson-root'),
      storage,
      notify: (message, isError) => notices.push({message, isError: Boolean(isError)}),
      onDescription: (_id, value) => { currentDescription = structuredClone(value); },
      onSaveLibrary: () => { savedSnapshots.push(structuredClone(currentDescription)); }
    });

    lessonEditor.select({id: 'lesson-1', title: 'Lesson 1', description: currentDescription});
    const saveButton = document.querySelector('#unit-lesson-save-library');
    const statusEl = document.querySelector('#unit-lesson-media-status');
    const clearButton = document.querySelector('#unit-lesson-clear-description');

    // Start delayed picture preparation on Lesson 1.
    const preparing = lessonEditor.editor.insertImages([pngFile]);
    for (let i = 0; i < 40 && !releaseNext; i++) await new Promise(r => setTimeout(r, 10));

    const saveDisabledWhilePending = saveButton.disabled;
    const statusWhilePending = statusEl.textContent;
    const statusRole = statusEl.getAttribute('role');
    const hasPendingWhilePreparing = typeof lessonEditor.hasPendingAttachments === 'function' && lessonEditor.hasPendingAttachments();

    // Even if invoked directly while pending, Save to Library must block and not save incomplete content.
    saveButton.disabled = false;
    saveButton.click();
    await new Promise(r => setTimeout(r, 20));
    const blockedSaveCount = savedSnapshots.length;
    const blockedStatus = statusEl.textContent;
    const blockedErrorNotice = notices.some(n => n.isError && /prepared/i.test(n.message));

    // Finish preparation: save availability restores and Save to Library saves complete content with attachment.
    releaseNext();
    releaseNext = null;
    await preparing;
    const saveEnabledAfterSuccess = !saveButton.disabled;
    saveButton.click();
    await new Promise(r => setTimeout(r, 20));
    const savedAfterSuccessCount = savedSnapshots.length;
    const savedHasAttachment = savedSnapshots[0]?.some(n => n.type === 'attachment' || n.children?.some?.(c => c.type === 'attachment')) || false;

    // Explicit clear/discard cancels in-flight preparation and restores save availability.
    const preparingDiscard = lessonEditor.editor.insertImages([pngFile]);
    for (let i = 0; i < 40 && !releaseNext; i++) await new Promise(r => setTimeout(r, 10));
    const clearEnabledWhilePending = !clearButton.disabled;
    clearButton.click();
    const saveEnabledAfterClear = !saveButton.disabled;
    releaseNext();
    releaseNext = null;
    await preparingDiscard;
    const descAfterClear = lessonEditor.getDescription();

    // Switching lessons cancels in-flight preparation and never inserts into the new lesson.
    const preparingSwitch = lessonEditor.editor.insertImages([pngFile]);
    for (let i = 0; i < 40 && !releaseNext; i++) await new Promise(r => setTimeout(r, 10));
    lessonEditor.select({id: 'lesson-2', title: 'Lesson 2', description: []});
    const saveEnabledAfterSwitch = !saveButton.disabled;
    releaseNext();
    releaseNext = null;
    await preparingSwitch;
    const lesson2Desc = lessonEditor.getDescription();

    // Failed preparation restores save availability.
    shouldFail = true;
    const preparingFailure = lessonEditor.editor.insertImages([pngFile]);
    for (let i = 0; i < 40 && !releaseNext; i++) await new Promise(r => setTimeout(r, 10));
    releaseNext();
    await preparingFailure;
    const saveEnabledAfterFailure = !saveButton.disabled;

    return {
      saveDisabledWhilePending,
      statusWhilePending,
      statusRole,
      hasPendingWhilePreparing,
      blockedSaveCount,
      blockedStatus,
      blockedErrorNotice,
      saveEnabledAfterSuccess,
      savedAfterSuccessCount,
      savedHasAttachment,
      clearEnabledWhilePending,
      saveEnabledAfterClear,
      descAfterClearLength: descAfterClear.length,
      saveEnabledAfterSwitch,
      lesson2DescLength: lesson2Desc.length,
      saveEnabledAfterFailure
    };
  });

  assert.equal(
    result.saveDisabledWhilePending && result.blockedSaveCount === 0,
    true,
    'RED-GREEN: Save to Library blocks incomplete save while attachment preparation is pending'
  );
  assert.equal(result.hasPendingWhilePreparing, true);
  assert.match(result.statusWhilePending, /Preparing attachments/i);
  assert.equal(result.statusRole, 'status');
  assert.equal(result.blockedErrorNotice, true);
  assert.match(result.blockedStatus, /prepared/i);
  assert.equal(result.saveEnabledAfterSuccess, true);
  assert.equal(result.savedAfterSuccessCount, 1);
  assert.equal(result.savedHasAttachment, true);
  assert.equal(result.clearEnabledWhilePending, true);
  assert.equal(result.saveEnabledAfterClear, true);
  assert.equal(result.descAfterClearLength, 0);
  assert.equal(result.saveEnabledAfterSwitch, true);
  assert.equal(result.lesson2DescLength, 0);
  assert.equal(result.saveEnabledAfterFailure, true);
});
