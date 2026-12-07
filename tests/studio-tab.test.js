import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {
  STUDIO_TAB_NAME,
  claimStudioWindowName,
  isSameStudioTarget,
  openStudioTab
} from '../web/studio-tab.js';

const ORIGIN = 'https://clipresponse.example';

test('isSameStudioTarget ignores transient launch params like edit and from', () => {
  assert.equal(
    isSameStudioTarget(
      `${ORIGIN}/studio?view=teaching&tab=lessons&class=c1&unit=u1&unit_lesson=l1`,
      '/studio?view=teaching&tab=lessons&class=c1&unit=u1&edit=1&from=classes2&unit_lesson=l1',
      ORIGIN
    ),
    true
  );
  assert.equal(
    isSameStudioTarget(
      `${ORIGIN}/studio?view=teaching&library_entry=lib-1&library_type=assignment&edit=1&from=library`,
      '/studio?view=teaching&library_entry=lib-1&library_type=assignment&edit=1&from=library',
      ORIGIN
    ),
    true
  );
  assert.equal(
    isSameStudioTarget(
      `${ORIGIN}/studio?view=teaching&tab=lessons&class=c1&unit=u1&unit_lesson=l1`,
      '/studio?view=teaching&tab=lessons&class=c1&unit=u1&edit=1&from=classes2&unit_lesson=l2',
      ORIGIN
    ),
    false
  );
  assert.equal(
    isSameStudioTarget('about:blank', '/studio?view=teaching&tab=lessons&class=c1&unit=u1&unit_lesson=l1', ORIGIN),
    false
  );
});

test('openStudioTab opens a new named tab when none is open and focuses it', () => {
  const calls = [];
  const newTab = {
    location: {
      href: 'about:blank',
      replace(url) { calls.push(['replace', url]); this.href = new URL(url, ORIGIN).href; },
      assign(url) { calls.push(['assign', url]); this.href = new URL(url, ORIGIN).href; }
    },
    focus() { calls.push(['focus']); }
  };
  const win = {
    location: {href: `${ORIGIN}/classes2`, origin: ORIGIN, assign(url) { calls.push(['self.assign', url]); }},
    open(url, name) { calls.push(['open', url, name]); return newTab; }
  };
  const target = '/studio?view=teaching&tab=lessons&class=c1&unit=u1&edit=1&from=classes2&unit_lesson=l1';
  const result = openStudioTab(target, {win});
  assert.equal(result, newTab);
  assert.deepEqual(calls, [
    ['open', '', STUDIO_TAB_NAME],
    ['replace', target],
    ['focus']
  ]);
});

test('openStudioTab focuses an already open Studio tab without reloading when showing the same item', () => {
  const calls = [];
  const existingTab = {
    location: {
      href: `${ORIGIN}/studio?view=teaching&tab=lessons&class=c1&unit=u1&unit_lesson=l1`,
      replace(url) { calls.push(['replace', url]); },
      assign(url) { calls.push(['assign', url]); }
    },
    focus() { calls.push(['focus']); }
  };
  const win = {
    location: {href: `${ORIGIN}/classes2`, origin: ORIGIN, assign(url) { calls.push(['self.assign', url]); }},
    open(url, name) { calls.push(['open', url, name]); return existingTab; }
  };
  const target = '/studio?view=teaching&tab=lessons&class=c1&unit=u1&edit=1&from=classes2&unit_lesson=l1';
  const result = openStudioTab(target, {win});
  assert.equal(result, existingTab);
  assert.deepEqual(calls, [
    ['open', '', STUDIO_TAB_NAME],
    ['focus']
  ]);
});

test('openStudioTab navigates and focuses an already open Studio tab when targeting a different item', () => {
  const calls = [];
  const existingTab = {
    location: {
      href: `${ORIGIN}/studio?view=teaching&tab=lessons&class=c1&unit=u1&unit_lesson=l1`,
      replace(url) { calls.push(['replace', url]); },
      assign(url) { calls.push(['assign', url]); }
    },
    focus() { calls.push(['focus']); }
  };
  const win = {
    location: {href: `${ORIGIN}/classes2`, origin: ORIGIN, assign(url) { calls.push(['self.assign', url]); }},
    open(url, name) { calls.push(['open', url, name]); return existingTab; }
  };
  const target = '/studio?view=teaching&tab=assignments&class=c1&unit=u1&edit=1&from=classes2&assignment=a2';
  openStudioTab(target, {win});
  assert.deepEqual(calls, [
    ['open', '', STUDIO_TAB_NAME],
    ['assign', target],
    ['focus']
  ]);
});

test('openStudioTab falls back to current tab when popup is blocked and handles cross-origin tabs', () => {
  const blockedCalls = [];
  const blockedWin = {
    location: {href: `${ORIGIN}/classes2`, origin: ORIGIN, assign(url) { blockedCalls.push(['self.assign', url]); }},
    open(url, name) { blockedCalls.push(['open', url, name]); return null; }
  };
  const target = '/studio?view=teaching&library_entry=lib-1&library_type=unit&edit=1&from=library';
  assert.equal(openStudioTab(target, {win: blockedWin}), null);
  assert.deepEqual(blockedCalls, [
    ['open', '', STUDIO_TAB_NAME],
    ['self.assign', target]
  ]);

  const crossOriginCalls = [];
  const crossOriginTab = {
    location: {
      get href() { throw new Error('SecurityError'); },
      assign() { throw new Error('SecurityError'); }
    },
    focus() { crossOriginCalls.push(['focus']); }
  };
  const crossOriginWin = {
    location: {href: `${ORIGIN}/library`, origin: ORIGIN},
    open(url, name) { crossOriginCalls.push(['open', url, name]); return crossOriginTab; }
  };
  openStudioTab(target, {win: crossOriginWin});
  assert.deepEqual(crossOriginCalls, [
    ['open', '', STUDIO_TAB_NAME],
    ['open', target, STUDIO_TAB_NAME],
    ['focus']
  ]);
});

test('claimStudioWindowName sets window.name only when empty', () => {
  const fresh = {name: ''};
  claimStudioWindowName(fresh);
  assert.equal(fresh.name, STUDIO_TAB_NAME);

  const custom = {name: 'custom-tab'};
  claimStudioWindowName(custom);
  assert.equal(custom.name, 'custom-tab');
});

test('Edit in Studio callers and Studio entrypoint wire up studio-tab.js', () => {
  const preview = readFileSync(new URL('../web/classes-data/preview.js', import.meta.url), 'utf8');
  const library = readFileSync(new URL('../web/teaching-library.js', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');
  assert.match(preview, /openStudioTab\(url\)/);
  assert.match(library, /openStudioTab\(url\)/);
  assert.match(app, /claimStudioWindowName\(\)/);
});
