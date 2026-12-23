import test from 'node:test';
import assert from 'node:assert/strict';
import {mountAuthoring} from '../../web/studio-authoring.js';

test('Embedded authoring offsets itself below the prototype environment banner', async t => {
  const prevResizeObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
  t.after(() => {
    if (prevResizeObserver === undefined) delete globalThis.ResizeObserver;
    else globalThis.ResizeObserver = prevResizeObserver;
  });

  const fields = new Map();
  const root = {
    hidden: true,
    inert: true,
    style: {top: '', removeProperty(k) { this[k] = ''; }},
    ownerDocument: {
      querySelector: sel => sel === 'body > aside[aria-label="Prototype environment"]'
        ? {getBoundingClientRect: () => ({height: 44})}
        : null
    },
    querySelector(selector) {
      if (!fields.has(selector)) {
        const el = new EventTarget();
        el.textContent = '';
        el.focus = () => {};
        fields.set(selector, el);
      }
      return fields.get(selector);
    }
  };
  const session = await mountAuthoring(root, {
    source: {accountId: 'teacher-1', workspace: 'class', documentId: 'doc-1', nodeId: 'node-1'},
    canEdit: () => true,
    locks: {request: async (name, opts, cb) => cb({name})},
    backLabel: 'Back',
    actions: {back: () => {}}
  });
  try {
    assert.equal(root.style.top, '44px', 'RED-GREEN: mountAuthoring offsets embedded Studio below prototype banner');
  } finally {
    session?.dispose();
  }
});
