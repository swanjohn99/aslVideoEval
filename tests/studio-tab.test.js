import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {
  STUDIO_LOCK_PREFIX,
  STUDIO_TAB_NAME,
  claimStudioWindowName,
  hasActiveStudioLock,
  isSameStudioTarget,
  listenForStudioTabRequests,
  openStudioTab
} from '../web/studio-tab.js';

const ORIGIN = 'https://clipresponse.example';

function createFakeBroadcastChannelClass() {
  const buses = new Map();
  return class FakeBroadcastChannel {
    constructor(name) {
      this.name = name;
      this.closed = false;
      this.listeners = new Set();
      this.onmessage = null;
      if (!buses.has(name)) buses.set(name, new Set());
      buses.get(name).add(this);
    }
    addEventListener(type, fn) {
      if (type === 'message') this.listeners.add(fn);
    }
    removeEventListener(type, fn) {
      if (type === 'message') this.listeners.delete(fn);
    }
    postMessage(data) {
      if (this.closed) return;
      const peers = [...(buses.get(this.name) || [])];
      queueMicrotask(() => {
        for (const peer of peers) {
          if (peer === this || peer.closed) continue;
          const event = {data: structuredClone(data)};
          peer.onmessage?.(event);
          for (const listener of [...peer.listeners]) listener(event);
        }
      });
    }
    close() {
      this.closed = true;
      buses.get(this.name)?.delete(this);
      this.listeners.clear();
      this.onmessage = null;
    }
  };
}

function createLocks(heldNames = []) {
  return {
    async query() {
      return {held: heldNames.map(name => ({name, mode: 'exclusive'}))};
    }
  };
}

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

test('openStudioTab opens a new named tab when no Studio lock is held and focuses it', async () => {
  const calls = [];
  const newTab = {
    closed: false,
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
  const result = await openStudioTab(target, {win, locks: createLocks([]), BroadcastChannelImpl: null});
  assert.equal(result, newTab);
  assert.deepEqual(calls, [
    ['open', '', STUDIO_TAB_NAME],
    ['replace', target],
    ['focus']
  ]);
});

test('openStudioTab focuses an already open named Studio tab without reloading when showing the same item', async () => {
  const calls = [];
  const existingTab = {
    closed: false,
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
  const result = await openStudioTab(target, {win, locks: null, BroadcastChannelImpl: null});
  assert.equal(result, existingTab);
  assert.deepEqual(calls, [
    ['open', '', STUDIO_TAB_NAME],
    ['focus']
  ]);
});

test('openStudioTab navigates and focuses an already open named Studio tab when targeting a different item', async () => {
  const calls = [];
  const existingTab = {
    closed: false,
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
  await openStudioTab(target, {win, locks: null, BroadcastChannelImpl: null});
  assert.deepEqual(calls, [
    ['open', '', STUDIO_TAB_NAME],
    ['assign', target],
    ['focus']
  ]);
});

test('openStudioTab falls back to current tab when popup is blocked and handles cross-origin tabs', async () => {
  const blockedCalls = [];
  const blockedWin = {
    location: {href: `${ORIGIN}/classes2`, origin: ORIGIN, assign(url) { blockedCalls.push(['self.assign', url]); }},
    open(url, name) { blockedCalls.push(['open', url, name]); return null; }
  };
  const target = '/studio?view=teaching&library_entry=lib-1&library_type=unit&edit=1&from=library';
  assert.equal(await openStudioTab(target, {win: blockedWin, locks: null, BroadcastChannelImpl: null}), null);
  assert.deepEqual(blockedCalls, [
    ['open', '', STUDIO_TAB_NAME],
    ['self.assign', target]
  ]);

  const crossOriginCalls = [];
  const crossOriginTab = {
    closed: false,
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
  await openStudioTab(target, {win: crossOriginWin, locks: null, BroadcastChannelImpl: null});
  assert.deepEqual(crossOriginCalls, [
    ['open', '', STUDIO_TAB_NAME],
    ['open', target, STUDIO_TAB_NAME],
    ['focus']
  ]);
});

test('hasActiveStudioLock checks exact account lock or prefix', async () => {
  const locks = createLocks([`${STUDIO_LOCK_PREFIX}teacher-1`]);
  assert.equal(await hasActiveStudioLock({locks, accountId: 'teacher-1'}), true);
  assert.equal(await hasActiveStudioLock({locks, accountId: 'teacher-2'}), false);
  assert.equal(await hasActiveStudioLock({locks}), true);
  assert.equal(await hasActiveStudioLock({locks: createLocks([])}), false);
  assert.equal(await hasActiveStudioLock({locks: null}), null);
});

test('openStudioTab hands off to an existing Studio tab over BroadcastChannel without calling window.open', async () => {
  const FakeBroadcastChannel = createFakeBroadcastChannelClass();
  const studioCalls = [];
  const studioWin = {
    name: 'other-name',
    location: {
      origin: ORIGIN,
      href: `${ORIGIN}/studio?view=teaching&tab=lessons&class=c1&unit=u1&unit_lesson=l1`,
      assign(url) { studioCalls.push(['studio.assign', url]); this.href = new URL(url, ORIGIN).href; }
    },
    focus() { studioCalls.push(['studio.focus']); }
  };
  const listener = listenForStudioTabRequests({
    win: studioWin,
    BroadcastChannelImpl: FakeBroadcastChannel,
    getAccountId: () => 'teacher-1'
  });
  assert.equal(studioWin.name, STUDIO_TAB_NAME);

  const classesCalls = [];
  const statuses = [];
  const classesWin = {
    location: {href: `${ORIGIN}/classes2`, origin: ORIGIN, assign(url) { classesCalls.push(['self.assign', url]); }},
    open(url, name) { classesCalls.push(['open', url, name]); return {}; }
  };
  const locks = createLocks([`${STUDIO_LOCK_PREFIX}teacher-1`]);

  // Same item: Studio acknowledges without reloading; Classes2 never calls window.open.
  await openStudioTab('/studio?view=teaching&tab=lessons&class=c1&unit=u1&edit=1&from=classes2&unit_lesson=l1', {
    win: classesWin,
    locks,
    BroadcastChannelImpl: FakeBroadcastChannel,
    accountId: 'teacher-1',
    onStatus: (message, info) => statuses.push({message, ...info})
  });
  assert.deepEqual(classesCalls, []);
  assert.deepEqual(studioCalls, [['studio.focus']]);
  assert.equal(statuses.length, 1);
  assert.equal(statuses[0].status, 'focused');
  assert.equal(statuses[0].isError, false);

  // Different item: Studio navigates in its existing tab; Classes2 never calls window.open.
  const nextTarget = '/studio?view=teaching&tab=assignments&class=c1&unit=u1&edit=1&from=classes2&assignment=a2';
  await openStudioTab(nextTarget, {
    win: classesWin,
    locks,
    BroadcastChannelImpl: FakeBroadcastChannel,
    accountId: 'teacher-1',
    onStatus: (message, info) => statuses.push({message, ...info})
  });
  assert.deepEqual(classesCalls, []);
  assert.deepEqual(studioCalls, [
    ['studio.focus'],
    ['studio.assign', nextTarget],
    ['studio.focus']
  ]);
  assert.equal(statuses.length, 2);
  assert.equal(statuses[1].status, 'navigated');
  assert.equal(statuses[1].isError, false);

  listener.close();
});

test('openStudioTab reuses cached Window reference to focus Studio after opening it once', async () => {
  const FakeBroadcastChannel = createFakeBroadcastChannelClass();
  const openedCalls = [];
  let lockHeld = false;
  const locks = {
    async query() {
      return {held: lockHeld ? [{name: `${STUDIO_LOCK_PREFIX}teacher-1`, mode: 'exclusive'}] : []};
    }
  };
  const studioTab = {
    closed: false,
    location: {
      origin: ORIGIN,
      href: 'about:blank',
      replace(url) { openedCalls.push(['replace', url]); this.href = new URL(url, ORIGIN).href; },
      assign(url) { openedCalls.push(['assign', url]); this.href = new URL(url, ORIGIN).href; }
    },
    focus() { openedCalls.push(['focus']); }
  };
  let openCount = 0;
  const classesWin = {
    location: {href: `${ORIGIN}/classes2`, origin: ORIGIN},
    open() { openCount += 1; return studioTab; }
  };

  const firstUrl = '/studio?view=teaching&tab=lessons&class=c1&unit=u1&edit=1&from=classes2&unit_lesson=l1';
  await openStudioTab(firstUrl, {win: classesWin, locks, BroadcastChannelImpl: FakeBroadcastChannel, accountId: 'teacher-1'});
  assert.equal(openCount, 1);

  // Studio boots, acquires lock, and starts listening on BroadcastChannel.
  lockHeld = true;
  const listener = listenForStudioTabRequests({
    win: studioTab,
    BroadcastChannelImpl: FakeBroadcastChannel,
    getAccountId: () => 'teacher-1'
  });

  const statuses = [];
  const secondUrl = '/studio?view=teaching&tab=assignments&class=c1&unit=u1&edit=1&from=classes2&assignment=a2';
  const result = await openStudioTab(secondUrl, {
    win: classesWin,
    locks,
    BroadcastChannelImpl: FakeBroadcastChannel,
    accountId: 'teacher-1',
    onStatus: (message, info) => statuses.push({message, ...info})
  });
  assert.equal(result, studioTab);
  assert.equal(openCount, 1, 'must not call window.open again while Studio holds its lock');
  assert.equal(statuses.length, 0, 'no switch-tab warning needed when cached tab was focused');
  assert.equal(studioTab.location.href, new URL(secondUrl, ORIGIN).href);

  listener.close();
});

test('openStudioTab respects Studio unsaved-work guard and unresponsive lock without opening a duplicate tab', async () => {
  const FakeBroadcastChannel = createFakeBroadcastChannelClass();
  const studioCalls = [];
  const studioWin = {
    location: {
      origin: ORIGIN,
      href: `${ORIGIN}/studio?view=teaching&tab=lessons&class=c1&unit=u1&unit_lesson=l1`,
      assign(url) { studioCalls.push(['studio.assign', url]); }
    },
    focus() { studioCalls.push(['studio.focus']); }
  };
  const listener = listenForStudioTabRequests({
    win: studioWin,
    BroadcastChannelImpl: FakeBroadcastChannel,
    getAccountId: () => 'teacher-1',
    canNavigate: () => false
  });
  let openCalls = 0;
  const classesWin = {
    location: {href: `${ORIGIN}/classes2`, origin: ORIGIN},
    open() { openCalls += 1; return {}; }
  };
  const locks = createLocks([`${STUDIO_LOCK_PREFIX}teacher-1`]);
  const statuses = [];

  await openStudioTab('/studio?view=teaching&tab=assignments&class=c1&unit=u1&assignment=a2', {
    win: classesWin,
    locks,
    BroadcastChannelImpl: FakeBroadcastChannel,
    accountId: 'teacher-1',
    onStatus: (message, info) => statuses.push({message, ...info})
  });
  assert.equal(openCalls, 0);
  assert.deepEqual(studioCalls, []);
  assert.equal(statuses.length, 1);
  assert.equal(statuses[0].status, 'busy');
  assert.equal(statuses[0].isError, true);

  // Now simulate Studio holding the lock but unable to answer BroadcastChannel.
  listener.close();
  await openStudioTab('/studio?view=teaching&tab=assignments&class=c1&unit=u1&assignment=a2', {
    win: classesWin,
    locks,
    BroadcastChannelImpl: FakeBroadcastChannel,
    accountId: 'teacher-1',
    timeoutMs: 15,
    onStatus: (message, info) => statuses.push({message, ...info})
  });
  assert.equal(openCalls, 0);
  assert.equal(statuses.length, 2);
  assert.equal(statuses[1].status, 'locked');
  assert.equal(statuses[1].isError, true);
});

test('listenForStudioTabRequests ignores non-Studio or cross-origin URLs', async () => {
  const FakeBroadcastChannel = createFakeBroadcastChannelClass();
  const assigned = [];
  const studioWin = {
    location: {
      origin: ORIGIN,
      href: `${ORIGIN}/studio`,
      assign(url) { assigned.push(url); }
    }
  };
  const listener = listenForStudioTabRequests({
    win: studioWin,
    BroadcastChannelImpl: FakeBroadcastChannel
  });
  const sender = new FakeBroadcastChannel('clipresponse:studio-tab:v1');
  sender.postMessage({type: 'studio-open-request', requestId: 'r1', url: 'https://evil.example/studio'});
  sender.postMessage({type: 'studio-open-request', requestId: 'r2', url: '/classes2'});
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(assigned, []);
  sender.close();
  listener.close();
});

test('claimStudioWindowName claims STUDIO_TAB_NAME unconditionally', () => {
  const fresh = {name: ''};
  claimStudioWindowName(fresh);
  assert.equal(fresh.name, STUDIO_TAB_NAME);

  const custom = {name: 'custom-tab'};
  claimStudioWindowName(custom);
  assert.equal(custom.name, STUDIO_TAB_NAME);
});

test('Edit in Studio callers and Studio entrypoint wire up studio-tab.js', () => {
  const preview = readFileSync(new URL('../web/classes-data/preview.js', import.meta.url), 'utf8');
  const library = readFileSync(new URL('../web/teaching-library.js', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');
  assert.match(preview, /openStudioTab\(url,/);
  assert.match(library, /openStudioTab\(url,/);
  assert.match(app, /claimStudioWindowName\(\)/);
  assert.match(app, /listenForStudioTabRequests\(/);
});

