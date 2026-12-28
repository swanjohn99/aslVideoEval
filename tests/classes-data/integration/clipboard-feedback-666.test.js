import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {
  DEFAULT_TOAST_DURATION_MS,
  INVITATION_COPY_ERROR,
  INVITATION_COPY_SUCCESS,
  copyTextWithFeedback,
  createToastNotifier
} from '../../../web/clipboard-feedback.js';

function createFakeElement(id = 'toast', {withPopover = false} = {}) {
  const attrs = new Map();
  const classes = new Set(['toast']);
  const events = {popoverShown: 0, popoverHidden: 0, focused: 0};
  const el = {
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
    focus() { events.focused += 1; }
  };
  if (withPopover) {
    el.showPopover = () => { events.popoverShown += 1; };
    el.hidePopover = () => { events.popoverHidden += 1; };
  }
  return el;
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
    clearTimer(id) {
      active.delete(id);
    },
    fireAll() {
      for (const [id, entry] of [...active.entries()]) {
        active.delete(id);
        entry.fn();
      }
    }
  };
}

test('copyTextWithFeedback awaits clipboard write before showing 3s accessible toast without moving focus', async () => {
  const toastEl = createFakeElement('toast', {withPopover: true});
  const focusedButton = {id: 'copy-btn'};
  const fakeDoc = {
    activeElement: focusedButton,
    getElementById: id => (id === 'toast' ? toastEl : null)
  };
  const timers = createFakeTimers();
  const notify = createToastNotifier({
    getDocument: () => fakeDoc,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer
  });

  let resolveWrite;
  const written = [];
  const clipboard = {
    writeText: text => {
      written.push(text);
      return new Promise(resolve => { resolveWrite = resolve; });
    }
  };

  const pending = copyTextWithFeedback('https://example.org/invite?code=abc', {
    successMessage: INVITATION_COPY_SUCCESS,
    errorMessage: INVITATION_COPY_ERROR,
    notify,
    clipboard
  });

  // Must wait for clipboard write to settle before showing confirmation.
  assert.deepEqual(written, ['https://example.org/invite?code=abc']);
  assert.equal(toastEl.hidden, true);
  assert.equal(toastEl.textContent, '');

  resolveWrite();
  const result = await pending;

  assert.deepEqual(result, {ok: true});
  assert.equal(toastEl.hidden, false);
  assert.equal(toastEl.textContent, 'Invitation link copied to clipboard.');
  assert.equal(toastEl.classList.contains('error'), false);
  assert.equal(toastEl.getAttribute('role'), 'status');
  assert.equal(toastEl.getAttribute('aria-live'), 'polite');
  assert.equal(toastEl.getAttribute('aria-atomic'), 'true');
  assert.equal(toastEl.getAttribute('popover'), 'manual');
  assert.equal(toastEl.events.popoverShown, 1);
  assert.equal(toastEl.events.focused, 0);
  assert.equal(fakeDoc.activeElement, focusedButton);
  assert.equal(timers.scheduled.length, 1);
  assert.equal(timers.scheduled[0].ms, DEFAULT_TOAST_DURATION_MS);
  assert.equal(DEFAULT_TOAST_DURATION_MS, 3000);

  // Auto-dismisses when timer fires.
  timers.fireAll();
  assert.equal(toastEl.hidden, true);
  assert.equal(toastEl.events.popoverHidden, 1);
});

test('copyTextWithFeedback reports actionable error and never success on rejected or unavailable clipboard', async () => {
  const toastEl = createFakeElement('toast');
  const timers = createFakeTimers();
  const notify = createToastNotifier({
    getDocument: () => ({getElementById: id => (id === 'toast' ? toastEl : null)}),
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer
  });

  // Rejected clipboard write.
  const rejectedResult = await copyTextWithFeedback('https://example.org/invite?code=abc', {
    successMessage: INVITATION_COPY_SUCCESS,
    errorMessage: INVITATION_COPY_ERROR,
    notify,
    clipboard: {writeText: async () => { throw Error('NotAllowedError'); }}
  });

  assert.equal(rejectedResult.ok, false);
  assert.equal(toastEl.hidden, false);
  assert.equal(toastEl.textContent, INVITATION_COPY_ERROR);
  assert.equal(toastEl.classList.contains('error'), true);
  assert.equal(toastEl.getAttribute('role'), 'alert');
  assert.equal(toastEl.getAttribute('aria-live'), 'assertive');
  assert.notEqual(toastEl.textContent, INVITATION_COPY_SUCCESS);

  // Unavailable clipboard with rethrow and notifyOnError: false (dialog mode).
  const calls = [];
  await assert.rejects(
    () => copyTextWithFeedback('https://example.org/invite?code=abc', {
      successMessage: INVITATION_COPY_SUCCESS,
      errorMessage: INVITATION_COPY_ERROR,
      notify: (...args) => calls.push(args),
      clipboard: {},
      notifyOnError: false,
      rethrow: true
    }),
    /Could not copy the invitation link/
  );
  assert.equal(calls.length, 0);
});

test('repeated copy actions reuse one toast element and cancel previous dismiss timers', async () => {
  const appended = [];
  const fakeDoc = {
    body: {append: node => appended.push(node)},
    getElementById: id => appended.find(node => node.id === id) || null,
    createElement: () => createFakeElement('toast')
  };
  const timers = createFakeTimers();
  const notify = createToastNotifier({
    getDocument: () => fakeDoc,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer
  });
  const clipboard = {writeText: async () => {}};

  await copyTextWithFeedback('https://example.org/invite?code=1', {
    successMessage: INVITATION_COPY_SUCCESS,
    notify,
    clipboard
  });
  assert.equal(appended.length, 1);
  assert.equal(timers.active.size, 1);
  const firstTimerId = [...timers.active.keys()][0];

  await copyTextWithFeedback('https://example.org/invite?code=2', {
    successMessage: INVITATION_COPY_SUCCESS,
    notify,
    clipboard
  });
  assert.equal(appended.length, 1);
  assert.equal(timers.active.size, 1);
  assert.equal(timers.active.has(firstTimerId), false);
  assert.equal(appended[0].hidden, false);
  assert.equal(appended[0].textContent, INVITATION_COPY_SUCCESS);

  timers.fireAll();
  assert.equal(appended[0].hidden, true);
});

test('Classes, Student Access, and Studio Saved Work wire through shared clipboard-feedback module', () => {
  const classesHtml = readFileSync(new URL('../../../web/classes.html', import.meta.url), 'utf8');
  const indexHtml = readFileSync(new URL('../../../web/index.html', import.meta.url), 'utf8');
  const previewJs = readFileSync(new URL('../../../web/classes-data/preview.js', import.meta.url), 'utf8');
  const accessDialogJs = readFileSync(new URL('../../../web/classes-data/views/student-access-dialog.js', import.meta.url), 'utf8');
  const appJs = readFileSync(new URL('../../../web/app.js', import.meta.url), 'utf8');
  const savedWorkJs = readFileSync(new URL('../../../web/saved-work.js', import.meta.url), 'utf8');

  assert.match(classesHtml, /<div id="toast" class="toast" role="status" aria-live="polite" aria-atomic="true" hidden><\/div>/);
  assert.match(indexHtml, /<div id="toast" class="toast" role="status" aria-live="polite" aria-atomic="true" hidden><\/div>/);

  assert.match(previewJs, /from '\.\.\/clipboard-feedback\.js'/);
  assert.match(previewJs, /copyTextWithFeedback\(inviteUrl,\{/);
  assert.match(previewJs, /successMessage:INVITATION_COPY_SUCCESS/);
  assert.doesNotMatch(previewJs, /navigator\.clipboard\.writeText/);

  // Student access dialog delegates to copyInvitation without duplicating a second success banner.
  assert.doesNotMatch(accessDialogJs, /Invitation link copied\. Share it with your students/);

  // Studio app and Saved Work reuse the same toast and clipboard feedback helpers.
  assert.match(appJs, /import \{createToastNotifier\} from '\.\/clipboard-feedback\.js'/);
  assert.match(appJs, /mountSavedWork\(\{storage,accountId:lmsUser\.id,classes:\(\)=>lmsClassTree\?\.classes\|\|\[\],currentAssignment,notify\}\)/);
  assert.match(savedWorkJs, /import \{copyTextWithFeedback\} from '\.\/clipboard-feedback\.js'/);
  assert.doesNotMatch(savedWorkJs, /navigator\.clipboard\.writeText/);
});
