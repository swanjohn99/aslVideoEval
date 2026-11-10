import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('./layout-keys.js', import.meta.url), 'utf8');

function load({ enabled = true, reject = false, embeddedMedia = false, platform = 'Win32' } = {}) {
  let listener;
  let changed;
  let consumed = 0;
  const sent = [];
  const chrome = {
    storage: { onChanged: { addListener(handler) { changed = handler; } } },
    runtime: {
      id: 'test-extension', lastError: null,
      onMessage: { addListener() {} },
      sendMessage(message, callback) {
        sent.push(message);
        if (message.type === 'recorder-keyboard-enabled') callback({ ok: true, value: enabled });
        else if (reject) return Promise.reject(new Error('Extension context invalidated.'));
        else callback({ ok: true, value: { commandId: message.commandId, status: 'succeeded' } });
      },
    },
  };
  const window = { addEventListener(name, handler) { if (name === 'keydown') listener = handler; } };
  window.top = embeddedMedia ? {} : window;
  const document = { documentElement: null, addEventListener() {}, querySelector() { return embeddedMedia ? {} : null; } };
  runInNewContext(source, { window, document, chrome, navigator: { platform }, Date, Math, setTimeout, clearTimeout });
  const press = (overrides = {}) => {
    const pressedKey = overrides.key ?? '1';
    const derivedCode = /^[1-4]$/.test(pressedKey) ? `Digit${pressedKey}` : `Key${pressedKey.toUpperCase()}`;
    const event = {
      key: pressedKey, code: overrides.code ?? derivedCode, keyCode: overrides.keyCode ?? pressedKey.toUpperCase().charCodeAt(0), ctrlKey: false, shiftKey: false, altKey: false, metaKey: false,
      defaultPrevented: false, repeat: false, isComposing: false, composedPath: () => [],
      preventDefault() { consumed += 1; }, stopImmediatePropagation() {}, ...overrides,
    };
    listener(event);
  };
  return { sent, press, changed, consumed: () => consumed, setEnabled(value) { enabled = value; } };
}

test('captures Windows Ctrl+Shift+2–3 without intercepting endpoint or modified keys', () => {
  const page = load();
  for (const key of ['2', '3']) page.press({ key, ctrlKey: true, shiftKey: true });
  page.press({ key: '@', code: 'Digit2', ctrlKey: true, shiftKey: true });
  for (const overrides of [
    { key: ' ' }, { key: 'ArrowRight' }, { key: '5' }, { key: 'R', repeat: true }, { key: 'R', isComposing: true },
    { key: 'R', keyCode: 229 }, { key: 'R', ctrlKey: true }, { key: 'P', metaKey: true },
    { key: '1', ctrlKey: true, shiftKey: true }, { key: '4', ctrlKey: true, shiftKey: true },
    { key: '5', code: 'Digit5', metaKey: true, shiftKey: true }, { key: '6', code: 'Digit6', metaKey: true, shiftKey: true }, { key: '9', code: 'Digit9', metaKey: true, shiftKey: true },
    { key: '2' }, { key: '2', ctrlKey: true }, { key: '2', ctrlKey: true, shiftKey: true, altKey: true },
    { key: '2', ctrlKey: true, shiftKey: true, composedPath: () => [{ matches: (selector) => selector.includes('input') }] },
    { key: '3', ctrlKey: true, shiftKey: true, composedPath: () => [{ matches: (selector) => selector.includes('video') }] },
  ]) page.press(overrides);
  assert.deepEqual(page.sent.filter(({ type }) => type === 'recorder-key-command').map(({ key }) => key), ['2', '3', '2']);
  assert.equal(page.consumed(), 3);
});

test('captures macOS Control+Shift+S/D and rejects the old Command+Shift+7/8 keys', () => {
  const page = load({ platform: 'MacIntel' });
  for (const key of ['S', 'D']) page.press({ key, code: `Key${key}`, ctrlKey: true, shiftKey: true });
  for (const key of ['7', '8']) page.press({ key, code: `Digit${key}`, metaKey: true, shiftKey: true });
  for (const key of ['2', '3']) page.press({ key, code: `Digit${key}`, ctrlKey: true, shiftKey: true });
  for (const key of ['A', 'F']) page.press({ key, code: `Key${key}`, ctrlKey: true, shiftKey: true });
  assert.deepEqual(page.sent.filter(({ type }) => type === 'recorder-key-command').map(({ key }) => key), ['2', '3']);
  assert.equal(page.consumed(), 2);
});

test('disables capture when the arranged-page registration is unavailable', async () => {
  const page = load({ reject: true });
  page.press({ key: '2', ctrlKey: true, shiftKey: true });
  await new Promise((resolve) => setImmediate(resolve));
  page.press({ key: '2', ctrlKey: true, shiftKey: true });
  assert.equal(page.consumed(), 1);

  const disabled = load({ enabled: false });
  disabled.press({ key: '2', ctrlKey: true, shiftKey: true });
  assert.equal(disabled.consumed(), 0);
});

test('does not intercept keys inside an embedded media frame', () => {
  const frame = load({ embeddedMedia: true });
  for (const key of ['2', '3']) frame.press({ key, ctrlKey: true, shiftKey: true });
  assert.equal(frame.consumed(), 0);
  assert.equal(frame.sent.filter(({ type }) => type === 'recorder-key-command').length, 0);
});
