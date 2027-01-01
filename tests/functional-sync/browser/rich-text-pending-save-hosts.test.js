import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {launchBrowser} from '../../../scripts/browser-launch.cjs';

async function serveRepo(context, html) {
  await context.route('http://localhost/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({contentType: 'text/html', body: html});
    if (!/^\/(web|shared)\/[a-zA-Z0-9_/-]+\.js$/.test(path)) return route.fulfill({status: 404});
    try {
      const body = await readFile(new URL('../../..' + path, import.meta.url), 'utf8');
      return route.fulfill({contentType: 'text/javascript', body});
    } catch {
      return route.fulfill({status: 404});
    }
  });
}

test('Teaching Library host blocks Save during delayed attachment preparation, preserves Cancel, and saves complete content once ready', {skip: 'web/teaching-library.js retired in Feedback Library cutover'}, async t => {
  const browser = await launchBrowser(chromium);
  t.after(() => browser.close());
  const template = await readFile(new URL('../../../web/templates/teaching-library.html', import.meta.url), 'utf8');
  const tagPickerTemplate = await readFile(new URL('../../../web/templates/collection-tag-picker.html', import.meta.url), 'utf8');
  const html = `<!doctype html>
    <div id="account-menu-host"></div>
    <div id="teaching-library-host">${template}</div>
    ${tagPickerTemplate}
    <template id="library-impact-dialog-template"><dialog><ul></ul><button value="cancel">Cancel</button><button value="confirm">Confirm</button></dialog></template>
    <template id="library-choice-dialog-template"><dialog><form><h2 data-choice-title></h2><p data-choice-entry></p><p data-choice-question></p><p data-choice-copy></p><p data-choice-students></p><input type="radio" name="reuse" value="link" checked><button type="button" data-choice-cancel>Cancel</button><button type="submit" data-choice-submit>Add</button></form></dialog></template>`;
  const context = await browser.newContext();
  await serveRepo(context, html);
  const page = await context.newPage();
  await page.goto('http://localhost/');

  const result = await page.evaluate(async () => {
    const {createTeachingLibrary} = await import('/web/teaching-library.js');
    const {prepareAttachmentImage} = await import('/web/image-optimization-client.js');

    const canvas = new OffscreenCanvas(28, 20);
    canvas.getContext('2d').fillRect(0, 0, 28, 20);
    const pngFile = new File([await canvas.convertToBlob({type: 'image/png'})], 'response-pic.png', {type: 'image/png'});

    let releaseNext = null;
    let shouldFail = false;
    const savedRequests = [];
    const serverEntries = [{
      id: 'resp-1',
      library_type: 'response',
      title: 'Greeting feedback',
      tags: [],
      description: [{type: 'p', children: [{type: 'text', text: 'Existing feedback'}]}],
      asset_id: null,
      favorite: false,
      comments: [],
      created_at: 1000,
      updated_at: 1000
    }];

    const stored = new Map();
    const storage = {
      user: {id: 'teacher-1'},
      registerAttachment() {},
      attachmentBlob: async node => stored.get(node.id),
      cachedPlaybackUrl: async () => '',
      async saveAttachment(file, {signal}) {
        await new Promise(resolve => { releaseNext = resolve; });
        if (signal?.aborted) throw Object.assign(new Error('Cancelled'), {name: 'AbortError', code: 'IMAGE_CANCELLED'});
        if (shouldFail) throw new Error('Image decode failed.');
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

    const request = async (path, options = {}) => {
      if (!options.method || options.method === 'GET') return {entries: structuredClone(serverEntries)};
      if (options.method === 'PATCH' || options.method === 'POST') {
        const body = JSON.parse(options.body || '{}');
        savedRequests.push({method: options.method, path, body});
        if (options.method === 'PATCH') {
          const entry = serverEntries.find(e => path.endsWith('/' + encodeURIComponent(e.id)));
          if (entry) Object.assign(entry, body);
          return entry || body;
        }
        serverEntries.push(body);
        return body;
      }
      return {};
    };

    const confirmCalls = [];
    window.confirm = message => { confirmCalls.push(message); return true; };

    const library = createTeachingLibrary({
      request,
      storage,
      notify() {},
      pendingNamespace: 'test-367'
    });
    library.open('response', {initial: serverEntries[0], navigate: false});
    await new Promise(r => setTimeout(r, 30));

    const saveBtn = document.getElementById('teaching-library-save');
    const clearBtn = document.getElementById('teaching-library-clear');
    const syncStatus = document.getElementById('teaching-library-sync-status');
    const descEl = document.getElementById('teaching-library-description');
    const validationErr = document.getElementById('teaching-library-validation-error');

    // Start delayed picture preparation via drop on the real description editor.
    const dropFile = () => {
      const dt = new DataTransfer();
      dt.items.add(pngFile);
      descEl.dispatchEvent(new DragEvent('drop', {dataTransfer: dt, bubbles: true, cancelable: true}));
    };

    dropFile();
    for (let i = 0; i < 200 && !releaseNext; i++) await new Promise(r => setTimeout(r, 10));

    const saveDisabledWhilePending = saveBtn.disabled;
    const saveAriaBusyWhilePending = saveBtn.getAttribute('aria-busy');
    const statusWhilePending = syncStatus.textContent;
    const hasPendingWorkWhilePreparing = library.hasPendingWork();

    // Force-click Save while pending: must block and show accessible alert without saving.
    saveBtn.disabled = false;
    saveBtn.click();
    await new Promise(r => setTimeout(r, 20));
    const requestsWhilePending = savedRequests.length;
    const alertHiddenWhileBlocked = validationErr.hidden;
    const alertTextWhileBlocked = validationErr.textContent;

    // Complete preparation: validation alert clears, Save enables, and Save sends attachment.
    releaseNext();
    releaseNext = null;
    for (let i = 0; i < 60 && syncStatus.textContent === 'Preparing attachments…'; i++) await new Promise(r => setTimeout(r, 15));
    const saveEnabledAfterSuccess = !saveBtn.disabled;
    const alertHiddenAfterSuccess = validationErr.hidden;
    saveBtn.click();
    const previewPanel = document.getElementById('teaching-library-preview-panel');
    for (let i = 0; i < 60 && !previewPanel.hidden; i++) await new Promise(r => setTimeout(r, 15));
    const savedHasAttachment = savedRequests[0]?.body?.description?.some(
      n => n.type === 'attachment' || n.children?.some?.(c => c.type === 'attachment')
    ) || false;

    // Reopen entry, start delayed preparation, then click Cancel (explicit discard).
    document.getElementById('teaching-library-new-entry').click();
    await new Promise(r => setTimeout(r, 20));
    const titleInput = document.getElementById('teaching-library-title');
    titleInput.value = 'Discardable draft';
    titleInput.dispatchEvent(new Event('input', {bubbles: true}));
    dropFile();
    for (let i = 0; i < 200 && !releaseNext; i++) await new Promise(r => setTimeout(r, 10));
    const cancelEnabledWhilePending = !clearBtn.disabled;
    clearBtn.click();
    releaseNext();
    releaseNext = null;
    await new Promise(r => setTimeout(r, 40));
    const hasPendingAfterCancel = library.hasPendingWork();

    // Start new entry, trigger failed preparation, confirm save availability restores when valid.
    document.getElementById('teaching-library-new-entry').click();
    await new Promise(r => setTimeout(r, 20));
    titleInput.value = 'Recovered draft';
    titleInput.dispatchEvent(new Event('input', {bubbles: true}));
    descEl.textContent = 'Text content';
    descEl.dispatchEvent(new Event('input', {bubbles: true}));
    shouldFail = true;
    dropFile();
    for (let i = 0; i < 200 && !releaseNext; i++) await new Promise(r => setTimeout(r, 10));
    releaseNext();
    for (let i = 0; i < 60 && saveBtn.disabled; i++) await new Promise(r => setTimeout(r, 15));
    const saveEnabledAfterFailure = !saveBtn.disabled;

    return {
      saveDisabledWhilePending,
      saveAriaBusyWhilePending,
      statusWhilePending,
      hasPendingWorkWhilePreparing,
      requestsWhilePending,
      alertHiddenWhileBlocked,
      alertTextWhileBlocked,
      saveEnabledAfterSuccess,
      alertHiddenAfterSuccess,
      savedHasAttachment,
      cancelEnabledWhilePending,
      confirmCount: confirmCalls.length,
      hasPendingAfterCancel,
      saveEnabledAfterFailure
    };
  });

  assert.equal(result.saveDisabledWhilePending, true);
  assert.equal(result.saveAriaBusyWhilePending, 'true');
  assert.equal(result.statusWhilePending, 'Preparing attachments…');
  assert.equal(result.hasPendingWorkWhilePreparing, true);
  assert.equal(result.requestsWhilePending, 0);
  assert.equal(result.alertHiddenWhileBlocked, false);
  assert.match(result.alertTextWhileBlocked, /prepared/i);
  assert.equal(result.saveEnabledAfterSuccess, true);
  assert.equal(result.alertHiddenAfterSuccess, true);
  assert.equal(result.savedHasAttachment, true);
  assert.equal(result.cancelEnabledWhilePending, true);
  assert.equal(result.confirmCount, 1);
  assert.equal(result.hasPendingAfterCancel, false);
  assert.equal(result.saveEnabledAfterFailure, true);
});

test('Studio comment editor and discussion host block publish/save while preparing and cancel cleanly on discard or destroy', async t => {
  const browser = await launchBrowser(chromium);
  t.after(() => browser.close());
  const html = `<!doctype html><div id="studio-host"></div>`;
  const context = await browser.newContext();
  await serveRepo(context, html);
  const page = await context.newPage();
  await page.goto('http://localhost/');

  const result = await page.evaluate(async () => {
    const {createCommentEditor} = await import('/web/studio-comment-rich-text.js');
    const {prepareAttachmentImage} = await import('/web/image-optimization-client.js');

    const canvas = new OffscreenCanvas(24, 24);
    canvas.getContext('2d').fillRect(0, 0, 24, 24);
    const pngFile = new File([await canvas.convertToBlob({type: 'image/png'})], 'comment-pic.png', {type: 'image/png'});

    let releaseNext = null;
    let shouldFail = false;
    const pendingEvents = [];
    const errors = [];
    const stored = new Map();

    const storage = {
      user: {id: 'teacher-1'},
      registerAttachment() {},
      attachmentBlob: async node => stored.get(node.id),
      async saveAttachment(file, {signal}) {
        await new Promise(resolve => { releaseNext = resolve; });
        if (signal?.aborted) throw Object.assign(new Error('Cancelled'), {name: 'AbortError', code: 'IMAGE_CANCELLED'});
        if (shouldFail) throw new Error('Unsupported picture.');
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

    const editor = createCommentEditor({
      storage,
      onError: message => errors.push(message),
      onPendingChange: isPending => pendingEvents.push(isPending)
    });
    document.getElementById('studio-host').append(editor.element);

    const dropFile = () => {
      const dt = new DataTransfer();
      dt.items.add(pngFile);
      editor.editor.dispatchEvent(new DragEvent('drop', {dataTransfer: dt, bubbles: true, cancelable: true}));
    };

    // 1. Pending state transitions on success.
    dropFile();
    for (let i = 0; i < 200 && !releaseNext; i++) await new Promise(r => setTimeout(r, 10));
    const pendingDuringPrep = editor.hasPending();
    const validDuringPrep = editor.isValid();
    releaseNext();
    releaseNext = null;
    for (let i = 0; i < 60 && editor.hasPending(); i++) await new Promise(r => setTimeout(r, 15));
    const validAfterSuccess = editor.isValid();
    const hasAttachmentAfterSuccess = editor.read().rich_text.some(n => n.type === 'attachment');

    // 2. Explicit cancelPending() aborts in-flight preparation and does not insert late attachment.
    editor.set({body: 'Clean comment'});
    dropFile();
    for (let i = 0; i < 200 && !releaseNext; i++) await new Promise(r => setTimeout(r, 10));
    editor.cancelPending();
    const pendingAfterCancel = editor.hasPending();
    releaseNext();
    releaseNext = null;
    await new Promise(r => setTimeout(r, 40));
    const bodyAfterCancel = editor.read().body;
    const attachmentsAfterCancel = editor.read().rich_text.filter(n => n.type === 'attachment').length;

    // 3. Failure restores pending state to false and keeps editor usable.
    shouldFail = true;
    dropFile();
    for (let i = 0; i < 200 && !releaseNext; i++) await new Promise(r => setTimeout(r, 10));
    releaseNext();
    for (let i = 0; i < 60 && editor.hasPending(); i++) await new Promise(r => setTimeout(r, 15));
    const validAfterFailure = editor.isValid();

    return {
      pendingDuringPrep,
      validDuringPrep,
      validAfterSuccess,
      hasAttachmentAfterSuccess,
      pendingAfterCancel,
      bodyAfterCancel,
      attachmentsAfterCancel,
      validAfterFailure,
      pendingEvents,
      errors
    };
  });

  assert.equal(result.pendingDuringPrep, true);
  assert.equal(result.validDuringPrep, false);
  assert.equal(result.validAfterSuccess, true);
  assert.equal(result.hasAttachmentAfterSuccess, true);
  assert.equal(result.pendingAfterCancel, false);
  assert.equal(result.bodyAfterCancel, 'Clean comment');
  assert.equal(result.attachmentsAfterCancel, 0);
  assert.equal(result.validAfterFailure, true);
  assert.deepEqual(result.pendingEvents, [true, false, true, false, true, false]);
  assert.deepEqual(result.errors, ['Unsupported picture.']);
});

test('Studio discussion host blocks composer publish and inline comment save while preparing and cancels on cancel or destroy', async t => {
  const browser = await launchBrowser(chromium);
  t.after(() => browser.close());
  const discussionTemplate = await readFile(new URL('../../../web/templates/studio-discussion.html', import.meta.url), 'utf8');
  const feedbackTemplate = await readFile(new URL('../../../web/templates/studio-feedback.html', import.meta.url), 'utf8');
  const html = `<!doctype html>
    <div id="discussion-root"></div>
    <div hidden>${feedbackTemplate}</div>
    ${discussionTemplate}`;
  const context = await browser.newContext();
  await serveRepo(context, html);
  const page = await context.newPage();
  await page.goto('http://localhost/');

  const result = await page.evaluate(async () => {
    const {mountUnitDiscussion} = await import('/web/unit-discussion.js');
    const {prepareAttachmentImage} = await import('/web/image-optimization-client.js');

    const canvas = new OffscreenCanvas(24, 24);
    canvas.getContext('2d').fillRect(0, 0, 24, 24);
    const pngFile = new File([await canvas.convertToBlob({type: 'image/png'})], 'studio-pic.png', {type: 'image/png'});

    let releaseNext = null;
    const savedCommentBatches = [];
    const stored = new Map();
    const abortedSignals = [];

    const storage = {
      user: {id: 'teacher-1'},
      registerAttachment() {},
      attachmentBlob: async node => stored.get(node.id),
      mediaSession: {
        ready: Promise.resolve(),
        store: {getMedia: async () => null},
        snapshot: () => ({jobs: [], error: null}),
        subscribe: () => () => {}
      },
      async saveAttachment(file, {signal}) {
        signal?.addEventListener('abort', () => abortedSignals.push(true), {once: true});
        await new Promise(resolve => { releaseNext = resolve; });
        if (signal?.aborted) {
          throw Object.assign(new Error('Cancelled'), {name: 'AbortError', code: 'IMAGE_CANCELLED'});
        }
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

    const existingComment = {
      id: 'comment-1',
      purpose: 'instruction',
      owner: {scope: 'library', workspace: 'unit', documentId: 'lesson-1', nodeId: 'lesson-1'},
      authorId: 'teacher-1',
      authorName: 'Teacher',
      isTeacher: true,
      status: 'published',
      content: {
        richText: [{type: 'p', children: [{type: 'text', text: 'Existing instruction'}]}],
        videos: []
      },
      createdAt: 1000,
      updatedAt: 1000
    };
    const entry = {
      id: 'lesson-1',
      class_id: 'library-unit',
      title: 'Library Lesson',
      library_type: 'unit',
      is_library_entry: true,
      is_assignment: false,
      comments: [existingComment]
    };

    const root = document.getElementById('discussion-root');
    const discussion = mountUnitDiscussion(root, {
      entry,
      mode: 'authoring',
      canWrite: () => true,
      isTeacher: true,
      userId: 'teacher-1',
      storage,
      onSaveInstructionRecords: async ({comments}) => {
        savedCommentBatches.push(structuredClone(comments));
        entry.comments = structuredClone(comments);
        return entry;
      }
    });
    await new Promise(r => setTimeout(r, 40));

    const openComposerBtn = root.querySelector('[data-open-composer]');
    const form = root.querySelector('[data-form]');
    const submitBtn = root.querySelector('[data-submit]');
    const saveDraftBtn = root.querySelector('[data-save-draft]');
    const statusEl = root.querySelector('.unit-status');
    const composerInput = form.querySelector('.studio-rich-comment-input');

    openComposerBtn.click();
    await new Promise(r => setTimeout(r, 20));

    const dropInto = target => {
      const dt = new DataTransfer();
      dt.items.add(pngFile);
      target.dispatchEvent(new DragEvent('drop', {dataTransfer: dt, bubbles: true, cancelable: true}));
    };

    // 1. Composer delayed preparation blocks submit/draft, sets status, and reports hasPendingWork().
    dropInto(composerInput);
    for (let i = 0; i < 200 && !releaseNext; i++) await new Promise(r => setTimeout(r, 10));
    const submitDisabledWhilePending = submitBtn.disabled;
    const draftDisabledWhilePending = saveDraftBtn && !saveDraftBtn.hidden ? saveDraftBtn.disabled : null;
    const statusWhilePending = statusEl.textContent;
    const hasPendingWorkWhilePreparing = discussion.hasPendingWork();

    // Force form submit while pending: must report error and not save.
    form.dispatchEvent(new Event('submit', {bubbles: true, cancelable: true}));
    await new Promise(r => setTimeout(r, 20));
    const savesWhilePending = savedCommentBatches.length;
    const blockedStatus = statusEl.textContent;

    // Complete preparation: submit enables and publishes complete comment with attachment.
    releaseNext();
    releaseNext = null;
    for (let i = 0; i < 60 && submitBtn.disabled; i++) await new Promise(r => setTimeout(r, 15));
    const submitEnabledAfterSuccess = !submitBtn.disabled;
    submitBtn.click();
    for (let i = 0; i < 60 && savedCommentBatches.length === 0; i++) await new Promise(r => setTimeout(r, 15));
    const publishedBatch = savedCommentBatches[0] || [];
    const publishedHasAttachment = publishedBatch.some(c => {
      const rt = c.content?.richText || c.rich_text;
      return Array.isArray(rt) && rt.some(n =>
        ['attachment', 'image', 'img'].includes(n.type) ||
        n.children?.some?.(ch => ['attachment', 'image', 'img'].includes(ch.type))
      );
    });

    // 2. Inline comment edit disables Save while preparing and Cancel aborts in-flight preparation.
    const editBtn = root.querySelector('[data-edit-focused]');
    let inlineSaveDisabled = false;
    let inlineSaveAriaBusy = null;
    let inlineStatusWhilePending = '';
    if (editBtn) {
      editBtn.click();
      await new Promise(r => setTimeout(r, 20));
      const editInput = root.querySelector('[data-focused-text-body] .studio-rich-comment-input');
      const editSave = root.querySelector('[data-comment-edit-save]');
      const editCancel = root.querySelector('[data-comment-edit-cancel]');
      dropInto(editInput);
      for (let i = 0; i < 200 && !releaseNext; i++) await new Promise(r => setTimeout(r, 10));
      inlineSaveDisabled = editSave.disabled;
      inlineSaveAriaBusy = editSave.getAttribute('aria-busy');
      inlineStatusWhilePending = statusEl.textContent;
      editCancel.click();
      releaseNext();
      await new Promise(r => setTimeout(r, 30));
    }

    // 3. destroy() cancels in-flight composer preparation cleanly.
    discussion.destroy();
    const discussion2 = mountUnitDiscussion(root, {
      entry,
      mode: 'authoring',
      canWrite: () => true,
      isTeacher: true,
      userId: 'teacher-1',
      storage,
      onSaveInstructionRecords: async ({comments}) => comments
    });
    await new Promise(r => setTimeout(r, 40));
    releaseNext = null;
    root.querySelector('[data-open-composer]').click();
    await new Promise(r => setTimeout(r, 20));
    dropInto(root.querySelector('[data-form] .studio-rich-comment-input'));
    for (let i = 0; i < 200 && !releaseNext; i++) await new Promise(r => setTimeout(r, 10));
    discussion2.destroy();
    releaseNext?.();
    await new Promise(r => setTimeout(r, 100));

    return {
      submitDisabledWhilePending,
      draftDisabledWhilePending,
      statusWhilePending,
      hasPendingWorkWhilePreparing,
      savesWhilePending,
      blockedStatus,
      submitEnabledAfterSuccess,
      publishedHasAttachment,
      submitStatus: statusEl.textContent,
      batchCount: savedCommentBatches.length,
      hadEditBtn: Boolean(editBtn),
      inlineSaveDisabled,
      inlineSaveAriaBusy,
      inlineStatusWhilePending,
      abortedCount: abortedSignals.length
    };
  });

  assert.equal(result.submitDisabledWhilePending, true);
  if (result.draftDisabledWhilePending !== null) assert.equal(result.draftDisabledWhilePending, true);
  assert.equal(result.statusWhilePending, 'Preparing attachments…');
  assert.equal(result.hasPendingWorkWhilePreparing, true);
  assert.equal(result.savesWhilePending, 0);
  assert.match(result.blockedStatus, /prepared/i);
  assert.equal(result.submitEnabledAfterSuccess, true);
  assert.equal(result.publishedHasAttachment, true);
  assert.equal(result.abortedCount >= 1, true);
  if (result.hadEditBtn) {
    assert.equal(result.inlineSaveDisabled, true);
    assert.equal(result.inlineSaveAriaBusy, 'true');
    assert.equal(result.inlineStatusWhilePending, 'Preparing attachments…');
  }
});
