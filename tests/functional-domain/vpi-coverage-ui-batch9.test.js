import test from 'node:test';
import assert from 'node:assert/strict';
import {openNodeEditor} from '../../web/classes-data/views/node-editor.js';
import {renderHierarchyBranchRow, renderHierarchyContentRow} from '../../web/classes-data/instructional-tree.js';

function makeDom() {
  class FakeEl {
    constructor(tag = 'div', attrs = {}) {
      this.tagName = String(tag).toUpperCase();
      this.nodeName = this.tagName;
      this.children = [];
      this.attrs = new Map(Object.entries(attrs));
      this.classes = new Set();
      this.listeners = new Map();
      this.dataset = new Proxy({}, {
        set: (t, p, v) => {
          t[p] = String(v);
          this.attrs.set('data-' + String(p).replace(/[A-Z]/g, m => '-' + m.toLowerCase()), String(v));
          return true;
        }
      });
      this.style = {};
      this.textContent = '';
      this.value = '';
      this.checked = false;
      this.disabled = false;
      this.readOnly = false;
      this.hidden = false;
      this.title = '';
      this.parentElement = null;
      this.classList = {
        add: (...cs) => cs.forEach(c => this.classes.add(c)),
        remove: (...cs) => cs.forEach(c => this.classes.delete(c)),
        toggle: (c, f) => { if (f === undefined ? !this.classes.has(c) : f) this.classes.add(c); else this.classes.delete(c); },
        contains: c => this.classes.has(c)
      };
    }
    get className() { return [...this.classes].join(' '); }
    set className(v) { this.classes.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach(c => this.classes.add(c)); }
    get firstElementChild() { return this.children[0] || null; }
    get childNodes() { return this.children; }
    setAttribute(k, v) { this.attrs.set(k, String(v)); }
    getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
    hasAttribute(k) { return this.attrs.has(k); }
    removeAttribute(k) { this.attrs.delete(k); }
    append(...ns) { for (const n of ns) if (n && typeof n === 'object') { n.parentElement = this; this.children.push(n); } }
    prepend(...ns) { for (let i = ns.length - 1; i >= 0; i--) { const n = ns[i]; if (n && typeof n === 'object') { n.parentElement = this; this.children.unshift(n); } } }
    before(...ns) {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      for (const n of ns) if (n && typeof n === 'object') { n.parentElement = this.parentElement; this.parentElement.children.splice(idx, 0, n); }
    }
    replaceWith(n) {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) { n.parentElement = this.parentElement; this.parentElement.children[idx] = n; }
    }
    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }
    addEventListener(t, fn) { if (!this.listeners.has(t)) this.listeners.set(t, []); this.listeners.get(t).push(fn); }
    dispatchEvent(ev) { for (const fn of this.listeners.get(ev.type) || []) fn(ev); }
    matches(sel) {
      if (sel.includes(',')) return sel.split(',').some(s => this.matches(s.trim()));
      const parts = sel.trim().split(/\s+/);
      const last = parts[parts.length - 1];
      if (last.startsWith('.')) return this.classes.has(last.slice(1));
      if (last.startsWith('[')) {
        const m = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(last);
        if (!m) return false;
        return m[2] !== undefined ? this.attrs.get(m[1]) === m[2] : this.attrs.has(m[1]);
      }
      return this.tagName === last.toUpperCase();
    }
    querySelectorAll(sel) {
      const out = [];
      const walk = el => {
        for (const c of el.children || []) {
          if (typeof c.matches === 'function' && c.matches(sel)) out.push(c);
          if (c.children) walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    showModal() { this.open = true; }
    close() { this.open = false; this.onclose?.(); }
    focus() {}
    scrollIntoView() {}
    requestSubmit() { this.onsubmit?.({preventDefault() {}}); }
  }

  const body = new FakeEl('body');
  const templates = new Map();
  const registerTemplate = (id, build) => {
    templates.set(id, {
      content: {
        firstElementChild: {
          cloneNode: () => build()
        },
        cloneNode() {
          const frag = new FakeEl('fragment');
          frag.append(build());
          return frag;
        }
      }
    });
  };

  registerTemplate('classes-node-editor-template', () => {
    const dialog = new FakeEl('dialog');
    const form = new FakeEl('form');
    const eyebrow = new FakeEl('span'); eyebrow.className = 'eyebrow';
    const h2 = new FakeEl('h2');
    const close = new FakeEl('button', {'data-close': ''});
    const bodyEl = new FakeEl('div'); bodyEl.className = 'class-settings-body';
    const alertEl = new FakeEl('div', {role: 'alert'});
    const details = new FakeEl('section', {'data-editor-section': 'details'});
    const detailsH3 = new FakeEl('h3');
    const nameLabel = new FakeEl('label', {'data-name-label': ''});
    const nameInput = new FakeEl('input', {'data-name': ''});
    details.append(detailsH3, nameLabel, nameInput);
    const callout = new FakeEl('section', {'data-editor-section': 'studio-authoring'});
    const p = new FakeEl('p');
    const studioBtn = new FakeEl('button', {'data-edit-studio': ''});
    callout.append(p, studioBtn);
    const lockNotice = new FakeEl('div'); lockNotice.className = 'classes-lock-banner';
    lockNotice.append(new FakeEl('strong'), new FakeEl('p'));
    bodyEl.append(alertEl, details, lockNotice, callout);
    const save = new FakeEl('button', {'data-save': ''});
    const cancel = new FakeEl('button', {'data-cancel': ''});
    form.append(eyebrow, h2, close, bodyEl, save, cancel);
    dialog.append(form);
    return dialog;
  });

  registerTemplate('hierarchy-branch-row-template', () => {
    const row = new FakeEl('div');
    const toggle = new FakeEl('button'); toggle.className = 'accordion-toggle';
    const name = new FakeEl('span'); name.className = 'accordion-name';
    const actions = new FakeEl('div'); actions.className = 'hierarchy-row-actions';
    const meta = new FakeEl('div'); meta.className = 'class-row-metadata';
    row.append(toggle, name, actions, meta);
    return row;
  });

  registerTemplate('hierarchy-content-row-template', () => {
    const group = new FakeEl('div');
    const row = new FakeEl('div');
    const name = new FakeEl('span'); name.className = 'content-outline-name';
    const actions = new FakeEl('div'); actions.className = 'hierarchy-row-actions';
    const btn = new FakeEl('button');
    actions.append(btn);
    const browserActions = new FakeEl('div'); browserActions.className = 'browser-actions';
    const menu = new FakeEl('div'); menu.className = 'row-menu-options';
    browserActions.append(menu);
    row.append(name, actions, browserActions);
    group.append(row);
    return group;
  });

  registerTemplate('node-name-control-template', () => {
    const wrap = new FakeEl('span');
    const title = new FakeEl('button', {'data-title': ''});
    const rename = new FakeEl('button', {'data-rename': ''});
    wrap.append(title, rename);
    return wrap;
  });

  registerTemplate('hierarchy-actions-template', () => {
    const wrap = new FakeEl('div'); wrap.className = 'browser-actions';
    const menu = new FakeEl('div'); menu.className = 'row-menu-options';
    const edit = new FakeEl('button', {'data-edit': ''});
    wrap.append(edit, menu);
    return wrap;
  });

  registerTemplate('hierarchy-students-cell-template', () => {
    const cell = new FakeEl('div'); cell.className = 'class-students-cell';
    return cell;
  });

  registerTemplate('hierarchy-students-empty-template', () => new FakeEl('span'));

  registerTemplate('hierarchy-menu-template', () => {
    const details = new FakeEl('details'); details.className = 'row-menu';
    const summary = new FakeEl('summary');
    const opts = new FakeEl('div'); opts.className = 'row-menu-options';
    details.append(summary, opts);
    return details;
  });

  const doc = {
    body,
    createElement: tag => new FakeEl(tag),
    createTextNode: t => ({nodeType: 3, textContent: String(t)}),
    getElementById: id => templates.get(id) || (String(id).endsWith('-template') ? {
      content: {firstElementChild: {cloneNode: () => new FakeEl('div')}}
    } : null)
  };
  return {doc, FakeEl};
}

test('web/classes-data/views/node-editor.js covers studio authoring callout, read-only, disabled reason, and click launch', () => {
  const {doc} = makeDom();
  const prevDoc = globalThis.document;
  globalThis.document = doc;
  try {
    let launched = 0;
    let disabledReason = 'Save first';

    // 1. Editable lesson with dynamic disabled reason -> enabled -> click launch
    const d1 = openNodeEditor({
      kind: 'lesson',
      mode: 'library',
      item: {id: 'l0', title: 'Lesson 0'},
      canEdit: () => true,
      onDone: async () => true,
      onEditInStudio: () => { launched++; },
      editInStudioDisabledReason: () => disabledReason
    });
    const studioBtn = d1.querySelector('[data-edit-studio]');
    assert.equal(studioBtn.disabled, true);
    assert.equal(studioBtn.title, 'Save first');

    disabledReason = '';
    d1.dispatchEvent({type: 'classes-edit-access-change'});
    assert.equal(studioBtn.disabled, false);
    assert.equal(studioBtn.getAttribute('title'), null);

    studioBtn.onclick();
    assert.equal(launched, 1);

    // 2. Linked lesson view-only callout
    const d2 = openNodeEditor({
      kind: 'lesson',
      mode: 'library',
      item: {id: 'l1', title: 'Linked L1', reuse_mode: 'link', library_id: 'lib1'},
      canEdit: () => true,
      onDone: async () => true,
      onEditInStudio: () => { launched++; }
    });
    assert.equal(d2.querySelector('[data-edit-studio]').textContent, 'View in Studio');
    d2.close();

    // 3. Class node removes ineligible studio callout
    const d3 = openNodeEditor({
      kind: 'class',
      item: {id: 'c1', title: 'Class 1', units: []},
      renameOnly: true,
      canEdit: () => true,
      onDone: async () => true
    });
    assert.equal(d3.querySelector('[data-editor-section="studio-authoring"]'), null);
    d3.close();
  } finally {
    globalThis.document = prevDoc;
  }
});

test('web/classes-data/instructional-tree.js covers disabled name, linked source badge, inherited lock, and disabled content actions', () => {
  const {doc} = makeDom();
  const prevDoc = globalThis.document;
  globalThis.document = doc;
  try {
    const b1 = renderHierarchyBranchRow({
      kind: 'unit',
      node: {id: 'u1', title: 'Unit 1'},
      expanded: false,
      onToggle: () => {},
      onOpen: () => {},
      onRename: () => {},
      enabled: false,
      nameEnabled: false,
      linked: true,
      linkedSource: {kind: 'unit', libraryId: 'lib-u1'}
    });
    assert.equal(b1.dataset.accordionId, 'u1');

    const b2 = renderHierarchyBranchRow({
      kind: 'unit',
      node: {id: 'u2', title: 'Unit 2'},
      expanded: true,
      onToggle: () => {},
      onOpen: () => {},
      onRename: () => {},
      enabled: true,
      inheritedLock: {kind: 'class', libraryId: 'lib-c1'}
    });
    assert.equal(b2.dataset.accordionId, 'u2');

    const c1 = renderHierarchyContentRow({
      item: {id: 'l1', title: 'Lesson 1', type: 'lesson'},
      kind: 'lesson',
      onOpen: () => {},
      onRename: () => {},
      enabled: false,
      linked: true,
      linkedSource: {kind: 'lesson', libraryId: 'lib-l1'},
      allowWithoutLifecycle: true
    });
    assert.ok(c1);

    const c2 = renderHierarchyContentRow({
      item: {id: 'l2', title: 'Lesson 2', type: 'lesson'},
      kind: 'lesson',
      onOpen: () => {},
      onRename: () => {},
      enabled: true,
      inheritedLock: {kind: 'unit', libraryId: 'lib-u1'},
      allowWithoutLifecycle: true
    });
    assert.ok(c2);
  } finally {
    globalThis.document = prevDoc;
  }
});
