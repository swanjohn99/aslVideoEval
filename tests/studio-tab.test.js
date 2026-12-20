import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {
  STUDIO_LAUNCH_LOCK_PREFIX,
  STUDIO_LOCK_PREFIX,
  STUDIO_TAB_CHANNEL,
  STUDIO_TAB_NAME,
  bindStudioLink,
  canNavigateExistingStudioTab,
  claimStudioWindowName,
  hasActiveStudioLock,
  isAllowedStudioTarget,
  isSameStudioTarget,
  listenForStudioTabRequests,
  openStudioTab,
  releaseStudioWindowName
} from '../web/studio-tab.js';
import {persistAccountMode} from '../web/account-menu.js';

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

function createCoordinatingLocks() {
  const held = new Set();
  return {
    held,
    async query() {
      return {held: [...held].map(name => ({name, mode: 'exclusive'}))};
    },
    async request(name, options, callback) {
      assert.deepEqual(options, {mode: 'exclusive', ifAvailable: true});
      if (held.has(name)) return callback(null);
      held.add(name);
      try {
        return await callback({name});
      } finally {
        held.delete(name);
      }
    }
  };
}

test('isAllowedStudioTarget and isSameStudioTarget support canonical routes, Student URLs, and transient params', () => {
  for (const path of [
    '/studio',
    '/studio/',
    '/student',
    '/student/',
    '/index.html',
    `${ORIGIN}/studio?view=teaching`
  ]) {
    assert.equal(isAllowedStudioTarget(path, ORIGIN), true, path);
  }
  for (const bad of ['/classes', '/library?type=unit', 'https://evil.example/studio', 'javascript:alert(1)']) {
    assert.equal(isAllowedStudioTarget(bad, ORIGIN), false, bad);
  }

  assert.equal(
    isSameStudioTarget(
      `${ORIGIN}/studio?view=teaching&tab=lessons&class=c1&unit=u1&unit_lesson=l1`,
      '/studio?view=teaching&tab=lessons&class=c1&unit=u1&edit=1&from=classes&unit_lesson=l1',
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
  // /student normalizes to view=participating.
  assert.equal(isSameStudioTarget(`${ORIGIN}/student`, '/studio?view=participating', ORIGIN), true);
  // Student Classes URLs omit tab while Studio studioUrl() sets tab=lessons or tab=assignments.
  assert.equal(
    isSameStudioTarget(
      `${ORIGIN}/studio?view=participating&tab=assignments&class=c1&unit=u1&assignment=a1`,
      '/studio?view=participating&class=c1&unit=u1&assignment=a1&from=classes',
      ORIGIN
    ),
    true
  );
  assert.equal(
    isSameStudioTarget(
      `${ORIGIN}/studio?view=participating&tab=lessons&class=c1&unit=u1&unit_lesson=l1`,
      '/studio?view=participating&class=c1&unit=u1&unit_lesson=l1&from=classes',
      ORIGIN
    ),
    true
  );
  // Class-level and unit-level Student Classes launches match current class/unit.
  assert.equal(
    isSameStudioTarget(
      `${ORIGIN}/studio?view=participating&tab=assignments&class=c1&unit=u1&assignment=a1`,
      '/studio?view=participating&class=c1&from=classes',
      ORIGIN
    ),
    true
  );
  assert.equal(
    isSameStudioTarget(
      `${ORIGIN}/studio?view=participating&tab=assignments&class=c1&unit=u1&assignment=a1`,
      '/studio?view=participating&class=c1&unit=u1&from=classes',
      ORIGIN
    ),
    true
  );
  assert.equal(
    isSameStudioTarget(
      `${ORIGIN}/studio?view=participating&tab=assignments&class=c1&unit=u1&assignment=a1`,
      '/studio?view=participating&class=c1&unit=u2&from=classes',
      ORIGIN
    ),
    false
  );
  assert.equal(
    isSameStudioTarget(
      `${ORIGIN}/studio?view=teaching&tab=lessons&class=c1&unit=u1&unit_lesson=l1`,
      '/studio?view=teaching&tab=lessons&class=c1&unit=u1&edit=1&from=classes&unit_lesson=l2',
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
    location: {href: `${ORIGIN}/classes`, origin: ORIGIN, assign(url) { calls.push(['self.assign', url]); }},
    open(url, name) { calls.push(['open', url, name]); return newTab; }
  };
  const target = '/studio?view=teaching&tab=lessons&class=c1&unit=u1&edit=1&from=classes&unit_lesson=l1';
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
    location: {href: `${ORIGIN}/classes`, origin: ORIGIN, assign(url) { calls.push(['self.assign', url]); }},
    open(url, name) { calls.push(['open', url, name]); return existingTab; }
  };
  const target = '/studio?view=teaching&tab=lessons&class=c1&unit=u1&edit=1&from=classes&unit_lesson=l1';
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
    location: {href: `${ORIGIN}/classes`, origin: ORIGIN, assign(url) { calls.push(['self.assign', url]); }},
    open(url, name) { calls.push(['open', url, name]); return existingTab; }
  };
  const target = '/studio?view=teaching&tab=assignments&class=c1&unit=u1&edit=1&from=classes&assignment=a2';
  await openStudioTab(target, {win, locks: null, BroadcastChannelImpl: null});
  assert.deepEqual(calls, [
    ['open', '', STUDIO_TAB_NAME],
    ['assign', target],
    ['focus']
  ]);
});

test('openStudioTab preserves caller tab by default when popup is blocked, allows opt-in fallback, and rejects invalid URLs', async () => {
  const blockedCalls = [];
  const statuses = [];
  const blockedWin = {
    location: {href: `${ORIGIN}/classes`, origin: ORIGIN, assign(url) { blockedCalls.push(['self.assign', url]); }},
    open(url, name) { blockedCalls.push(['open', url, name]); return null; }
  };
  const target = '/studio?view=teaching&library_entry=lib-1&library_type=unit&edit=1&from=library';
  assert.equal(
    await openStudioTab(target, {
      win: blockedWin,
      locks: null,
      BroadcastChannelImpl: null,
      onStatus: (message, info) => statuses.push({message, ...info})
    }),
    null
  );
  assert.deepEqual(blockedCalls, [['open', '', STUDIO_TAB_NAME]]);
  assert.equal(statuses.length, 1);
  assert.equal(statuses[0].status, 'popup-blocked');
  assert.equal(statuses[0].isError, true);
  assert.equal(statuses[0].url, target);

  // Explicit opt-in still permits same-tab fallback when intended.
  assert.equal(
    await openStudioTab(target, {
      win: blockedWin,
      locks: null,
      BroadcastChannelImpl: null,
      allowSameTabFallback: true
    }),
    null
  );
  assert.deepEqual(blockedCalls, [
    ['open', '', STUDIO_TAB_NAME],
    ['open', '', STUDIO_TAB_NAME],
    ['self.assign', target]
  ]);

  // Invalid or cross-origin URLs are rejected before calling window.open.
  const rejectedCalls = [];
  const strictWin = {
    location: {href: `${ORIGIN}/classes`, origin: ORIGIN},
    open(url, name) { rejectedCalls.push(['open', url, name]); return {}; }
  };
  assert.equal(await openStudioTab('https://evil.example/studio', {win: strictWin, locks: null, BroadcastChannelImpl: null}), null);
  assert.equal(await openStudioTab('/classes', {win: strictWin, locks: null, BroadcastChannelImpl: null}), null);
  assert.deepEqual(rejectedCalls, []);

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

test('hasActiveStudioLock requires exact account identity', async () => {
  const locks = createLocks([`${STUDIO_LOCK_PREFIX}teacher-1`]);
  assert.equal(await hasActiveStudioLock({locks, accountId: 'teacher-1'}), true);
  assert.equal(await hasActiveStudioLock({locks, accountId: 'teacher-2'}), false);
  assert.equal(await hasActiveStudioLock({locks}), null);
  assert.equal(await hasActiveStudioLock({locks, accountId: ''}), null);
  assert.equal(await hasActiveStudioLock({locks: createLocks([]), accountId: 'teacher-1'}), false);
  assert.equal(await hasActiveStudioLock({locks: null, accountId: 'teacher-1'}), null);
});

test('openStudioTab hands off to an existing Studio tab over BroadcastChannel without calling window.open', async () => {
  const FakeBroadcastChannel = createFakeBroadcastChannelClass();
  const studioCalls = [];
  const studioWin = {
    name: 'other-name',
    document: {hasFocus: () => false},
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
    location: {href: `${ORIGIN}/classes`, origin: ORIGIN, assign(url) { classesCalls.push(['self.assign', url]); }},
    open(url, name) { classesCalls.push(['open', url, name]); return {}; }
  };
  const locks = createLocks([`${STUDIO_LOCK_PREFIX}teacher-1`]);

  // Same item: Studio acknowledges without reloading; Classes never calls window.open.
  await openStudioTab('/studio?view=teaching&tab=lessons&class=c1&unit=u1&edit=1&from=classes&unit_lesson=l1', {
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
  assert.equal(statuses[0].focused, false);

  // Different item: Studio navigates in its existing tab before ACKing; Classes never calls window.open.
  const nextTarget = '/studio?view=teaching&tab=assignments&class=c1&unit=u1&edit=1&from=classes&assignment=a2';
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
  assert.equal(studioWin.name, '');
});

test('openStudioTab corroborates focus honestly and skips switch guidance only when focus is confirmed', async () => {
  const FakeBroadcastChannel = createFakeBroadcastChannelClass();
  let lockHeld = false;
  let studioFocused = false;
  const locks = {
    async query() {
      return {held: lockHeld ? [{name: `${STUDIO_LOCK_PREFIX}teacher-1`, mode: 'exclusive'}] : []};
    }
  };
  const studioTab = {
    closed: false,
    document: {hasFocus: () => studioFocused},
    location: {
      origin: ORIGIN,
      href: 'about:blank',
      replace(url) { this.href = new URL(url, ORIGIN).href; },
      assign(url) { this.href = new URL(url, ORIGIN).href; }
    },
    focus() { studioFocused = true; }
  };
  let openCount = 0;
  const classesWin = {
    location: {href: `${ORIGIN}/classes`, origin: ORIGIN},
    open() { openCount += 1; return studioTab; }
  };

  const firstUrl = '/studio?view=teaching&tab=lessons&class=c1&unit=u1&edit=1&from=classes&unit_lesson=l1';
  await openStudioTab(firstUrl, {win: classesWin, locks, BroadcastChannelImpl: FakeBroadcastChannel, accountId: 'teacher-1'});
  assert.equal(openCount, 1);

  lockHeld = true;
  studioFocused = false;
  const listener = listenForStudioTabRequests({
    win: studioTab,
    BroadcastChannelImpl: FakeBroadcastChannel,
    getAccountId: () => 'teacher-1'
  });

  const confirmedStatuses = [];
  const secondUrl = '/studio?view=teaching&tab=assignments&class=c1&unit=u1&edit=1&from=classes&assignment=a2';
  const result = await openStudioTab(secondUrl, {
    win: classesWin,
    locks,
    BroadcastChannelImpl: FakeBroadcastChannel,
    accountId: 'teacher-1',
    onStatus: (message, info) => confirmedStatuses.push({message, ...info})
  });
  assert.equal(result, studioTab);
  assert.equal(openCount, 1, 'must not call window.open again while Studio holds its lock');
  assert.equal(confirmedStatuses.length, 0, 'no switch-tab guidance needed when focus was corroborated');
  assert.equal(studioTab.location.href, new URL(secondUrl, ORIGIN).href);

  // Now simulate browser ignoring window.focus() (hasFocus remains false).
  studioTab.focus = () => {};
  studioFocused = false;
  const deniedStatuses = [];
  await openStudioTab('/studio?view=teaching&tab=lessons&class=c1&unit=u1&unit_lesson=l1', {
    win: classesWin,
    locks,
    BroadcastChannelImpl: FakeBroadcastChannel,
    accountId: 'teacher-1',
    onStatus: (message, info) => deniedStatuses.push({message, ...info})
  });
  assert.equal(deniedStatuses.length, 1);
  assert.equal(deniedStatuses[0].isError, false);
  assert.equal(deniedStatuses[0].focused, false);

  // If BroadcastChannel times out even with a cached WindowProxy, emit locked error rather than staying silent.
  listener.close();
  const timeoutStatuses = [];
  await openStudioTab('/studio?view=teaching&tab=assignments&class=c1&unit=u1&assignment=a3', {
    win: classesWin,
    locks,
    BroadcastChannelImpl: FakeBroadcastChannel,
    accountId: 'teacher-1',
    timeoutMs: 15,
    onStatus: (message, info) => timeoutStatuses.push({message, ...info})
  });
  assert.equal(timeoutStatuses.length, 1);
  assert.equal(timeoutStatuses[0].status, 'locked');
  assert.equal(timeoutStatuses[0].isError, true);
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
    location: {href: `${ORIGIN}/classes`, origin: ORIGIN},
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

  // Generic Return to Studio with matching role preserves current item and focuses even when busy.
  await openStudioTab('/studio?view=teaching', {
    win: classesWin,
    locks,
    BroadcastChannelImpl: FakeBroadcastChannel,
    accountId: 'teacher-1',
    preserveTarget: true,
    onStatus: (message, info) => statuses.push({message, ...info})
  });
  assert.deepEqual(studioCalls, [['studio.focus']]);
  assert.equal(statuses.length, 2);
  assert.equal(statuses[1].status, 'focused');
  assert.equal(statuses[1].sameTarget, true);
  assert.equal(statuses[1].isError, false);

  // Generic Return with a different role must still respect canNavigate() === false.
  await openStudioTab('/studio?view=participating', {
    win: classesWin,
    locks,
    BroadcastChannelImpl: FakeBroadcastChannel,
    accountId: 'teacher-1',
    preserveTarget: true,
    onStatus: (message, info) => statuses.push({message, ...info})
  });
  assert.equal(statuses.length, 3);
  assert.equal(statuses[2].status, 'busy');
  assert.equal(statuses[2].isError, true);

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
  assert.equal(statuses.length, 4);
  assert.equal(statuses[3].status, 'locked');
  assert.equal(statuses[3].isError, true);
});

test('listenForStudioTabRequests enforces exact account match, active owner status, and embedded Response Library URL', async () => {
  const FakeBroadcastChannel = createFakeBroadcastChannelClass();
  const assigned = [];
  let activeOwner = false;
  let effectiveHref = `${ORIGIN}/studio?view=teaching&tab=assignments&class=c1&unit=u1&assignment=a1`;
  const studioWin = {
    name: 'original',
    location: {
      origin: ORIGIN,
      href: `${ORIGIN}/library?type=response`,
      assign(url) { assigned.push(url); }
    },
    focus() { assigned.push('focus'); }
  };

  // Inactive/blocked owner must not claim window.name or answer BroadcastChannel requests.
  const inactiveListener = listenForStudioTabRequests({
    win: studioWin,
    BroadcastChannelImpl: FakeBroadcastChannel,
    getAccountId: () => 'teacher-1',
    isActiveOwner: () => activeOwner,
    getCurrentHref: () => effectiveHref
  });
  assert.equal(studioWin.name, 'original');

  const sender = new FakeBroadcastChannel(STUDIO_TAB_CHANNEL);
  const acks = [];
  sender.addEventListener('message', event => {
    if (event.data?.type === 'studio-open-ack') acks.push(event.data);
  });

  // 1. Inactive owner ignores valid request.
  sender.postMessage({type: 'studio-open-request', requestId: 'r-inactive', url: '/studio?view=teaching&assignment=a2', accountId: 'teacher-1'});
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(assigned, []);
  assert.deepEqual(acks, []);

  // 2. Active owner ignores missing accountId, mismatched accountId, and non-Studio/cross-origin URLs.
  activeOwner = true;
  sender.postMessage({type: 'studio-open-request', requestId: 'r-no-acct', url: '/studio?view=teaching&assignment=a2'});
  sender.postMessage({type: 'studio-open-request', requestId: 'r-wrong-acct', url: '/studio?view=teaching&assignment=a2', accountId: 'teacher-2'});
  sender.postMessage({type: 'studio-open-request', requestId: 'r-evil', url: 'https://evil.example/studio', accountId: 'teacher-1'});
  sender.postMessage({type: 'studio-open-request', requestId: 'r-non-studio', url: '/classes', accountId: 'teacher-1'});
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(assigned, []);
  assert.deepEqual(acks, []);

  // 3. Embedded Response Library uses getCurrentHref so same-target focuses without reloading.
  sender.postMessage({
    type: 'studio-open-request',
    requestId: 'r-embedded',
    url: '/studio?view=teaching&tab=assignments&class=c1&unit=u1&assignment=a1',
    accountId: 'teacher-1'
  });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(assigned, ['focus']);
  assert.equal(acks.length, 1);
  assert.equal(acks[0].status, 'focused');

  sender.close();
  inactiveListener.close();
});

test('openStudioTab evicts stale cached window references that navigated away from Studio', async () => {
  const staleTab = {
    closed: false,
    location: {
      origin: ORIGIN,
      href: `${ORIGIN}/classes`,
      assign() { throw new Error('must not navigate stale /classes tab'); }
    },
    focus() {}
  };
  const freshTab = {
    closed: false,
    location: {
      origin: ORIGIN,
      href: 'about:blank',
      replace(url) { this.href = new URL(url, ORIGIN).href; }
    },
    focus() {}
  };
  let opens = 0;
  const classesWin = {
    location: {href: `${ORIGIN}/classes`, origin: ORIGIN},
    open() { opens += 1; return opens === 1 ? staleTab : freshTab; }
  };

  // First call caches staleTab (while it appeared at about:blank or before user navigated it).
  staleTab.location.href = 'about:blank';
  staleTab.location.replace = url => { staleTab.location.href = new URL(url, ORIGIN).href; };
  await openStudioTab('/studio?view=teaching&assignment=a1', {win: classesWin, locks: null, BroadcastChannelImpl: null});
  assert.equal(opens, 1);

  // User manually navigates that cached tab to /classes; openStudioTab must evict it and open freshTab.
  staleTab.location.href = `${ORIGIN}/classes`;
  const result = await openStudioTab('/studio?view=teaching&assignment=a2', {win: classesWin, locks: null, BroadcastChannelImpl: null});
  assert.equal(opens, 2);
  assert.equal(result, freshTab);
});

test('openStudioTab serializes rapid double-clicks and coordinates simultaneous cross-tab cold launches', async () => {
  const FakeBroadcastChannel = createFakeBroadcastChannelClass();
  const locks = createCoordinatingLocks();
  const openedTabs = [];
  let studioListener = null;

  const createLauncherWindow = path => ({
    location: {href: `${ORIGIN}${path}`, origin: ORIGIN},
    open() {
      const tab = {
        closed: false,
        document: {hasFocus: () => false},
        location: {
          origin: ORIGIN,
          href: 'about:blank',
          replace(url) { this.href = new URL(url, ORIGIN).href; },
          assign(url) { this.href = new URL(url, ORIGIN).href; }
        },
        focus() {}
      };
      openedTabs.push(tab);
      // Simulate Studio finishing boot asynchronously, acquiring the active lock, and broadcasting studio-ready.
      setTimeout(() => {
        locks.held.add(`${STUDIO_LOCK_PREFIX}teacher-1`);
        studioListener = listenForStudioTabRequests({
          win: tab,
          BroadcastChannelImpl: FakeBroadcastChannel,
          getAccountId: () => 'teacher-1'
        });
      }, 15);
      return tab;
    }
  });

  const classesWin = createLauncherWindow('/classes');
  const libraryWin = createLauncherWindow('/library');
  const url1 = '/studio?view=teaching&tab=lessons&class=c1&unit=u1&unit_lesson=l1';
  const url2 = '/studio?view=teaching&tab=assignments&class=c1&unit=u1&assignment=a2';

  const statuses = [];
  const [firstResult, secondResult] = await Promise.all([
    openStudioTab(url1, {
      win: classesWin,
      locks,
      BroadcastChannelImpl: FakeBroadcastChannel,
      accountId: 'teacher-1',
      launchHoldMs: 500,
      timeoutMs: 200
    }),
    openStudioTab(url2, {
      win: libraryWin,
      locks,
      BroadcastChannelImpl: FakeBroadcastChannel,
      accountId: 'teacher-1',
      launchHoldMs: 500,
      timeoutMs: 200,
      onStatus: (message, info) => statuses.push({message, ...info})
    })
  ]);

  assert.equal(openedTabs.length, 1, 'simultaneous cold launchers must only open one Studio tab');
  assert.equal(firstResult, openedTabs[0]);
  assert.equal(secondResult, null);
  assert.equal(openedTabs[0].location.href, new URL(url2, ORIGIN).href);
  assert.equal(statuses.length, 1);
  assert.equal(statuses[0].status, 'navigated');

  // Same-window rapid double-click also reuses the single active Studio without spawning another window.
  await Promise.all([
    openStudioTab(url1, {win: classesWin, locks, BroadcastChannelImpl: FakeBroadcastChannel, accountId: 'teacher-1'}),
    openStudioTab(url2, {win: classesWin, locks, BroadcastChannelImpl: FakeBroadcastChannel, accountId: 'teacher-1'})
  ]);
  assert.equal(openedTabs.length, 1);

  studioListener?.close();
  locks.held.delete(`${STUDIO_LOCK_PREFIX}teacher-1`);
});

test('claimStudioWindowName and releaseStudioWindowName manage only STUDIO_TAB_NAME', () => {
  const fresh = {name: ''};
  claimStudioWindowName(fresh);
  assert.equal(fresh.name, STUDIO_TAB_NAME);
  releaseStudioWindowName(fresh);
  assert.equal(fresh.name, '');

  const custom = {name: 'custom-tab'};
  releaseStudioWindowName(custom);
  assert.equal(custom.name, 'custom-tab');
  claimStudioWindowName(custom);
  assert.equal(custom.name, STUDIO_TAB_NAME);
});

test('Edit in Studio callers, Studio entrypoint, and pending-work guards wire up PR 1 contract', () => {
  const preview = readFileSync(new URL('../web/classes-data/preview.js', import.meta.url), 'utf8');
  const studentClasses = readFileSync(new URL('../web/classes-data/student-classes-view.js', import.meta.url), 'utf8');
  const library = readFileSync(new URL('../web/teaching-library.js', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');
  const indexHtml = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  const discussion = readFileSync(new URL('../web/unit-discussion.js', import.meta.url), 'utf8');
  const written = readFileSync(new URL('../web/written-response.js', import.meta.url), 'utf8');
  const quiz = readFileSync(new URL('../web/quiz-student.js', import.meta.url), 'utf8');
  const recorder = readFileSync(new URL('../web/student-recorder.js', import.meta.url), 'utf8');

  assert.match(preview, /bindStudioLink\(/);
  assert.match(preview, /mountAuthoring\(/);
  assert.match(studentClasses, /openStudioTab\(url,\s*\{[\s\S]*accountId/);
  assert.match(library, /openStudioTab\(url,\s*\{accountId:/);
  assert.match(library, /hasPendingWork:/);

  assert.doesNotMatch(app, /^claimStudioWindowName\(\);$/m);
  assert.match(app, /listenForStudioTabRequests\(\{[\s\S]*isActiveOwner:[\s\S]*getCurrentHref:[\s\S]*canNavigate:\s*\(\)\s*=>\s*!hasPendingStudioWork\(\)/);
  assert.match(app, /hasPendingStudioWork/);
  assert.match(app, /switchStudioView[\s\S]*hasPendingStudioWork/);
  assert.match(app, /beforeunload[\s\S]*hasPendingStudioWork/);
  assert.match(app, /openCompanionTab/);
  assert.match(app, /onNavigateBack:\s*navigateBackFromDiscussion/);

  assert.match(indexHtml, /id="studio-library-options"[\s\S]*href="\/library\?type=lesson"\s+target="_blank"\s+rel="noopener"/);
  assert.match(indexHtml, /id="studio-library-options"[\s\S]*href="\/library\?type=class"\s+target="_blank"\s+rel="noopener"/);

  assert.match(discussion, /checkpointSubmitting/);
  assert.match(discussion, /reviewsSaving\.size/);
  assert.match(discussion, /onNavigateBack/);

  assert.match(written, /dataset\.pendingWork/);
  assert.match(written, /dataset\.sessionDirty/);
  assert.match(written, /dataset\.submitting/);
  assert.match(quiz, /dataset\.quizUnsaved/);
  assert.match(quiz, /dataset\.quizSubmitting/);
  assert.match(recorder, /dataset\.pendingWork/);
  assert.ok(STUDIO_LAUNCH_LOCK_PREFIX.startsWith('clipresponse:'));
});

test('canNavigateExistingStudioTab probes active Studio tab without focusing or navigating', async () => {
  const FakeBroadcastChannel = createFakeBroadcastChannelClass();
  let focusCalls = 0;
  let assignedUrls = [];
  let allowNav = true;
  const studioWin = {
    name: '',
    location: {
      origin: ORIGIN,
      href: `${ORIGIN}/studio?view=teaching&class=c1&unit=u1&assignment=a1`,
      assign(url) {
        assignedUrls.push(url);
      }
    },
    document: {hasFocus: () => false},
    focus() {
      focusCalls++;
    }
  };
  const listener = listenForStudioTabRequests({
    win: studioWin,
    BroadcastChannelImpl: FakeBroadcastChannel,
    getAccountId: () => 'teacher-1',
    canNavigate: () => allowNav
  });

  try {
    const callerWin = {location: {origin: ORIGIN}};
    // No active lock: returns true without waiting for channel response.
    const unlocked = await canNavigateExistingStudioTab('/studio?view=participating', {
      win: callerWin,
      locks: createLocks([]),
      BroadcastChannelImpl: FakeBroadcastChannel,
      accountId: 'teacher-1'
    });
    assert.equal(unlocked, true);

    const activeLocks = createLocks([`${STUDIO_LOCK_PREFIX}teacher-1`]);

    // Ready Studio tab: checkOnly returns true without calling focus() or location.assign().
    const ready = await canNavigateExistingStudioTab('/studio?view=participating', {
      win: callerWin,
      locks: activeLocks,
      BroadcastChannelImpl: FakeBroadcastChannel,
      accountId: 'teacher-1'
    });
    assert.equal(ready, true);
    assert.equal(focusCalls, 0);
    assert.deepEqual(assignedUrls, []);

    // Preserve target match: checkOnly also avoids focus/navigation.
    const preserved = await canNavigateExistingStudioTab('/studio', {
      win: callerWin,
      locks: activeLocks,
      BroadcastChannelImpl: FakeBroadcastChannel,
      accountId: 'teacher-1',
      preserveTarget: true
    });
    assert.equal(preserved, true);
    assert.equal(focusCalls, 0);
    assert.deepEqual(assignedUrls, []);

    // Busy Studio tab: returns false and reports busy error status.
    allowNav = false;
    const busyStatuses = [];
    const busyResult = await canNavigateExistingStudioTab('/studio?view=participating', {
      win: callerWin,
      locks: activeLocks,
      BroadcastChannelImpl: FakeBroadcastChannel,
      accountId: 'teacher-1',
      onStatus: (message, info) => busyStatuses.push({message, ...info})
    });
    assert.equal(busyResult, false);
    assert.equal(busyStatuses.length, 1);
    assert.equal(busyStatuses[0].status, 'busy');
    assert.equal(busyStatuses[0].isError, true);
    assert.equal(focusCalls, 0);
    assert.deepEqual(assignedUrls, []);

    // Locked without channel reply: returns false and reports locked error status.
    listener.close();
    const lockedStatuses = [];
    const lockedResult = await canNavigateExistingStudioTab('/studio?view=participating', {
      win: callerWin,
      locks: activeLocks,
      BroadcastChannelImpl: FakeBroadcastChannel,
      accountId: 'teacher-1',
      timeoutMs: 25,
      onStatus: (message, info) => lockedStatuses.push({message, ...info})
    });
    assert.equal(lockedResult, false);
    assert.equal(lockedStatuses.length, 1);
    assert.equal(lockedStatuses[0].status, 'locked');
    assert.equal(lockedStatuses[0].isError, true);
  } finally {
    listener.close();
  }
});

test('bindStudioLink intercepts unmodified primary clicks and delegates to openStudioTab', async () => {
  const FakeBroadcastChannel = createFakeBroadcastChannelClass();
  const locks = createLocks([`${STUDIO_LOCK_PREFIX}user-1`]);
  const assignedUrls = [];
  let focusCalls = 0;
  const studioWin = {
    name: '',
    location: {
      origin: ORIGIN,
      href: `${ORIGIN}/studio?view=teaching&class=c1`,
      assign(url) {
        assignedUrls.push(url);
      }
    },
    document: {hasFocus: () => true},
    focus() {
      focusCalls++;
    }
  };
  const studioListener = listenForStudioTabRequests({
    win: studioWin,
    BroadcastChannelImpl: FakeBroadcastChannel,
    getAccountId: () => 'user-1'
  });

  const listeners = new Map();
  let hrefValue = '/studio?view=participating&class=c2&tab=assignments';
  const callerWin = {location: {origin: ORIGIN}};
  const element = {
    ownerDocument: {defaultView: callerWin},
    getAttribute(attr) {
      if (attr === 'href') return hrefValue;
      return null;
    },
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
    removeEventListener(type, fn) {
      if (listeners.get(type) === fn) listeners.delete(type);
    }
  };

  let currentAccount = 'user-1';
  const unbind = bindStudioLink(element, {
    preserveTarget: false,
    allowSameTabFallback: false,
    getAccountId: () => currentAccount,
    locks,
    BroadcastChannelImpl: FakeBroadcastChannel
  });

  try {
    const click = listeners.get('click');
    assert.equal(typeof click, 'function');

    // Ignores Ctrl/Cmd/Shift/Alt/middle-clicks without preventing default.
    for (const ignored of [
      {button: 1, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false},
      {button: 0, metaKey: true, ctrlKey: false, shiftKey: false, altKey: false},
      {button: 0, metaKey: false, ctrlKey: true, shiftKey: false, altKey: false},
      {button: 0, metaKey: false, ctrlKey: false, shiftKey: true, altKey: false},
      {button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: true},
      {button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: true}
    ]) {
      let prevented = false;
      click({...ignored, preventDefault() { prevented = true; }});
      assert.equal(prevented, false);
    }
    assert.deepEqual(assignedUrls, []);

    // Ignores non-Studio target href without preventing default.
    hrefValue = '/classes';
    let classesPrevented = false;
    click({button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, preventDefault() { classesPrevented = true; }});
    assert.equal(classesPrevented, false);

    // Intercepts unmodified left click for dynamic Studio href.
    hrefValue = '/studio?view=participating&class=c2&tab=assignments';
    let studioPrevented = false;
    click({button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, preventDefault() { studioPrevented = true; }});
    assert.equal(studioPrevented, true);

    await new Promise(resolve => setTimeout(resolve, 25));
    assert.deepEqual(assignedUrls, ['/studio?view=participating&class=c2&tab=assignments']);
    assert.equal(focusCalls, 1);

    unbind();
    assert.equal(listeners.size, 0);
  } finally {
    studioListener.close();
  }
});

test('persistAccountMode preflights busy Studio tab before PUT and routes ready switches through studio-tab', async () => {
  const FakeBroadcastChannel = createFakeBroadcastChannelClass();
  const locks = createLocks([`${STUDIO_LOCK_PREFIX}user-7`]);
  let allowNav = false;
  const studioAssigned = [];
  const studioWin = {
    name: '',
    location: {
      origin: ORIGIN,
      href: `${ORIGIN}/studio?view=teaching`,
      assign(url) {
        studioAssigned.push(url);
      }
    },
    document: {hasFocus: () => false},
    focus() {}
  };
  const listener = listenForStudioTabRequests({
    win: studioWin,
    BroadcastChannelImpl: FakeBroadcastChannel,
    getAccountId: () => 'user-7',
    canNavigate: () => allowNav
  });

  try {
    const fetchCalls = [];
    const fetchImpl = async (url, init) => {
      fetchCalls.push({url, init});
      return {ok: true};
    };
    const callerAssigned = [];
    const callerWin = {
      location: {
        origin: ORIGIN,
        assign(url) {
          callerAssigned.push(url);
        }
      }
    };

    // Busy Studio tab blocks server preference mutation.
    const statuses = [];
    const blocked = await persistAccountMode('participating', {
      destination: '/studio?view=participating',
      accountId: 'user-7',
      reuseStudioTab: true,
      fetchImpl,
      win: callerWin,
      locks,
      BroadcastChannelImpl: FakeBroadcastChannel,
      onStatus: (message, info) => statuses.push({message, ...info})
    });
    assert.deepEqual(blocked, {status: 'blocked', switched: false});
    assert.equal(fetchCalls.length, 0);
    assert.deepEqual(studioAssigned, []);
    assert.equal(statuses[0].status, 'busy');
    assert.equal(statuses[0].isError, true);

    // Ready Studio tab saves view and navigates existing Studio tab.
    allowNav = true;
    const switched = await persistAccountMode('participating', {
      destination: '/studio?view=participating',
      accountId: 'user-7',
      reuseStudioTab: true,
      fetchImpl,
      win: callerWin,
      locks,
      BroadcastChannelImpl: FakeBroadcastChannel
    });
    assert.deepEqual(switched, {status: 'switched', switched: true});
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].url, '/api/lms/studio-view');
    assert.deepEqual(JSON.parse(fetchCalls[0].init.body), {view: 'participating'});
    assert.deepEqual(studioAssigned, ['/studio?view=participating']);
    assert.deepEqual(callerAssigned, []);

    // Non-reuse / onboarding redirect preserves direct location.assign.
    const onboarding = await persistAccountMode('participating', {
      destination: '/invite?code=0123456789abcdef0123456789abcdef',
      accountId: 'user-7',
      reuseStudioTab: false,
      fetchImpl,
      win: callerWin,
      locks,
      BroadcastChannelImpl: FakeBroadcastChannel
    });
    assert.deepEqual(onboarding, {status: 'navigated', switched: true});
    assert.deepEqual(callerAssigned, ['/invite?code=0123456789abcdef0123456789abcdef']);
  } finally {
    listener.close();
  }
});

test('PR 2 external callers wire bindStudioLink, preflight mode switches, modal brand close, and remove dead studentClassRow', () => {
  const preview = readFileSync(new URL('../web/classes-data/preview.js', import.meta.url), 'utf8');
  const libraryPage = readFileSync(new URL('../web/library-page.js', import.meta.url), 'utf8');
  const classLibraryUi = readFileSync(new URL('../web/class-library-ui.js', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');
  const invitation = readFileSync(new URL('../web/class-invitation.js', import.meta.url), 'utf8');
  const grant = readFileSync(new URL('../web/grant.js', import.meta.url), 'utf8');
  const classBrowser = readFileSync(new URL('../web/class-browser.js', import.meta.url), 'utf8');
  const accountMenu = readFileSync(new URL('../web/account-menu.js', import.meta.url), 'utf8');

  assert.match(accountMenu, /canNavigateExistingStudioTab/);
  assert.match(accountMenu, /reuseStudioTab:\s*true/);

  assert.match(preview, /onStatus:\s*reportStudioStatus/);
  assert.match(preview, /bindStudioLink\(\$\('classes-back'\)/);
  assert.match(preview, /bindStudioLink\(document\.querySelector\('\.portal-topbar a\.brand'\)/);

  assert.match(libraryPage, /onStatus:\s*reportStudioStatus/);
  assert.doesNotMatch(libraryPage, /canNavigateExistingStudioTab/);
  assert.doesNotMatch(libraryPage, /openLibraryItemInStudio/);
  assert.match(libraryPage, /onOpenStudio:\s*openLibraryAuthoring/);
  assert.match(libraryPage, /openStudioTab\('\/studio\?view=teaching'/);
  assert.match(libraryPage, /bindStudioLink\(document\.querySelector\('#teaching-library-page \.library-brand'\)/);

  assert.doesNotMatch(classLibraryUi, /from '\.\/studio-tab\.js'/);
  assert.doesNotMatch(classLibraryUi, /openStudioTab\(url,/);
  assert.doesNotMatch(classLibraryUi, /location\.assign\(url\)/);

  assert.match(app, /closest\?\.\('\.library-brand'\)[\s\S]*sharedResponseLibrary\?\.close\(\)/);

  assert.match(invitation, /bindStudioLink\(\$\('open-class'\)/);
  assert.match(invitation, /bindStudioLink\(document\.querySelector\('\.invite-back'\)/);
  assert.match(invitation, /openStudioTab\(destination\(result\.class_id\)/);
  assert.doesNotMatch(invitation, /location\.replace\(destination\(/);

  assert.match(grant, /^import \{mountAccountMenu\} from '\.\/account-menu\.js';/m);
  assert.match(grant, /bindStudioLink\(document\.querySelector\('\.portal-topbar a\[href="\/studio"\]'\)/);
  assert.match(grant, /bindStudioLink\(document\.querySelector\('\.portal-topbar a\.brand'\)/);
  assert.match(grant, /onStatus:\s*reportStudioStatus/);

  assert.doesNotMatch(classBrowser, /\bstudentClassRow\b/);
  assert.doesNotMatch(classBrowser, /\bitemsFor\b/);
});

test('isSameStudioTarget distinguishes nested library_node and library_workspace for the same library_entry', () => {
  assert.equal(
    isSameStudioTarget(
      `${ORIGIN}/studio?view=teaching&library_entry=lib-1&library_workspace=unit&library_node=node-a&tab=lessons`,
      '/studio?view=teaching&edit=1&from=library&library_entry=lib-1&library_workspace=unit&library_node=node-a&tab=lessons',
      ORIGIN
    ),
    true
  );
  assert.equal(
    isSameStudioTarget(
      `${ORIGIN}/studio?view=teaching&library_entry=lib-1&library_workspace=unit&library_node=node-a&tab=lessons`,
      '/studio?view=teaching&edit=1&from=library&library_entry=lib-1&library_workspace=unit&library_node=node-b&tab=lessons',
      ORIGIN
    ),
    false
  );
  assert.equal(
    isSameStudioTarget(
      `${ORIGIN}/studio?view=teaching&library_entry=lib-1&library_workspace=unit&library_node=node-a&tab=lessons`,
      '/studio?view=teaching&edit=1&from=library&library_entry=lib-1&library_workspace=class&library_node=node-a&tab=lessons',
      ORIGIN
    ),
    false
  );
});
