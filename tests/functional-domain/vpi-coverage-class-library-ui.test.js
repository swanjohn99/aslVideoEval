import test from 'node:test';
import assert from 'node:assert/strict';
import {mountClassLibrary} from '../../web/class-library-ui.js';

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
      this.hidden = false;
      this.title = '';
      this.href = '';
      this.placeholder = '';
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
    get childElementCount() { return this.children.length; }
    get firstElementChild() { return this.children[0] || null; }
    get childNodes() { return this.children; }
    setAttribute(k, v) { this.attrs.set(k, String(v)); }
    getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
    hasAttribute(k) { return this.attrs.has(k); }
    removeAttribute(k) { this.attrs.delete(k); }
    append(...ns) { for (const n of ns) if (n && typeof n === 'object') { n.parentElement = this; this.children.push(n); } }
    prepend(...ns) { for (let i = ns.length - 1; i >= 0; i--) { const n = ns[i]; if (n && typeof n === 'object') { n.parentElement = this; this.children.unshift(n); } } }
    after(...ns) {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      for (const n of ns) if (n && typeof n === 'object') { n.parentElement = this.parentElement; this.parentElement.children.splice(idx + 1, 0, n); }
    }
    replaceChildren(...ns) { this.children.length = 0; this.append(...ns); }
    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }
    addEventListener(t, fn) { if (!this.listeners.has(t)) this.listeners.set(t, []); this.listeners.get(t).push(fn); }
    removeEventListener(t, fn) { const l = this.listeners.get(t); if (l) this.listeners.set(t, l.filter(f => f !== fn)); }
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
    focus() {}
    close() {}
  }

  const templates = new Map();
  const reg = (id, build) => templates.set(id, {content: {firstElementChild: {cloneNode: () => build()}}});

  reg('class-library-browser-template', () => {
    const page = new FakeEl('div');
    const h = new FakeEl('h1', {'data-heading': ''});
    const search = new FakeEl('input', {'data-search': ''});
    const status = new FakeEl('div', {'data-status': ''});
    const entries = new FakeEl('div', {'data-entries': ''});
    const refresh = new FakeEl('button', {'data-refresh': ''});
    const close = new FakeEl('button', {'data-close': ''});
    const pickerNote = new FakeEl('p', {'data-picker-note': ''});
    const managerNote = new FakeEl('p', {'data-manager-note': ''});
    const filters = new FakeEl('div', {'data-library-filters': ''});
    const exp = new FakeEl('button', {'data-library-export': ''});
    const imp = new FakeEl('button', {'data-library-import': ''});
    const impFile = new FakeEl('input', {'data-library-import-file': ''});
    page.append(h, pickerNote, managerNote, search, filters, refresh, close, exp, imp, impFile, status, entries);
    return page;
  });

  reg('library-picker-layout-template', () => {
    const wrap = new FakeEl('div');
    for (const attr of ['data-picker-header', 'data-picker-heading', 'data-picker-manage', 'data-picker-close',
      'data-picker-browse', 'data-picker-toolbar', 'data-picker-filters', 'data-picker-status',
      'data-picker-list', 'data-picker-preview', 'data-picker-back', 'data-picker-preview-title', 'data-picker-preview-body']) {
      wrap.append(new FakeEl('div', {[attr]: ''}));
    }
    return wrap;
  });

  reg('library-picker-row-template', () => {
    const row = new FakeEl('div');
    const title = new FakeEl('span', {'data-title': ''});
    const meta = new FakeEl('span', {'data-meta': ''});
    const preview = new FakeEl('button', {'data-preview': ''});
    const choose = new FakeEl('button', {'data-choose': ''});
    const link = new FakeEl('button', {'data-link': ''});
    const copy = new FakeEl('button', {'data-copy': ''});
    row.append(title, meta, preview, choose, link, copy);
    return row;
  });

  const body = new FakeEl('body');
  const doc = {
    body,
    createElement: tag => new FakeEl(tag),
    createElementNS: (_ns, tag) => new FakeEl(tag),
    createTextNode: t => ({nodeType: 3, textContent: String(t)}),
    getElementById: id => templates.get(id) || null
  };
  return {doc, FakeEl};
}

test('web/class-library-ui.js covers picker preview for class outline, empty class, lesson instructions/markers, and empty lesson', async () => {
  const {doc, FakeEl} = makeDom();
  const prevDoc = globalThis.document;
  globalThis.document = doc;
  try {
    const classEntries = [
      {
        id: 'c1',
        library_type: 'class',
        title: 'ASL 101 Template',
        tags: ['Core'],
        favorite: true,
        units: [{
          id: 'u1',
          title: 'Unit 1',
          items: [
            {id: 'l1', type: 'lesson', title: 'Lesson 1', library_id: 'lib-l1'},
            {id: 'a1', type: 'assignment', title: 'Assign 1'}
          ]
        }]
      },
      {
        id: 'c2',
        library_type: 'class',
        title: 'Empty Class',
        tags: [],
        favorite: false,
        units: []
      }
    ];
    const makeWorkspace = list => ({
      isReadOnly: () => false,
      refresh: async () => list,
      list: async () => list,
      records: async () => [],
      watchUpdates: () => () => {}
    });

    // 1. Class picker + preview both populated and empty class outlines
    const host1 = new FakeEl('dialog');
    const ctl1 = mountClassLibrary(host1, {type: 'class', workspace: makeWorkspace(classEntries), onChoose: () => {}});
    await new Promise(r => setTimeout(r, 15));
    const prevBtns1 = host1.querySelectorAll('button').filter(b => /preview/i.test(b.textContent) || /preview/i.test(b.getAttribute('aria-label') || ''));
    assert.ok(prevBtns1.length >= 2, `found ${prevBtns1.length} preview buttons`);
    prevBtns1[0].onclick?.();
    prevBtns1[1].onclick?.();
    ctl1.close?.();

    // 2. Lesson picker + preview with text, video, timed markers, and empty lesson
    const lessonEntries = [
      {
        id: 'l-rich',
        library_type: 'lesson',
        title: 'Rich Lesson',
        tags: ['Intro'],
        favorite: false,
        comments: [{
          id: 'cm1',
          purpose: 'instruction',
          content: {
            richText: [{type: 'p', children: [{type: 'text', text: 'Watch carefully'}]}],
            videos: [{instanceId: 'v1', assetId: 'a1', title: 'Demo clip'}]
          }
        }],
        annotations: [{
          id: 'an1',
          purpose: 'timedInstruction',
          timestampMs: 65000,
          content: {richText: [{type: 'p', children: [{type: 'text', text: 'Look at handshape'}]}], videos: []}
        }]
      },
      {
        id: 'l-empty',
        library_type: 'lesson',
        title: 'Empty Lesson',
        tags: [],
        favorite: false,
        comments: [],
        annotations: []
      }
    ];
    const host2 = new FakeEl('dialog');
    const ctl2 = mountClassLibrary(host2, {type: 'lesson', workspace: makeWorkspace(lessonEntries), onChoose: () => {}});
    await new Promise(r => setTimeout(r, 15));
    const prevBtns2 = host2.querySelectorAll('button').filter(b => /preview/i.test(b.textContent) || /preview/i.test(b.getAttribute('aria-label') || ''));
    assert.ok(prevBtns2.length >= 2, `found ${prevBtns2.length} preview buttons`);
    prevBtns2[0].onclick?.();
    prevBtns2[1].onclick?.();
    ctl2.close?.();
  } finally {
    globalThis.document = prevDoc;
  }
});
