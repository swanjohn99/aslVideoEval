import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {
  DEFAULT_TOAST_DURATION_MS,
  ERROR_TOAST_DURATION_MS,
  createToastNotifier
} from '../../../web/clipboard-feedback.js';
import {runAddToLibrary} from '../../../web/classes-data/instructional-actions.js';

function createFakeToastElement(id = 'toast') {
  const attrs = new Map();
  const classes = new Set(['toast']);
  const events = {popoverShown: 0, popoverHidden: 0};
  return {
    id,
    className: 'toast',
    hidden: true,
    textContent: '',
    attrs,
    classes,
    events,
    setAttribute(name, value) { attrs.set(name, String(value)); },
    getAttribute(name) { return attrs.get(name) ?? null; },
    classList: {
      toggle(name, force) {
        if (force === undefined) {
          if (classes.has(name)) classes.delete(name);
          else classes.add(name);
        } else if (force) {
          classes.add(name);
        } else {
          classes.delete(name);
        }
      },
      contains(name) { return classes.has(name); }
    },
    showPopover() { events.popoverShown += 1; },
    hidePopover() { events.popoverHidden += 1; }
  };
}

function createFakeTimers() {
  let nextId = 1;
  const active = new Map();
  const scheduled = [];
  return {
    active,
    scheduled,
    setTimer(fn, ms) {
      const id = nextId++;
      active.set(id, {fn, ms});
      scheduled.push({id, ms});
      return id;
    },
    clearTimer(id) { active.delete(id); },
    fireAll() {
      for (const [id, entry] of [...active.entries()]) {
        active.delete(id);
        entry.fn();
      }
    }
  };
}

test('runAddToLibrary shows shared auto-dismissing toast popover after copy succeeds', async () => {
  const toastEl = createFakeToastElement();
  const timers = createFakeTimers();
  const notify = createToastNotifier({
    getDocument: () => ({getElementById: id => (id === 'toast' ? toastEl : null)}),
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer
  });

  let resolveCopy;
  const catalog = {
    addCopy: () => new Promise(resolve => { resolveCopy = resolve; })
  };
  const statuses = [];
  const pending = runAddToLibrary({
    catalog,
    source: {id: 'l-1', title: 'Intro'},
    kind: 'lesson',
    includeKindInStatus: true,
    onStatus: message => statuses.push(message),
    notify
  });

  assert.equal(toastEl.hidden, true);
  assert.equal(toastEl.textContent, '');

  resolveCopy({status: 'saved', id: 'lib-1'});
  const result = await pending;

  assert.equal(result.status, 'saved');
  assert.deepEqual(statuses, ['Copy saved to lesson Library.']);
  assert.equal(toastEl.hidden, false);
  assert.equal(toastEl.textContent, 'Copy saved to lesson Library.');
  assert.equal(toastEl.classList.contains('error'), false);
  assert.equal(toastEl.getAttribute('role'), 'status');
  assert.equal(toastEl.getAttribute('aria-live'), 'polite');
  assert.equal(toastEl.getAttribute('popover'), 'manual');
  assert.equal(toastEl.events.popoverShown, 1);
  assert.equal(timers.scheduled.at(-1)?.ms, DEFAULT_TOAST_DURATION_MS);

  timers.fireAll();
  assert.equal(toastEl.hidden, true);
  assert.equal(toastEl.events.popoverHidden, 1);
});

test('runAddToLibrary shows sync-pending toast when copy is queued offline', async () => {
  const toastEl = createFakeToastElement();
  const timers = createFakeTimers();
  const notify = createToastNotifier({
    getDocument: () => ({getElementById: id => (id === 'toast' ? toastEl : null)}),
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer
  });

  const result = await runAddToLibrary({
    catalog: {addCopy: async () => ({status: 'pending', id: 'lib-2'})},
    source: {id: 'a-1', title: 'Practice'},
    kind: 'assignment',
    notify
  });

  assert.equal(result.status, 'pending');
  assert.equal(toastEl.hidden, false);
  assert.equal(toastEl.textContent, 'Copy saved locally; sync pending. See Activity.');
  assert.equal(toastEl.classList.contains('error'), false);
  assert.equal(toastEl.getAttribute('role'), 'status');
});

test('runAddToLibrary shows error toast and rethrows when copy fails or is rejected', async () => {
  const toastEl = createFakeToastElement();
  const timers = createFakeTimers();
  const notify = createToastNotifier({
    getDocument: () => ({getElementById: id => (id === 'toast' ? toastEl : null)}),
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer
  });

  await assert.rejects(
    runAddToLibrary({
      catalog: {addCopy: async () => ({status: 'rejected', error: {message: 'Copy rejected by server.'}})},
      source: {id: 'u-1', title: 'Unit 1'},
      kind: 'unit',
      notify
    }),
    /Copy rejected by server\./
  );

  assert.equal(toastEl.hidden, false);
  assert.equal(toastEl.textContent, 'Copy rejected by server.');
  assert.equal(toastEl.classList.contains('error'), true);
  assert.equal(toastEl.getAttribute('role'), 'alert');
  assert.equal(toastEl.getAttribute('aria-live'), 'assertive');
  assert.equal(timers.scheduled.at(-1)?.ms, ERROR_TOAST_DURATION_MS);
});

test('all Add to Library interfaces wire through shared toast popup and include #toast markup', () => {
  const actionsJs = readFileSync(new URL('../../../web/classes-data/instructional-actions.js', import.meta.url), 'utf8');
  const libraryCopyJs = readFileSync(new URL('../../../web/classes-data/library-copy.js', import.meta.url), 'utf8');
  const previewJs = readFileSync(new URL('../../../web/classes-data/preview.js', import.meta.url), 'utf8');
  const libraryControllerJs = readFileSync(new URL('../../../web/classes-data/library-classes-controller.js', import.meta.url), 'utf8');
  const classLibraryUiJs = readFileSync(new URL('../../../web/class-library-ui.js', import.meta.url), 'utf8');
  const studioShellJs = readFileSync(new URL('../../../web/studio-authoring-shell.js', import.meta.url), 'utf8');
  const classesHtml = readFileSync(new URL('../../../web/classes.html', import.meta.url), 'utf8');
  const libraryHtml = readFileSync(new URL('../../../web/library.html', import.meta.url), 'utf8');

  assert.match(actionsJs, /export \{formatLibraryCopyStatus,runAddToLibrary\} from '\.\/library-copy\.js'/);
  assert.match(libraryCopyJs, /import \{showToast\} from '\.\.\/clipboard-feedback\.js'/);
  assert.match(libraryCopyJs, /notify=showToast/);
  assert.match(previewJs, /reportLibraryCopy\(node,currentTarget\.kind,\{\},\{notify:null\}\)/);
  assert.match(libraryControllerJs, /runAddToLibrary\(/);
  assert.match(classLibraryUiJs, /runAddToLibrary\(/);
  assert.match(studioShellJs, /import \{showToast\} from '\.\/clipboard-feedback\.js'/);
  assert.match(studioShellJs, /notify\?\.\(formatLibraryCopyStatus\(result, kind\), \{error: isError\}\)/);
  assert.match(classesHtml, /<div id="toast" class="toast"/);
  assert.match(libraryHtml, /<div id="toast" class="toast"/);
});
