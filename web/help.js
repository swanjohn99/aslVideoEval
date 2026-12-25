import {
  filterHelpArticles,
  findHelpSection,
  helpUrl,
  normalizeHelpRole,
  parseHelpLocation
} from '../shared/help-center.js';

export function registerHelpOfflineWorker(nav = globalThis.navigator) {
  if (!nav?.serviceWorker) return Promise.resolve(null);
  return nav.serviceWorker
    .register('/help-offline-sw.js', {scope: '/help', updateViaCache: 'none', type: 'module'})
    .catch(() => null);
}

function roleLabel(roles) {
  const names = (roles || []).map(role => (role === 'teacher' ? 'Teachers' : 'Students'));
  return names.length ? 'Applies to: ' + names.join(' & ') : '';
}

function updateRoleButtons(doc, activeRole) {
  for (const button of doc.querySelectorAll('[data-help-role]')) {
    button.setAttribute('aria-pressed', String(button.dataset.helpRole === activeRole));
  }
}

export async function initHelpPage({
  doc = globalThis.document,
  win = globalThis.window,
  data = null,
  fetcher = globalThis.fetch
} = {}) {
  const navEl = doc.getElementById('help-nav');
  const searchEl = doc.getElementById('help-search');
  const titleEl = doc.getElementById('help-article-title');
  const summaryEl = doc.getElementById('help-article-summary');
  const rolesEl = doc.getElementById('help-article-roles');
  const tocEl = doc.getElementById('help-section-toc');
  const bodyEl = doc.getElementById('help-article-body');
  const statusEl = doc.getElementById('help-status');
  const closeEl = doc.getElementById('help-close');

  const parsed = parseHelpLocation(win?.location?.search || '', win?.location?.hash || '');
  let activeRole = parsed.role;
  let activeArticleId = parsed.articleId;
  let activeSectionId = parsed.sectionId;
  let query = '';
  let helpDoc = data;

  if (!helpDoc) {
    try {
      const response = await fetcher('/help-content.json');
      if (!response.ok) throw Error('HTTP ' + response.status);
      helpDoc = await response.json();
    } catch {
      titleEl.textContent = 'Help content is not available';
      summaryEl.textContent = 'Open ClipResponse once while online so help articles can be cached on this device.';
      bodyEl.replaceChildren();
      return {getState: () => ({activeRole, activeArticleId, activeSectionId, query})};
    }
  }

  function showStatus(message) {
    statusEl.textContent = message;
    statusEl.hidden = !message;
  }

  function focusSection(sectionId) {
    if (!sectionId) return;
    const target = doc.getElementById(sectionId);
    if (!target) return;
    target.scrollIntoView?.({block: 'start'});
    target.focus?.();
  }

  function renderArticle(article, sectionId) {
    if (!article) {
      titleEl.textContent = 'No matching help articles';
      summaryEl.textContent = 'Try clearing your search or choosing All roles.';
      rolesEl.textContent = '';
      tocEl.hidden = true;
      tocEl.replaceChildren();
      bodyEl.replaceChildren();
      return;
    }
    titleEl.textContent = article.title;
    summaryEl.textContent = article.summary || '';
    rolesEl.textContent = roleLabel(article.roles);

    const tocLinks = article.sections.map(section => {
      const link = doc.createElement('a');
      link.href = helpUrl({article: article.id, section: section.id, role: activeRole});
      link.textContent = section.heading;
      link.addEventListener('click', event => {
        event.preventDefault();
        activeSectionId = section.id;
        win?.history?.replaceState?.(null, '', link.href);
        focusSection(section.id);
      });
      return link;
    });
    tocEl.replaceChildren(...tocLinks);
    tocEl.hidden = tocLinks.length <= 1;

    const sectionNodes = article.sections.map(section => {
      const el = doc.createElement('section');
      el.className = 'help-section';
      el.id = section.id;
      el.tabIndex = -1;
      const heading = doc.createElement('h3');
      heading.textContent = section.heading;
      const content = doc.createElement('div');
      content.innerHTML = section.html;
      el.append(heading, content);
      return el;
    });
    bodyEl.replaceChildren(...sectionNodes);
    if (sectionId) focusSection(sectionId);
  }

  function render() {
    updateRoleButtons(doc, activeRole);
    const visible = filterHelpArticles(helpDoc, {role: activeRole, query});
    let current = visible.find(item => item.id === activeArticleId) || null;
    if (!current && activeArticleId && !query) {
      const found = findHelpSection(helpDoc, activeArticleId, activeSectionId);
      if (found.article && (activeRole === 'all' || found.article.roles.includes(activeRole))) {
        current = found.article;
      }
    }
    if (!current) {
      current = visible[0] || null;
      activeArticleId = current?.id || '';
      activeSectionId = '';
    }

    if (!visible.length) {
      const empty = doc.createElement('p');
      empty.className = 'help-nav-empty';
      empty.textContent = 'No articles match this filter.';
      navEl.replaceChildren(empty);
    } else {
      navEl.replaceChildren(...visible.map(article => {
        const button = doc.createElement('button');
        button.type = 'button';
        button.className = 'help-nav-button';
        button.dataset.helpArticle = article.id;
        button.textContent = article.title;
        if (article.id === current?.id) button.setAttribute('aria-current', 'page');
        button.addEventListener('click', () => {
          activeArticleId = article.id;
          activeSectionId = '';
          win?.history?.replaceState?.(null, '', helpUrl({article: article.id, role: activeRole}));
          render();
        });
        return button;
      }));
    }
    renderArticle(current, activeSectionId);
  }

  for (const button of doc.querySelectorAll('[data-help-role]')) {
    button.addEventListener('click', () => {
      activeRole = normalizeHelpRole(button.dataset.helpRole);
      win?.history?.replaceState?.(null, '', helpUrl({article: activeArticleId, section: activeSectionId, role: activeRole}));
      render();
    });
  }

  searchEl.addEventListener('input', () => {
    query = searchEl.value;
    render();
  });

  function closeHelp() {
    win?.close?.();
    if (!win?.closed) {
      showStatus('Close this browser tab to return to your open ClipResponse tab.');
    }
  }

  closeEl.addEventListener('click', closeHelp);
  doc.addEventListener('keydown', event => {
    if (event.key === 'Escape') closeHelp();
  });

  win?.addEventListener?.('hashchange', () => {
    const next = parseHelpLocation(win.location.search, win.location.hash);
    if (next.articleId) activeArticleId = next.articleId;
    activeSectionId = next.sectionId;
    render();
  });

  render();
  return {getState: () => ({activeRole, activeArticleId, activeSectionId, query})};
}

if (typeof document !== 'undefined' && document.getElementById('help-nav')) {
  void registerHelpOfflineWorker();
  void initHelpPage();
}
