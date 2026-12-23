import test from 'node:test';
import assert from 'node:assert/strict';
import {mountAuthoring} from '../../web/studio-authoring.js';

test('Read-only authoring mounts without an edit lock', async () => {
  const fields = new Map();
  const root = {
    hidden: true,
    inert: true,
    style: {top: '', removeProperty(k) { this[k] = ''; }},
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
    source: {accountId: 'teacher-1', workspace: 'lesson', documentId: 'doc-1', nodeId: 'node-1'},
    readOnly: true,
    canEdit: () => false,
    backLabel: 'Back',
    actions: {back: () => {}}
  });
  try {
    assert.equal(Boolean(session?.readOnly), true, 'RED-GREEN: read-only authoring opens without an edit lock');
  } finally {
    session?.dispose();
  }
});
