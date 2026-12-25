import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';

function makeEl(tag = 'div') {
  const attrs = {};
  const bySelector = new Map();
  const node = {
    tag,
    className: '',
    textContent: '',
    value: '',
    hidden: false,
    disabled: false,
    checked: false,
    open: false,
    dataset: {},
    attrs,
    children: [],
    listeners: {},
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = [...items]; },
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return attrs[k] ?? null; },
    addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
    querySelector(sel) {
      if (!bySelector.has(sel)) bySelector.set(sel, makeEl('div'));
      return bySelector.get(sel);
    },
    showModal() { this.open = true; },
    focus() {},
    close() { this.open = false; for (const fn of this.listeners.close || []) fn(); },
    remove() {}
  };
  return node;
}

const settle = () => new Promise(resolve => setTimeout(resolve, 10));

test('openStudentAccessDialog tags every granted and denied row with data-student-id in class and assignment modes', async t => {
  const prevDoc = globalThis.document;
  globalThis.document = {body: {append() {}}, createElement: tag => makeEl(tag)};
  globalThis.__studentRowFix = {makeEl};
  const hooks = registerHooks({
    resolve(url, ctx, next) {
      if (ctx.parentURL?.includes('/student-access-dialog.js') && url.endsWith('/controls.js')) {
        const src = 'export const el=(tag,cls="",text="")=>{const n=globalThis.__studentRowFix.makeEl(tag);n.className=cls;n.textContent=text;return n;};export const cloneHtmlTemplate=()=>globalThis.__studentRowFix.makeEl("dialog");';
        return {shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(src)};
      }
      return next(url, ctx);
    }
  });
  t.after(() => {
    hooks.deregister();
    delete globalThis.__studentRowFix;
    if (prevDoc === undefined) delete globalThis.document; else globalThis.document = prevDoc;
  });

  const {openStudentAccessDialog} = await import('../../web/classes-data/views/student-access-dialog.js?rowids=1');

  const classDialog = openStudentAccessDialog({
    kind: 'class',
    title: 'ASL 101',
    saved: true,
    editable: true,
    published: true,
    loadAccess: async () => ({
      editable: true,
      members: [{user_id: 's-active', display_name: 'Alex', email: 'alex@example.edu'}],
      removed_members: [{user_id: 's-removed', display_name: 'Cara', email: 'cara@example.edu'}]
    })
  });
  await settle();
  const classDenied = classDialog.querySelector('[data-denied-list]').children;
  const classGranted = classDialog.querySelector('[data-granted-list]').children;
  assert.equal(classDenied[0].dataset.studentId, 's-removed');
  assert.equal(classGranted[0].dataset.studentId, 's-active');
  classDialog.close();

  const assignDialog = openStudentAccessDialog({
    kind: 'assignment',
    title: 'Intro',
    saved: true,
    editable: true,
    published: true,
    loadAccess: async () => ({
      mode: 'selected',
      editable: true,
      members: [
        {user_id: 's-yes', display_name: 'Bella', email: 'bella@example.edu', has_access: true, submitted_at: 100},
        {user_id: 's-started', display_name: 'Evan', email: 'evan@example.edu', has_access: true, started_at: 50},
        {user_id: 's-no', display_name: 'Dana', email: 'dana@example.edu', has_access: false}
      ]
    })
  });
  await settle();
  const assignDenied = assignDialog.querySelector('[data-denied-list]').children;
  const assignGranted = assignDialog.querySelector('[data-granted-list]').children;
  assert.equal(assignDenied[0].dataset.studentId, 's-no');
  assert.deepEqual(assignGranted.map(row => row.dataset.studentId), ['s-yes', 's-started']);
  assignDialog.close();

  const emptyDialog = openStudentAccessDialog({
    kind: 'assignment',
    title: 'Empty',
    saved: true,
    editable: true,
    published: true,
    loadAccess: async () => ({mode: 'all', editable: true, members: []})
  });
  await settle();
  assert.equal(emptyDialog.querySelector('[data-granted-list]').children[0].className, 'student-access-empty');
  emptyDialog.close();
});
