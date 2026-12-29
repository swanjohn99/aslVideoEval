import test from 'node:test';
import assert from 'node:assert/strict';
import {prototypeBanner} from '../../scripts/prototype-banner.mjs';
import {mountAccountMenu} from '../../web/account-menu.js';

function fakeElement(tag, doc) {
  const attrs = new Map();
  return {
    tagName: tag.toUpperCase(),
    ownerDocument: doc,
    dataset: {},
    className: '',
    textContent: '',
    title: '',
    hidden: false,
    disabled: false,
    open: false,
    children: [],
    classList: {add() {}},
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.get(k) ?? null; },
    removeAttribute(k) {
      attrs.delete(k);
      if (k === 'title') this.title = '';
    },
    append(...nodes) { this.children.push(...nodes); },
    replaceChildren(...nodes) { this.children = [...nodes]; },
    addEventListener() {},
    removeEventListener() {},
    contains() { return false; },
    focus() {}
  };
}

test('prototype indicator replaces sticky banner with yellow account button and tooltip', () => {
  const sha = 'a'.repeat(40);
  const time = '2026-12-19T23:00:00.000Z';

  const doc = {
    body: {dataset: {prototypeBuild: '1', prototypeCommit: sha, prototypeDeployed: time}},
    head: {append() {}},
    defaultView: {navigator: {}},
    querySelector: () => true,
    createElement(tag) { return fakeElement(tag, doc); },
    addEventListener() {},
    removeEventListener() {}
  };
  const host = fakeElement('div', doc);
  const menu = mountAccountMenu(host);
  const summary = host.children[0].children[0];
  assert.equal(
    summary.title,
    `PROTOTYPE — Experimental site · Commit ${sha} · Deployed ${time}`,
    'RED-GREEN: prototype indicator must expose prototype commit and deploy info on the account button tooltip'
  );
  menu.setUser({display_name: 'Test Educator', email: 'te@example.com'}, {teacher: true});
  assert.equal(summary.title, `PROTOTYPE — Experimental site · Commit ${sha} · Deployed ${time}`);
  menu.setUser(null);
  assert.equal(summary.title, '');

  // Without prototype metadata, no tooltip is set.
  doc.body.dataset = {};
  menu.setUser({display_name: 'Test Educator', email: 'te@example.com'}, {teacher: true});
  assert.equal(summary.title, '');
  menu.destroy();

  const out = prototypeBanner('<!doctype html><html><body><main></main></body></html>', sha, time);
  assert.equal(out.includes('data-prototype-banner'), false);
  assert.match(out, /data-prototype-build="1"/);
  assert.match(out, new RegExp(`data-prototype-commit="${sha}"`));
  assert.match(out, new RegExp(`data-prototype-deployed="${time}"`));
  assert.match(out, /#ffdf75/);
});
