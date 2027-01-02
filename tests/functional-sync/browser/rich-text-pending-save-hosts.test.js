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
        store: {getMedia: async id => stored.has(id) ? {kind: 'attachment-upload', status: 'synced'} : null},
        snapshot: () => ({jobs: [], error: null}),
        subscribe: () => () => {}
      },
      async saveAttachment(file, {signal}) {
        const reportAbort = () => abortedSignals.push(true);
        signal?.addEventListener('abort', reportAbort, {once: true});
        try {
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
        } finally {
          signal?.removeEventListener('abort', reportAbort);
        }
      }
    };

    const owner = {scope: 'library', libraryType: 'unit', entryId: 'unit-1', itemId: 'lesson-1'};
    const existingComment = {
      id: 'comment-1',
      purpose: 'instruction',
      owner,
      authorId: 'teacher-1',
      authorRole: 'teacher',
      authorName: 'Teacher',
      isTeacher: true,
      status: 'published',
      content: {
        richText: [{type: 'p', children: [{type: 'text', text: 'Existing instruction'}]}],
        videos: []
      },
      parentId: null,
      videoInstanceId: null,
      timestampMs: null,
      createdAt: 1000,
      updatedAt: 1000
    };
    const entry = {
      id: 'lesson-1',
      owner,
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
      mode: 'edit',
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

    const openComposerBtn = root.querySelector('[data-fixed-add-instruction]');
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
    const draftDisabledWhilePending = !saveDraftBtn.hidden && saveDraftBtn.disabled;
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

    // 2. Draft Save signals pending work and closing aborts preparation.
    openComposerBtn.click();
    dropInto(composerInput);
    for (let i = 0; i < 200 && !releaseNext; i++) await new Promise(r => setTimeout(r, 10));
    const draftSaveAriaBusy = saveDraftBtn.getAttribute('aria-busy');
    const statusBeforeClose = statusEl.textContent;
    root.querySelector('[data-close-composer]').click();
    const cancelledOnClose = abortedSignals.length === 1;
    releaseNext();
    await new Promise(r => setTimeout(r, 30));

    // 3. destroy() cancels in-flight composer preparation cleanly.
    discussion.destroy();
    const discussion2 = mountUnitDiscussion(root, {
      entry,
      mode: 'edit',
      canWrite: () => true,
      isTeacher: true,
      userId: 'teacher-1',
      storage,
      onSaveInstructionRecords: async ({comments}) => comments
    });
    await new Promise(r => setTimeout(r, 40));
    releaseNext = null;
    root.querySelector('[data-fixed-add-instruction]').click();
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
      draftSaveAriaBusy,
      statusBeforeClose,
      cancelledOnClose,
      abortedCount: abortedSignals.length
    };
  });

  assert.equal(result.submitDisabledWhilePending, true);
  assert.equal(result.draftDisabledWhilePending, true);
  assert.equal(result.statusWhilePending, 'Preparing attachments…');
  assert.equal(result.hasPendingWorkWhilePreparing, true);
  assert.equal(result.savesWhilePending, 0);
  assert.match(result.blockedStatus, /finish preparing/i);
  assert.equal(result.submitEnabledAfterSuccess, true);
  assert.equal(result.publishedHasAttachment, true);
  assert.equal(result.draftSaveAriaBusy, 'true');
  assert.equal(result.statusBeforeClose, 'Preparing attachments…');
  assert.equal(result.cancelledOnClose, true);
  assert.equal(result.abortedCount, 2);
});
