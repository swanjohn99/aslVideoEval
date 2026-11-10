import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

test('arrangement failures restore controls and the popup has no manual shortcut setup', async () => {
  class Element {
    value = ''; textContent = ''; disabled = false; dataset = {}; children = []; listeners = {};
    addEventListener(name, listener) { this.listeners[name] = listener; }
    replaceChildren() { this.children = []; this.value = ''; }
    add(option) { this.children.push(option); if (this.children.length === 1) this.value = option.value; }
  }
  const ids = ['recorder-tabs', 'arrange-slide-tabs', 'arrangement-status', 'authorization-status', 'start', 'realign', 'restore'];
  const elements = Object.fromEntries(ids.map((id) => [id, new Element()]));
  let arrangeCallback;
  let arrangeMessage;
  const chrome = {
    runtime: { lastError: null, sendMessage(message, callback) {
      if (message.type === 'extension-arrange') { arrangeMessage = message; arrangeCallback = callback; return; }
      callback({ ok: true, value: {
        slidesTabs: [{ id: 12, title: '<img src=x onerror=alert(1)>', active: true }],
        recorderTabs: [{ id: 20, title: 'Recorder', active: false }],
        arrangement: { slideTabId: 12, recorderTabId: 20, status: 'arranged', message: 'Page arranged.' },
      } });
    } },
    tabs: { async query() { return [{ id: 12 }]; } },
    storage: { onChanged: { addListener() {} } },
  };
  const document = { querySelector(selector) { return elements[selector.slice(1)]; } };
  const source = await readFile(new URL('./popup.js', import.meta.url), 'utf8');
  const html = await readFile(new URL('./popup.html', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /innerHTML|chrome:\/\/extensions\/shortcuts|get-shortcuts/);
  assert.doesNotMatch(html, /Customize|Unassigned/);
  assert.match(html, /id="start"[^>]*>Start</);
  assert.match(html, /Start \/ stop/);
  assert.match(html, /Ctrl Shift X/);
  assert.match(html, /Mac Control Shift A/);
  assert.match(html, /Mac Control Shift F/);
  vm.runInNewContext(source, {
    chrome, document, setTimeout, clearTimeout,
    Option: class extends Element { constructor(label, value) { super(); this.textContent = label; this.value = value; } },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(elements['arrange-slide-tabs'].children[0].textContent, '<img src=x onerror=alert(1)>');
  assert.equal(elements['authorization-status'].dataset.state, 'ready');
  assert.match(elements['authorization-status'].textContent, /authorized/);
  assert.equal(elements.start.disabled, false);

  const pending = elements.start.listeners.click();
  assert.equal(elements.start.disabled, true);
  assert.deepEqual({ ...arrangeMessage }, { type: 'extension-arrange', recorderTabId: 20, slideTabId: 12 });
  arrangeCallback({ ok: false, error: 'Exit Chrome fullscreen, then try again.' });
  await pending;
  assert.equal(elements['arrangement-status'].textContent, 'Exit Chrome fullscreen, then try again.');
  assert.equal(elements.start.disabled, false);
  assert.equal(elements.realign.disabled, false);
  assert.equal(elements.restore.disabled, false);
});
