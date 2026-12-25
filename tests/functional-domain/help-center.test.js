import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {
  compileHelpDocument,
  escapeHtml,
  filterHelpArticles,
  findHelpSection,
  helpUrl,
  normalizeHelpRole,
  parseHelpLocation,
  parseMarkdownArticle,
  renderInlineMarkdown,
  renderMarkdownBlocks,
  safeHref,
  slugifyHeading
} from '../../shared/help-center.js';
import {buildHelpContent} from '../../scripts/build-help.mjs';
import {initHelpPage, registerHelpOfflineWorker} from '../../web/help.js';
import {
  HELP_CACHE_ASSETS,
  HELP_CACHE_NAME,
  bindHelpServiceWorker,
  cleanOldHelpCaches,
  handleHelpFetch,
  installHelpCache
} from '../../web/help-offline-sw.js';
import {mountAccountMenu} from '../../web/account-menu.js';

function createMiniDom() {
  const byId = new Map();
  const listeners = new Map();

  function makeElement(tag) {
    const elListeners = new Map();
    const el = {
      tagName: tag.toUpperCase(),
      id: '',
      className: '',
      textContent: '',
      innerHTML: '',
      value: '',
      href: '',
      type: '',
      hidden: false,
      disabled: false,
      open: false,
      tabIndex: 0,
      dataset: {},
      attributes: new Map(),
      children: [],
      classList: {
        add() {},
        toggle() {}
      },
      setAttribute(name, val) {
        this.attributes.set(name, String(val));
      },
      getAttribute(name) {
        return this.attributes.get(name) ?? null;
      },
      append(...nodes) {
        for (const node of nodes) {
          this.children.push(node);
          if (node?.id) byId.set(node.id, node);
        }
      },
      replaceChildren(...nodes) {
        this.children = [];
        this.append(...nodes);
      },
      contains(target) {
        if (target === this) return true;
        return this.children.some(child => typeof child?.contains === 'function' && child.contains(target));
      },
      addEventListener(event, fn) {
        if (!elListeners.has(event)) elListeners.set(event, []);
        elListeners.get(event).push(fn);
      },
      removeEventListener(event, fn) {
        const list = elListeners.get(event) || [];
        elListeners.set(event, list.filter(item => item !== fn));
      },
      dispatch(event, payload = {}) {
        for (const fn of elListeners.get(event) || []) {
          fn({preventDefault() {}, stopPropagation() {}, target: this, ...payload});
        }
      },
      scrollIntoView() {
        this.scrolled = true;
      },
      focus() {
        this.focused = true;
      }
    };
    return el;
  }

  const head = makeElement('head');
  const doc = {
    head,
    defaultView: null,
    createElement(tag) {
      return makeElement(tag);
    },
    getElementById(id) {
      return byId.get(id) || null;
    },
    querySelector(selector) {
      if (selector === 'link[data-clipresponse-account-menu]') return null;
      return null;
    },
    querySelectorAll(selector) {
      if (selector === '[data-help-role]') return doc.roleButtons || [];
      return [];
    },
    addEventListener(event, fn) {
      if (!listeners.has(event)) listeners.set(event, []);
      listeners.get(event).push(fn);
    },
    removeEventListener(event, fn) {
      const list = listeners.get(event) || [];
      listeners.set(event, list.filter(item => item !== fn));
    },
    dispatch(event, payload = {}) {
      for (const fn of listeners.get(event) || []) {
        fn({preventDefault() {}, stopPropagation() {}, ...payload});
      }
    },
    registerId(id, el) {
      el.id = id;
      byId.set(id, el);
      return el;
    }
  };
  return {doc, makeElement};
}

test('Markdown rendering sanitizes HTML and unsafe URLs while preserving structure', () => {
  assert.equal(slugifyHeading('  Pending Uploads! '), 'pending-uploads');
  assert.equal(slugifyHeading('***'), 'section');
  assert.equal(escapeHtml('<script>"a" & \'b\'</script>'), '&lt;script&gt;&quot;a&quot; &amp; &#39;b&#39;&lt;/script&gt;');
  assert.equal(safeHref('javascript:alert(1)'), null);
  assert.equal(safeHref('data:text/html,hi'), null);
  assert.equal(safeHref('not a url'), null);
  assert.equal(safeHref(''), null);
  assert.equal(safeHref('/help#working-offline'), '/help#working-offline');
  assert.equal(safeHref('https://example.com/docs'), 'https://example.com/docs');

  const inline = renderInlineMarkdown('Use **bold**, *italic*, `code`, [safe](https://example.com), and [bad](javascript:alert(1)) <img src=x>');
  assert.match(inline, /<strong>bold<\/strong>/);
  assert.match(inline, /<em>italic<\/em>/);
  assert.match(inline, /<code>code<\/code>/);
  assert.match(inline, /<a href="https:\/\/example\.com\/" target="_blank" rel="noopener noreferrer">safe<\/a>/);
  assert.doesNotMatch(inline, /javascript:/);
  assert.doesNotMatch(inline, /<img/);

  const blocks = renderMarkdownBlocks('### Sub\n\nIntro line\n\n- One\n- Two\n\n1. First\n2. Second');
  assert.match(blocks, /<h3>Sub<\/h3>/);
  assert.match(blocks, /<p>Intro line<\/p>/);
  assert.match(blocks, /<ul><li>One<\/li><li>Two<\/li><\/ul>/);
  assert.match(blocks, /<ol><li>First<\/li><li>Second<\/li><\/ol>/);
});

test('Article compilation handles roles, duplicate headings, placeholders, search, and URLs', () => {
  const doc = compileHelpDocument([
    {
      name: 'empty.md',
      content: '---\nid: placeholder\ntitle: Empty\n---\n'
    },
    {
      name: 'plain.md',
      content: 'Just an intro paragraph without headings.'
    },
    {
      name: 'teacher-only.md',
      content: '---\nid: teacher-guide\ntitle: Teacher Guide\nroles: teacher\norder: 1\n---\n## Steps {#steps}\nDo this.\n\n## Steps\nMore details.\n\n## Empty Section\n'
    }
  ]);

  assert.equal(doc.articles.length, 2);
  assert.equal(doc.articles[0].id, 'teacher-guide');
  assert.deepEqual(doc.articles[0].sections.map(s => s.id), ['steps', 'steps-2']);
  assert.equal(doc.articles[1].id, 'plain');
  assert.equal(doc.articles[1].sections[0].id, 'overview');

  assert.throws(() => compileHelpDocument([
    {name: 'a.md', content: '---\nid: dup\ntitle: A\n---\n## One\nText'},
    {name: 'b.md', content: '---\nid: dup\ntitle: B\n---\n## Two\nText'}
  ]), /Duplicate help article id/);

  assert.equal(normalizeHelpRole('TEACHER'), 'teacher');
  assert.equal(normalizeHelpRole('unknown'), 'all');
  assert.equal(filterHelpArticles(doc, {role: 'student'}).length, 1);
  assert.equal(filterHelpArticles(doc, {role: 'teacher', query: 'details'}).length, 1);
  assert.equal(filterHelpArticles(doc, {role: 'all', query: 'nonexistent'}).length, 0);

  assert.equal(findHelpSection(doc, 'teacher-guide', 'steps-2').section?.id, 'steps-2');
  assert.equal(findHelpSection(doc, 'teacher-guide').section?.id, 'steps');
  assert.equal(findHelpSection(doc, 'missing').article, null);

  assert.equal(helpUrl({article: 'working-offline', section: 'pending-uploads', role: 'student'}), '/help?role=student#working-offline--pending-uploads');
  assert.equal(helpUrl({article: 'working-offline'}), '/help#working-offline');
  assert.equal(helpUrl(), '/help');

  assert.deepEqual(parseHelpLocation('?role=teacher', '#working-offline--pending-uploads'), {
    role: 'teacher',
    articleId: 'working-offline',
    sectionId: 'pending-uploads'
  });
  assert.deepEqual(parseHelpLocation('', ''), {role: 'all', articleId: '', sectionId: ''});
  assert.equal(parseMarkdownArticle('---\ntitle: Fallback\n---\n## One\nBody', 'fallback-id').id, 'fallback-id');
});

test('Bundled web/help-content.json is up to date and includes all 15 help articles', async () => {
  const compiled = await buildHelpContent({check: true});
  const stored = JSON.parse(await readFile(new URL('../../web/help-content.json', import.meta.url), 'utf8'));
  assert.equal(stored.articles.length, 15);
  assert.equal(compiled.articles.length, 15);
  const offline = findHelpSection(stored, 'working-offline', 'pending-uploads');
  assert.ok(offline.article);
  assert.ok(offline.section);
  assert.deepEqual(offline.article.roles, ['teacher', 'student']);
  for (const article of stored.articles) {
    assert.ok(article.sections.length > 0, 'Every article must have content: ' + article.id);
  }
});

test('initHelpPage handles navigation, role filter, search, hashchange, close, and fetch failure', async () => {
  const {doc, makeElement} = createMiniDom();
  const nav = doc.registerId('help-nav', makeElement('nav'));
  const search = doc.registerId('help-search', makeElement('input'));
  const title = doc.registerId('help-article-title', makeElement('h2'));
  const summary = doc.registerId('help-article-summary', makeElement('p'));
  const roles = doc.registerId('help-article-roles', makeElement('p'));
  const toc = doc.registerId('help-section-toc', makeElement('nav'));
  const body = doc.registerId('help-article-body', makeElement('div'));
  const status = doc.registerId('help-status', makeElement('p'));
  const close = doc.registerId('help-close', makeElement('button'));

  const allBtn = makeElement('button'); allBtn.dataset.helpRole = 'all';
  const teacherBtn = makeElement('button'); teacherBtn.dataset.helpRole = 'teacher';
  const studentBtn = makeElement('button'); studentBtn.dataset.helpRole = 'student';
  doc.roleButtons = [allBtn, teacherBtn, studentBtn];

  const winListeners = new Map();
  let replacedUrl = '';
  const win = {
    location: {search: '?role=teacher', hash: '#working-offline--pending-uploads'},
    closed: false,
    history: {replaceState(_, __, url) { replacedUrl = url; }},
    close() { this.closed = false; },
    addEventListener(ev, fn) { winListeners.set(ev, fn); }
  };

  const data = JSON.parse(await readFile(new URL('../../web/help-content.json', import.meta.url), 'utf8'));
  const controller = await initHelpPage({doc, win, data});
  assert.equal(controller.getState().activeArticleId, 'working-offline');
  assert.match(title.textContent, /Working offline/);
  assert.ok(summary.textContent.length > 0);
  assert.match(roles.textContent, /Teachers & Students/);
  assert.equal(toc.hidden, false);
  assert.ok(body.children.length > 1);

  // Click TOC link and nav button
  toc.children[0].dispatch('click');
  assert.match(replacedUrl, /#working-offline--/);
  nav.children[1].dispatch('click');
  assert.notEqual(controller.getState().activeArticleId, 'working-offline');

  // Switch role and search to empty state
  studentBtn.dispatch('click');
  assert.equal(controller.getState().activeRole, 'student');
  search.value = 'zzzz-no-match';
  search.dispatch('input');
  assert.equal(title.textContent, 'No matching help articles');
  search.value = '';
  search.dispatch('input');

  // hashchange and close/Escape
  win.location.hash = '#working-offline--sync-recovery';
  winListeners.get('hashchange')();
  assert.equal(controller.getState().activeSectionId, 'sync-recovery');

  close.dispatch('click');
  assert.equal(status.hidden, false);
  assert.match(status.textContent, /Close this browser tab/);
  doc.dispatch('keydown', {key: 'Escape'});

  // Fetch failure fallback
  await initHelpPage({doc, win, fetcher: async () => ({ok: false, status: 503})});
  assert.equal(title.textContent, 'Help content is not available');
  assert.equal(await registerHelpOfflineWorker({}), null);
  let registered = null;
  await registerHelpOfflineWorker({
    serviceWorker: {
      register(script, opts) { registered = {script, opts}; return Promise.resolve('ok'); }
    }
  });
  assert.equal(registered.script, '/help-offline-sw.js');
  assert.equal(registered.opts.scope, '/help');
});

test('Help offline service worker caches assets, cleans old versions, and serves cache-first', async () => {
  const store = new Map();
  const cachesApi = {
    async open(name) {
      if (!store.has(name)) store.set(name, new Map());
      const bucket = store.get(name);
      return {
        async addAll(urls) { for (const u of urls) bucket.set(u, {url: u, ok: true}); },
        async match(key) { return bucket.get(key) || undefined; },
        async put(key, val) { bucket.set(key, val); }
      };
    },
    async keys() { return [...store.keys()]; },
    async delete(key) { store.delete(key); }
  };
  store.set('clipresponse-help-v0', new Map());
  store.set('clipresponse-classes2-shell-abc', new Map());

  await installHelpCache(cachesApi);
  assert.equal(store.get(HELP_CACHE_NAME).size, HELP_CACHE_ASSETS.length);

  await cleanOldHelpCaches(cachesApi);
  assert.equal(store.has('clipresponse-help-v0'), false);
  assert.equal(store.has('clipresponse-classes2-shell-abc'), true);

  const hit = await handleHelpFetch(
    {url: 'https://example.com/help?role=student', method: 'GET'},
    {cachesApi, fetcher: async () => { throw Error('offline'); }}
  );
  assert.equal(hit.url, '/help');

  store.get(HELP_CACHE_NAME).delete('/help-content.json');
  const miss = await handleHelpFetch(
    {url: 'https://example.com/help-content.json', method: 'GET'},
    {cachesApi, fetcher: async () => ({ok: true, body: 'json', clone() { return {ok: true, body: 'json'}; }})}
  );
  assert.equal(miss.body, 'json');
  assert.equal(store.get(HELP_CACHE_NAME).get('/help-content.json').body, 'json');

  bindHelpServiceWorker(null);
  const handlers = new Map();
  let skipped = false;
  let claimed = false;
  bindHelpServiceWorker({
    addEventListener(name, fn) { handlers.set(name, fn); },
    skipWaiting() { skipped = true; },
    clients: {claim() { claimed = true; }}
  }, {cachesApi, fetcher: async () => ({ok: true})});
  const waited = [];
  handlers.get('install')({waitUntil(p) { waited.push(p); }});
  handlers.get('activate')({waitUntil(p) { waited.push(p); }});
  await Promise.all(waited);
  assert.equal(skipped, true);
  assert.equal(claimed, true);
  let responded = null;
  handlers.get('fetch')({request: {method: 'POST', url: 'https://example.com/help'}, respondWith(p) { responded = p; }});
  assert.equal(responded, null);
  handlers.get('fetch')({request: {method: 'GET', url: 'https://example.com/help'}, respondWith(p) { responded = p; }});
  assert.equal((await responded).url, '/help');
});

test('mountAccountMenu renders Help & Documentation for both roles and registers /help SW', () => {
  const {doc, makeElement} = createMiniDom();
  const opened = [];
  let swArgs = null;
  doc.defaultView = {
    open(url, target, features) { opened.push({url, target, features}); },
    navigator: {
      serviceWorker: {
        register(script, opts) { swArgs = {script, opts}; return Promise.resolve(); }
      }
    }
  };
  const host = makeElement('div');
  host.ownerDocument = doc;
  const menu = mountAccountMenu(host);
  assert.equal(swArgs.script, '/help-offline-sw.js');
  assert.equal(swArgs.opts.scope, '/help');

  const panel = host.children[0].children[1];
  const helpBtn = panel.children.find(child => child.dataset?.testid === 'account-help');
  assert.ok(helpBtn);
  assert.equal(helpBtn.textContent, 'Help & Documentation');

  menu.setUser({display_name: 'Pat Teacher', email: 'pat@example.com'}, {teacher: true});
  helpBtn.dispatch('click');
  menu.setUser({display_name: 'Sam Student', email: 'sam@example.com'}, {teacher: false});
  helpBtn.dispatch('click');

  assert.deepEqual(opened.map(item => item.url), ['/help?role=teacher', '/help?role=student']);
  assert.equal(opened[0].target, '_blank');
  menu.destroy();
});
