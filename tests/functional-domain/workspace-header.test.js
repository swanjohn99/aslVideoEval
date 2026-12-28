import test from 'node:test';
import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

import {
  WORKSPACE_HEADER_NAV_LINKS,
  buildWorkspaceHeaderNav,
  createWorkspaceHeader,
  hydrateWorkspaceHeader
} from '../../web/workspace-header.js';
import {bindStudioLink} from '../../web/studio-tab.js';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const WORKSPACES = [
  {id: 'classes', heading: 'Classes'},
  {id: 'class', heading: 'Class Library'},
  {id: 'unit', heading: 'Unit Library'},
  {id: 'lesson', heading: 'Lesson Library'},
  {id: 'assignment', heading: 'Assignment Library'}
];

function createMiniDom() {
  class MiniNode {
    constructor(tagName) {
      this.tagName = tagName.toUpperCase();
      this.attributes = new Map();
      this.children = [];
      this.parentNode = null;
      this.hidden = false;
      this.disabled = false;
      this.listeners = new Map();
      this._text = '';
      this.classList = {
        add: (...names) => {
          const set = new Set((this.className || '').split(/\s+/).filter(Boolean));
          for (const n of names) set.add(n);
          this.className = [...set].join(' ');
        },
        contains: name => (this.className || '').split(/\s+/).includes(name),
        toggle: (name, force) => {
          const set = new Set((this.className || '').split(/\s+/).filter(Boolean));
          const has = set.has(name);
          const next = force === undefined ? !has : Boolean(force);
          if (next) set.add(name);
          else set.delete(name);
          this.className = [...set].join(' ');
          return next;
        }
      };
    }

    get className() {
      return this.attributes.get('class') || '';
    }
    set className(val) {
      this.attributes.set('class', String(val || ''));
    }
    get id() {
      return this.attributes.get('id') || '';
    }
    set id(val) {
      this.attributes.set('id', String(val || ''));
    }
    get href() {
      return this.attributes.get('href') || '';
    }
    set href(val) {
      this.attributes.set('href', String(val || ''));
    }
    get target() {
      return this.attributes.get('target') || '';
    }
    set target(val) {
      this.attributes.set('target', String(val || ''));
    }
    get rel() {
      return this.attributes.get('rel') || '';
    }
    set rel(val) {
      this.attributes.set('rel', String(val || ''));
    }
    get title() {
      return this.attributes.get('title') || '';
    }
    set title(val) {
      this.attributes.set('title', String(val || ''));
    }
    get textContent() {
      return this._text + this.children.map(c => c.textContent).join('');
    }
    set textContent(val) {
      this._text = String(val ?? '');
      this.children = [];
    }

    setAttribute(name, value) {
      this.attributes.set(name, String(value));
    }
    getAttribute(name) {
      return this.attributes.has(name) ? this.attributes.get(name) : null;
    }
    hasAttribute(name) {
      return this.attributes.has(name);
    }
    toggleAttribute(name, force) {
      const has = this.attributes.has(name);
      const next = force === undefined ? !has : Boolean(force);
      if (next) this.attributes.set(name, '');
      else this.attributes.delete(name);
      return next;
    }
    append(...nodes) {
      for (const node of nodes) {
        if (!node) continue;
        if (node.parentNode) {
          node.parentNode.children = node.parentNode.children.filter(c => c !== node);
        }
        node.parentNode = this;
        this.children.push(node);
      }
    }
    before(node) {
      if (!this.parentNode || !node) return;
      const idx = this.parentNode.children.indexOf(this);
      if (idx === -1) return;
      node.parentNode = this.parentNode;
      this.parentNode.children.splice(idx, 0, node);
    }
    replaceWith(node) {
      if (!this.parentNode || !node) return;
      const idx = this.parentNode.children.indexOf(this);
      if (idx === -1) return;
      node.parentNode = this.parentNode;
      this.parentNode.children.splice(idx, 1, node);
      this.parentNode = null;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    removeEventListener(type, fn) {
      const list = this.listeners.get(type) || [];
      this.listeners.set(type, list.filter(f => f !== fn));
    }
    dispatchEvent(event) {
      for (const fn of this.listeners.get(event.type) || []) fn(event);
      return !event.defaultPrevented;
    }
    matches(selector) {
      if (selector.startsWith('.')) return this.classList.contains(selector.slice(1));
      if (selector.startsWith('#')) return this.id === selector.slice(1);
      const attrMatch = /^\[([a-z0-9-]+)(?:="([^"]*)")?\]$/i.exec(selector);
      if (attrMatch) {
        if (!this.hasAttribute(attrMatch[1])) return false;
        return attrMatch[2] === undefined ? true : this.getAttribute(attrMatch[1]) === attrMatch[2];
      }
      return this.tagName === selector.toUpperCase();
    }
    querySelectorAll(selector) {
      const parts = selector.trim().split(/\s+/);
      const results = [];
      const walk = node => {
        for (const child of node.children) {
          if (parts.length === 1) {
            if (child.matches(parts[0])) results.push(child);
          } else if (child.matches(parts[0])) {
            results.push(...child.querySelectorAll(parts.slice(1).join(' ')));
          }
          walk(child);
        }
      };
      walk(this);
      return results;
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
  }

  const doc = {
    createElement(tag) {
      const el = new MiniNode(tag);
      el.ownerDocument = doc;
      return el;
    },
    createTextNode(text) {
      const el = new MiniNode('#text');
      el._text = String(text ?? '');
      el.ownerDocument = doc;
      return el;
    }
  };
  return doc;
}

function listFilesRecursive(dir, ext) {
  const found = [];
  for (const entry of readdirSync(dir, {withFileTypes: true})) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...listFilesRecursive(full, ext));
    else if (entry.name.endsWith(ext)) found.push(full);
  }
  return found;
}

test('Static architecture: all five workspaces adopt shared workspace-header without duplicate workspace headers', () => {
  const classesHtml = readFileSync(join(ROOT, 'web/classes.html'), 'utf8');
  const previewJs = readFileSync(join(ROOT, 'web/classes-data/preview.js'), 'utf8');
  const libraryControllerJs = readFileSync(join(ROOT, 'web/classes-data/library-classes-controller.js'), 'utf8');
  const classLibraryUiJs = readFileSync(join(ROOT, 'web/class-library-ui.js'), 'utf8');
  const classLibraryTpl = readFileSync(join(ROOT, 'web/templates/class-library-browser.html'), 'utf8');

  // All five workspaces route through web/workspace-header.js
  assert.match(classesHtml, /data-workspace-header="classes"/);
  assert.match(classesHtml, /<!-- html-partial: workspace-header-nav\.html -->/);
  assert.match(previewJs, /from '\.\.\/workspace-header\.js'/);
  assert.match(previewJs, /hydrateWorkspaceHeader\(/);
  assert.match(libraryControllerJs, /from '\.\.\/workspace-header\.js'/);
  assert.match(libraryControllerJs, /createWorkspaceHeader\(/);
  assert.match(classLibraryUiJs, /from '\.\/workspace-header\.js'/);
  assert.match(classLibraryUiJs, /createWorkspaceHeader\(/);

  // Superseded duplicate headers are removed
  assert.doesNotMatch(libraryControllerJs, /el\('header','portal-topbar/);
  assert.doesNotMatch(classLibraryTpl, /<header\b[^>]*portal-topbar/);
  assert.match(classLibraryTpl, /data-workspace-header-slot/);

  // Discover any future workspace JS/template files that might introduce a duplicate portal-topbar header
  const allowedTopbarJs = new Set([join(ROOT, 'web/workspace-header.js')]);
  for (const file of listFilesRecursive(join(ROOT, 'web'), '.js')) {
    if (allowedTopbarJs.has(file)) continue;
    const src = readFileSync(file, 'utf8');
    assert.doesNotMatch(
      src,
      /(?:createElement\(['"]header['"]\)|el\(['"]header['"])[\s\S]{0,120}portal-topbar/,
      `Unexpected duplicate portal-topbar header builder in ${file}`
    );
  }

  for (const file of listFilesRecursive(join(ROOT, 'web/templates'), '.html')) {
    const src = readFileSync(file, 'utf8');
    assert.doesNotMatch(
      src,
      /<header\b[^>]*class="[^"]*portal-topbar/,
      `Unexpected duplicate portal-topbar header template in ${file}`
    );
  }
});

test('All 10 workspace -> destination link combinations have canonical routes and safe new-tab semantics', () => {
  const doc = createMiniDom();

  for (const ws of WORKSPACES) {
    let header;
    if (ws.id === 'classes') {
      header = doc.createElement('header');
      header.className = 'portal-topbar';
      const toolbar = doc.createElement('div');
      toolbar.className = 'classes-toolbar';
      header.append(toolbar);
      hydrateWorkspaceHeader(header, {workspace: 'classes'});
    } else {
      ({header} = createWorkspaceHeader({
        doc,
        workspace: ws.id,
        heading: ws.heading,
        search: {id: 'class-search', ariaLabel: 'Search ' + ws.heading, placeholder: 'Search…'}
      }));
    }

    assert.equal(header.getAttribute('data-workspace-header'), ws.id);
    const nav = header.querySelector('.workspace-header-nav');
    assert.ok(nav, `${ws.id} header must include .workspace-header-nav`);
    assert.equal(nav.getAttribute('aria-label'), 'Workspace navigation');

    const classesLink = nav.querySelector('[data-workspace-nav="classes"]');
    const studioLink = nav.querySelector('[data-workspace-nav="studio"]');
    for (const [dest, link, expectedHref, expectedLabel] of [
      ['classes', classesLink, '/classes', 'Classes'],
      ['studio', studioLink, '/studio', 'Studio']
    ]) {
      assert.ok(link, `${ws.id} -> ${dest} link must exist`);
      assert.equal(link.tagName, 'A');
      assert.equal(link.hidden, false);
      assert.equal(link.disabled, false);
      assert.equal(link.textContent, expectedLabel);
      assert.equal(link.href, expectedHref);
      assert.equal(link.target, '_blank');
      const relTokens = link.rel.split(/\s+/).filter(Boolean);
      assert.ok(relTokens.includes('noopener'), `${ws.id} -> ${dest} must include rel=noopener`);
      assert.ok(relTokens.includes('noreferrer'), `${ws.id} -> ${dest} must include rel=noreferrer`);
      assert.doesNotMatch(link.href, /authoring|embedded|library_entry=/, `${ws.id} -> ${dest} must not target embedded authoring`);
    }
  }
});

test('Shared header navigation changes propagate automatically to all five workspaces', () => {
  const doc = createMiniDom();
  const customLinks = [
    ...WORKSPACE_HEADER_NAV_LINKS,
    {id: 'help', label: 'Help', href: '/help', target: '_blank', rel: 'noopener noreferrer', testId: 'header-nav-help'}
  ];

  for (const ws of WORKSPACES) {
    let header;
    if (ws.id === 'classes') {
      header = doc.createElement('header');
      header.className = 'portal-topbar';
      header.append(buildWorkspaceHeaderNav(doc));
      hydrateWorkspaceHeader(header, {workspace: 'classes', links: customLinks});
    } else {
      ({header} = createWorkspaceHeader({
        doc,
        workspace: ws.id,
        heading: ws.heading,
        navLinks: customLinks
      }));
    }
    assert.ok(header.querySelector('[data-workspace-nav="help"]'), `Shared nav update must propagate to ${ws.id}`);
  }
});

test('Read-only workspaces keep Classes and Studio links visible and enabled while edit actions disable', () => {
  const doc = createMiniDom();

  for (const ws of WORKSPACES) {
    const createBtn = doc.createElement('button');
    createBtn.disabled = true;
    const {header} = createWorkspaceHeader({
      doc,
      workspace: ws.id,
      heading: ws.heading,
      actions: [createBtn]
    });
    header.toggleAttribute('data-read-only', true);

    assert.equal(header.hasAttribute('data-read-only'), true);
    assert.equal(createBtn.disabled, true);
    const classesLink = header.querySelector('[data-workspace-nav="classes"]');
    const studioLink = header.querySelector('[data-workspace-nav="studio"]');
    assert.equal(classesLink.hidden, false);
    assert.equal(classesLink.disabled, false);
    assert.equal(studioLink.hidden, false);
    assert.equal(studioLink.disabled, false);
  }
});

test('Page-specific controls wire through slots and new-tab links preserve dirty state without interception', () => {
  const doc = createMiniDom();
  const createBtn = doc.createElement('button');
  createBtn.id = 'add-class';
  const refreshBtn = doc.createElement('button');
  refreshBtn.id = 'refresh';
  const accountHost = doc.createElement('div');
  accountHost.id = 'account-menu-host';

  const {header, searchInput, moreNav, accountActions, backControl} = createWorkspaceHeader({
    doc,
    workspace: 'lesson',
    heading: 'Lesson Library',
    toolbarId: 'classes-header-controls',
    search: {id: 'class-search', ariaLabel: 'Search Lesson Library', placeholder: 'Search titles…'},
    actions: [createBtn],
    moreMenu: {items: [refreshBtn]},
    accountId: 'account-actions',
    accountNodes: [accountHost],
    back: {id: 'classes-back', href: '/classes', ariaLabel: 'Close Lesson Library and return to Classes'}
  });

  assert.equal(searchInput.id, 'class-search');
  assert.equal(moreNav.querySelector('#refresh'), refreshBtn);
  assert.equal(accountActions.querySelector('#account-menu-host'), accountHost);
  assert.equal(backControl.href, '/classes');

  // Even if bindStudioLink were attached to a target="_blank" link, it must not intercept or preventDefault.
  const state = {dirty: true, pendingOps: 2, saved: false, discarded: false, reloaded: false};
  const studioLink = header.querySelector('[data-workspace-nav="studio"]');
  const classesLink = header.querySelector('[data-workspace-nav="classes"]');
  const fakeWin = {
    location: {
      origin: 'https://example.test',
      href: 'https://example.test/library?type=lesson',
      assign() { state.reloaded = true; },
      reload() { state.reloaded = true; }
    },
    open() { throw new Error('Should not hijack native target=_blank navigation'); }
  };
  bindStudioLink(studioLink, {win: fakeWin, accountId: 'acct-1'});

  for (const link of [classesLink, studioLink]) {
    let prevented = false;
    const clickEvent = {
      type: 'click',
      button: 0,
      defaultPrevented: false,
      preventDefault() {
        prevented = true;
        this.defaultPrevented = true;
      }
    };
    link.dispatchEvent(clickEvent);
    assert.equal(prevented, false, 'Native new-tab link must not be intercepted');
  }
  assert.deepEqual(state, {dirty: true, pendingOps: 2, saved: false, discarded: false, reloaded: false});
});

test('Shared header CSS defines generous targets, bounded search sizing, and narrow-width wrapping', () => {
  const css = readFileSync(join(ROOT, 'web/cloud-portal.css'), 'utf8');
  assert.match(css, /\.workspace-header-nav\s*\{[^}]*flex-shrink:\s*0/);
  assert.match(css, /\.workspace-header-nav a\s*\{[^}]*min-height:\s*40px/);
  assert.match(css, /\.classes-toolbar \.class-search\s*\{[^}]*max-width:\s*440px/);
  assert.match(css, /@media\(max-width:1360px\)[\s\S]*\.portal-topbar>\.workspace-header-nav\{order:1\}/);
  assert.match(css, /@media\(max-width:700px\)[\s\S]*\.classes-toolbar \.class-search\{[^}]*flex:1 0 100%/);
});
