import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {launchBrowser} from '../../scripts/browser-launch.cjs';

test('Response Library Save blocks while rich-text attachment preparation is pending and saves complete content once ready', async t => {
  const browser = await launchBrowser(chromium);
  t.after(() => browser.close());
  const context = await browser.newContext();
  await context.route('http://localhost/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({contentType: 'text/html', body: '<!doctype html><body></body>'});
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

  if (process.env.ASL_BROWSER_VERBOSE === '1') {
    console.log('Step 1. Drop an image into a feedback entry and try Save before and after preparation.');
    console.log('Look for a disabled Save button during preparation and an image in the saved entry only.');
  }
  const result = await page.evaluate(async () => {
    const {createResponseInlineEditor} = await import('/web/classes-data/response-inline-editor.js');
    const {prepareAttachmentImage} = await import('/web/image-optimization-client.js');

    const canvas = new OffscreenCanvas(32, 24);
    canvas.getContext('2d').fillRect(0, 0, 32, 24);
    const pngFile = new File([await canvas.convertToBlob({type: 'image/png'})], 'diagram.png', {type: 'image/png'});

    let releaseNext = null;
    let shouldFail = false;
    const stored = new Map();
    const notices = [];
    const savedSnapshots = [];
    const currentDescription = [{type: 'p', children: [{type: 'text', text: 'Initial notes'}]}];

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

    const mount = () => {
      const host = createResponseInlineEditor({
        entry: {title: 'Feedback', description: currentDescription}, isNew: true, storage,
        onNotify: message => notices.push(message), onSave: payload => savedSnapshots.push(payload.description)
      });
      document.body.replaceChildren(host.element);
      return host;
    };
    const host = mount();
    const save = document.querySelector('[data-testid="response-editor-save"]');
    const alert = document.querySelector('[role="alert"]');
    const drop = () => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(pngFile);
      document.querySelector('[data-testid="response-editor-description"]').dispatchEvent(new DragEvent('drop', {dataTransfer}));
    };
    const finish = async () => {
      releaseNext();
      releaseNext = null;
      for (let i = 0; i < 100 && save.disabled; i++) await new Promise(resolve => setTimeout(resolve, 10));
    };
    drop();
    const disabled = save.disabled;
    save.dispatchEvent(new MouseEvent('click'));
    const blocked = savedSnapshots.length === 0 && !alert.hidden && /being prepared/.test(alert.textContent);
    await finish();
    save.click();
    await Promise.resolve();
    const complete = savedSnapshots.length === 1 && JSON.stringify(savedSnapshots[0]).includes('attachment:');
    shouldFail = true;
    drop();
    await finish();
    const restored = !save.disabled && notices.some(message => /preparation failed/.test(message));
    shouldFail = false;
    drop();
    const cancelAvailable = !document.querySelector('[data-testid="response-editor-cancel"]').disabled;
    host.dispose();
    const next = mount();
    releaseNext();
    await new Promise(resolve => setTimeout(resolve, 20));
    document.querySelector('[data-testid="response-editor-save"]').click();
    next.dispose();
    return {disabled, blocked, complete, restored, cancelAvailable, next: savedSnapshots[1]};
  });

  assert.ok(result.disabled && result.blocked, 'RED-GREEN: Save to Library blocks incomplete save while attachment preparation is pending');
  assert.ok(result.complete);
  assert.ok(result.restored);
  assert.ok(result.cancelAvailable);
  assert.ok(result.next);
  assert.doesNotMatch(JSON.stringify(result.next), /attachment:/);
});
