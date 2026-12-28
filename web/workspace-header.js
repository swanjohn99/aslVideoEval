// Shared workspace header component for Classes and all four instructional Libraries
// (Class Library, Unit Library, Lesson Library, Assignment Library).

export const WORKSPACE_HEADER_READ_ONLY_TITLE =
  'This tab is read-only. Use the editable workspace to make changes. You can browse and compare saved content here.';

export const WORKSPACE_HEADER_NAV_LINKS = Object.freeze([
  Object.freeze({
    id: 'classes',
    label: 'Classes',
    href: '/classes',
    target: '_blank',
    rel: 'noopener noreferrer',
    testId: 'header-nav-classes'
  }),
  Object.freeze({
    id: 'studio',
    label: 'Studio',
    href: '/studio',
    target: '_blank',
    rel: 'noopener noreferrer',
    testId: 'header-nav-studio'
  })
]);

function createNode(doc, tag, className = '', text = '') {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

export function buildWorkspaceHeaderNav(doc = globalThis.document, links = WORKSPACE_HEADER_NAV_LINKS) {
  const nav = createNode(doc, 'nav', 'workspace-header-nav');
  nav.setAttribute('aria-label', 'Workspace navigation');
  for (const item of links) {
    const link = createNode(doc, 'a', '', item.label);
    link.href = item.href;
    link.target = item.target;
    link.rel = item.rel;
    link.setAttribute('data-workspace-nav', item.id);
    if (item.testId) link.setAttribute('data-testid', item.testId);
    nav.append(link);
  }
  return nav;
}

export function syncWorkspaceHeaderNav(header, {doc = header?.ownerDocument || globalThis.document, links = WORKSPACE_HEADER_NAV_LINKS} = {}) {
  if (!header) return null;
  const nav = buildWorkspaceHeaderNav(doc, links);
  const existing = header.querySelector?.('.workspace-header-nav');
  if (existing) {
    existing.replaceWith(nav);
    return nav;
  }
  const toolbar = header.querySelector?.('.classes-toolbar');
  if (toolbar && typeof toolbar.before === 'function') {
    toolbar.before(nav);
  } else {
    header.append(nav);
  }
  return nav;
}

export function hydrateWorkspaceHeader(header, {workspace = 'classes', links = WORKSPACE_HEADER_NAV_LINKS} = {}) {
  if (!header) return null;
  header.classList?.add('portal-topbar', 'workspace-header');
  header.setAttribute?.('data-workspace-header', workspace);
  const nav = syncWorkspaceHeaderNav(header, {links});
  return {header, nav};
}

function createBrand(doc, brandClass = 'brand') {
  const brand = createNode(doc, 'a', brandClass);
  brand.href = '/';
  brand.setAttribute('aria-label', 'VisiblyEd ClipResponse home');
  const mark = createNode(doc, 'span', 'brand-mark');
  mark.setAttribute('aria-hidden', 'true');
  mark.append(createNode(doc, 'b'), createNode(doc, 'i'), createNode(doc, 'i'), createNode(doc, 'i'));
  const brandText = createNode(doc, 'span', '', 'VisiblyEd ');
  brandText.append(createNode(doc, 'span', 'brand-caption', 'CLIPRESPONSE'));
  brand.append(mark, brandText);
  return brand;
}

function createReadOnlyBadge(doc) {
  const badge = createNode(doc, 'span', 'workspace-read-only-label');
  badge.title = WORKSPACE_HEADER_READ_ONLY_TITLE;
  const lock = createNode(doc, 'span', '', '🔒');
  lock.setAttribute('aria-hidden', 'true');
  badge.append(lock, doc.createTextNode(' Read-only'));
  return badge;
}

function createSearchControl(doc, search = {}) {
  const label = createNode(doc, 'label', 'class-search');
  const icon = createNode(doc, 'span', '', '⌕');
  icon.setAttribute('aria-hidden', 'true');
  const sr = createNode(doc, 'span', 'sr-only', search.ariaLabel || 'Search');
  const input = createNode(doc, 'input');
  if (search.id) input.id = search.id;
  input.type = 'search';
  input.autocomplete = 'off';
  if (search.dataSearch !== false) input.setAttribute('data-search', '');
  input.placeholder = search.placeholder || 'Search…';
  label.append(icon, sr, input);
  return {searchLabel: label, searchInput: input};
}

function createMoreMenu(doc, moreMenu) {
  if (!moreMenu) return {moreMenuEl: null, moreNav: null};
  const details = createNode(doc, 'details', moreMenu.className || 'teaching-menu');
  const summary = createNode(doc, 'summary', '', moreMenu.summaryText || 'More..');
  summary.setAttribute('aria-label', moreMenu.summaryLabel || 'More teaching tools');
  const nav = createNode(doc, 'nav');
  nav.setAttribute('aria-label', moreMenu.navLabel || 'Teaching tools');
  for (const item of moreMenu.items || []) {
    if (item) nav.append(item);
  }
  details.append(summary, nav);
  return {moreMenuEl: details, moreNav: nav};
}

function createBackControl(doc, back) {
  if (!back) return null;
  const control = back.isButton
    ? createNode(doc, 'button', back.className || 'secondary', back.label ?? '×')
    : createNode(doc, 'a', back.className || 'button secondary', back.label ?? '×');
  if (back.isButton) control.type = 'button';
  else control.href = back.href || '/classes';
  if (back.id) control.id = back.id;
  if (back.dataClose !== false) control.setAttribute('data-close', '');
  if (back.ariaLabel) control.setAttribute('aria-label', back.ariaLabel);
  if (back.title) control.title = back.title;
  return control;
}

function appendNodes(parent, nodes) {
  for (const node of nodes || []) {
    if (node) parent.append(node);
  }
}

function buildToolbar(doc, {toolbarId, toolbarClass, heading, search, actions, moreMenu, extraToolbarNodes}) {
  const toolbar = createNode(doc, 'div', toolbarClass);
  if (toolbarId) toolbar.id = toolbarId;

  const titleWrap = createNode(doc, 'div', 'classes-title');
  const headingEl = createNode(doc, 'h1', '', heading);
  titleWrap.append(headingEl);
  toolbar.append(titleWrap);

  const builtSearch = search ? createSearchControl(doc, search) : null;
  if (builtSearch) toolbar.append(builtSearch.searchLabel);
  appendNodes(toolbar, actions);

  const {moreMenuEl, moreNav} = createMoreMenu(doc, moreMenu);
  if (moreMenuEl) toolbar.append(moreMenuEl);
  appendNodes(toolbar, extraToolbarNodes);

  return {toolbar, headingEl, searchInput: builtSearch?.searchInput || null, moreMenuEl, moreNav};
}

function buildAccountActions(doc, {accountId, accountClass, accountDataSlot, accountNodes}) {
  const accountActions = createNode(doc, 'nav', accountClass);
  if (accountId) accountActions.id = accountId;
  if (accountDataSlot) accountActions.setAttribute('data-account-slot', '');
  accountActions.setAttribute('aria-label', 'Account');
  appendNodes(accountActions, accountNodes);
  return accountActions;
}

/**
 * Build a shared workspace header (<header class="portal-topbar workspace-header">).
 * Page-specific controls are supplied via slots/config rather than copied headers.
 */
export function createWorkspaceHeader(options = {}) {
  const {
    doc = globalThis.document,
    workspace = 'classes',
    heading = '',
    headerClass = '',
    brandClass = 'brand',
    toolbarId = '',
    toolbarClass = 'classes-toolbar',
    search = null,
    actions = [],
    moreMenu = null,
    extraToolbarNodes = [],
    accountId = '',
    accountClass = 'account-actions',
    accountDataSlot = false,
    accountNodes = [],
    back = null,
    includeNav = true,
    navLinks = WORKSPACE_HEADER_NAV_LINKS
  } = options;

  const classes = ['portal-topbar', 'workspace-header', ...headerClass.split(/\s+/).filter(Boolean)];
  const header = createNode(doc, 'header', classes.join(' '));
  header.setAttribute('data-workspace-header', workspace);

  const brand = createBrand(doc, brandClass);
  const readOnlyBadge = createReadOnlyBadge(doc);
  const nav = includeNav ? buildWorkspaceHeaderNav(doc, navLinks) : null;
  const toolbarParts = buildToolbar(doc, {toolbarId, toolbarClass, heading, search, actions, moreMenu, extraToolbarNodes});
  const accountActions = buildAccountActions(doc, {accountId, accountClass, accountDataSlot, accountNodes});
  const backControl = createBackControl(doc, back);

  appendNodes(header, [brand, readOnlyBadge, nav, toolbarParts.toolbar, accountActions, backControl]);

  return {
    header,
    brand,
    readOnlyBadge,
    nav,
    ...toolbarParts,
    accountActions,
    backControl
  };
}
