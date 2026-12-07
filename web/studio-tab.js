export const STUDIO_TAB_NAME = 'clipresponse-studio';

const STUDIO_IDENTITY_PARAMS = [
  'view',
  'tab',
  'class',
  'unit',
  'unit_lesson',
  'assignment',
  'library_entry',
  'library_type'
];

export function isSameStudioTarget(currentHref, targetUrl, baseOrigin = globalThis.location?.origin || 'https://example.invalid') {
  if (!currentHref || !targetUrl) return false;
  try {
    const current = new URL(currentHref, baseOrigin);
    const target = new URL(targetUrl, baseOrigin);
    if (current.origin !== target.origin || current.pathname !== '/studio' || target.pathname !== '/studio') {
      return false;
    }
    return STUDIO_IDENTITY_PARAMS.every(key => (current.searchParams.get(key) || '') === (target.searchParams.get(key) || ''));
  } catch {
    return false;
  }
}

export function claimStudioWindowName(win = globalThis.window) {
  if (!win) return;
  try {
    if (!win.name) win.name = STUDIO_TAB_NAME;
  } catch {}
}

export function openStudioTab(url, {win = globalThis.window, name = STUDIO_TAB_NAME} = {}) {
  if (!url || !win) return null;
  const baseHref = win.location?.href || 'https://example.invalid';
  const targetHref = new URL(url, baseHref).href;
  const tab = typeof win.open === 'function' ? win.open('', name) : null;
  if (!tab) {
    win.location?.assign?.(url);
    return null;
  }
  let currentHref = '';
  try {
    currentHref = tab.location?.href || '';
  } catch {
    currentHref = '';
  }
  if (!isSameStudioTarget(currentHref, targetHref, win.location?.origin)) {
    try {
      if (currentHref === 'about:blank' && typeof tab.location?.replace === 'function') {
        tab.location.replace(url);
      } else if (typeof tab.location?.assign === 'function') {
        tab.location.assign(url);
      } else {
        win.open(url, name);
      }
    } catch {
      win.open(url, name);
    }
  }
  try {
    tab.focus?.();
  } catch {}
  return tab;
}
