import test from 'node:test';
import assert from 'node:assert/strict';
import {getEventListeners} from 'node:events';
import {listenForStudioTabRequests, STUDIO_TAB_NAME} from '../../web/studio-tab.js';

function studio() {
  const win = new EventTarget();
  const channels = [], statuses = [], navigation = [];
  const origin = 'https://example.invalid';
  win.location = {origin, href: origin + '/studio?view=teaching', assign: url => navigation.push(url)};
  class Channel extends EventTarget {
    constructor() { super(); channels.push(this); }
    closes = 0;
    close() { this.closes++; }
    postMessage(data) { if (data.type === 'studio-open-ack') statuses.push(data.status); }
  }
  const open = (BroadcastChannelImpl = Channel) => listenForStudioTabRequests({
    win, BroadcastChannelImpl, getAccountId: () => 'teacher', canNavigate: () => !win.draft,
  });
  return {win, open, channels, statuses, navigation};
}

test('Studio refuses busy navigation, cancels old requests and navigates only after saving', () => {
  const {win, open, channels, statuses, navigation} = studio();
  const url = '/studio?view=teaching&tab=assignments&assignment=next';
  const request = channel => channel.dispatchEvent(new MessageEvent('message', {
    data: {type: 'studio-open-request', requestId: 'request', accountId: 'teacher', url},
  }));
  const first = open();
  win.draft = 'unfinished feedback';
  request(channels[0]);
  assert.deepEqual(statuses, ['busy']);
  assert.deepEqual(navigation, []);
  first.close();
  open();
  assert.equal(win.draft, 'unfinished feedback');
  win.draft = '';
  request(channels[0]);
  request(channels[1]);
  win.dispatchEvent(new Event('pagehide'));
  request(channels[1]);
  assert.deepEqual(statuses, ['busy', 'navigated']);
  assert.deepEqual(navigation, [url]);
  assert.deepEqual(channels.map(channel => channel.closes), [1, 1]);
  assert.equal(win.name, '');
});

test('explicit Studio close releases pagehide and message handlers on every registration', () => {
  const {win, open, channels} = studio();
  for (let i = 0; i < 3; i++) {
    const listener = open();
    assert.equal(getEventListeners(win, 'pagehide').length, 1);
    listener.close();
    assert.equal(getEventListeners(win, 'pagehide').length, 0);
    assert.equal(getEventListeners(channels[i], 'message').length, 0);
    assert.equal(channels[i].closes, 1);
  }
});

test('repeated close cannot release a replacement Studio name, even without a usable channel', () => {
  const {win, open} = studio();
  for (const impl of [undefined, null, class {constructor() { throw Error('unavailable'); }}]) {
    const old = open(impl);
    old.close();
    const replacement = open();
    old.close();
    assert.equal(win.name, STUDIO_TAB_NAME);
    replacement.close();
    assert.equal(win.name, '');
  }
});
