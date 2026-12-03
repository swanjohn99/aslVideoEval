import test from 'node:test';
import assert from 'node:assert/strict';
import {contentLifecycleControls, publicationStatus} from '../web/content-lifecycle-controls.js';

class Element {
  constructor(tag) { this.tag = tag; this.children = []; this.dataset = {}; this.attributes = {}; this.listeners = {}; this.classList = {add() {}}; }
  append(...children) { this.children.push(...children); }
  setAttribute(key, value) { this.attributes[key] = value; }
  addEventListener(key, value) { this.listeners[key] = value; }
  showModal() { this.open = true; }
  close() { this.open = false; this.listeners.close?.(); }
  remove() {}
  focus() { this.focused = true; }
}
const course = {id: 'course', schedule_timezone: 'UTC'};
const item = {id: 'item', title: 'Example', unit_id: 'unit', publication_state: 'published', lifecycle_revision: 3};
const textOf = element => [element.textContent || '', ...element.children.map(textOf)].join(' ');
const snapshot = kind => ({item: {...item, kind}, hierarchy_revision: 7, subtree_summary: {[kind]: 1}, descendants: []});
const labels = elements => elements.map(el => el.textContent);

test('all four teacher row kinds have visible primary actions and a secondary disclosure', async () => {
  const old = globalThis.document;
  globalThis.document = {body: new Element('body'), createElement: tag => new Element(tag)};
  try {
    for (const kind of ['class', 'unit', 'lesson', 'assignment']) {
      const row = contentLifecycleControls({kind, item, course, request: async () => snapshot(kind)});
      const [status, group] = row.children;
      assert.match(textOf(status), /Start:/);
      assert.doesNotMatch(textOf(status), /Published/);
      assert.equal(row.attributes.role, 'group');
      assert.equal(row.dataset.scheduleUnit, kind === 'unit' ? item.id : item.unit_id);
      const [draft, publish, close, schedule, menu] = group.children;
      assert.deepEqual(labels([draft, close, schedule]), ['Move to Draft', 'Close for Submission', 'Schedule']);
      assert.ok([draft, close, schedule].every(el => el.tag === 'button' && el.type === 'button'));
      assert.equal(publish.tag, 'span');
      assert.equal(publish.dataset.lifecycleState, 'publish');
      assert.match(textOf(publish), /✓ Published/);
      assert.equal(publish.children[0].attributes['aria-hidden'], 'true');
      assert.equal(publish.onclick, undefined);
      assert.equal(menu.tag, 'details');
      assert.deepEqual(labels(menu.children[1].children), ['Delete', ...(['class', 'unit'].includes(kind) ? ['Publish All'] : [])]);
      menu.open = true;
      menu.listeners.keydown({key: 'Escape', preventDefault() {}, stopPropagation() {}});
      assert.equal(menu.open, false);
      assert.equal(menu.children[0].focused, true);
    }
  } finally { globalThis.document = old; }
});

test('status distinguishes draft, scheduled and elapsed local cutoffs', () => {
  assert.equal(publicationStatus({...item, publication_state:'draft'}, 'class', 100), 'Draft');
  assert.equal(publicationStatus({...item, starts_at:200}, 'unit', 100), 'Published · Scheduled');
  assert.equal(publicationStatus({...item, schedule_starts_at:10, closes_at:100}, 'assignment', 100), 'Closed for submission');
  assert.equal(publicationStatus({...item, starts_at:10}, 'lesson', 100), 'Published');
});

test('draft, closed and scheduled rows expose status without losing meaningful actions', () => {
  const old = globalThis.document;
  globalThis.document = {body: new Element('body'), createElement: tag => new Element(tag)};
  try {
    for (const kind of ['class', 'unit', 'lesson', 'assignment']) {
      const now = Date.now();
      const startKey = kind === 'assignment' ? 'schedule_starts_at' : 'starts_at';
      const endKey = kind === 'assignment' ? 'closes_at' : 'ends_at';
      for (const [variant, state, label, actions] of [
        [{publication_state:'draft'}, 'draft', 'Draft', ['Publish', 'Close for Submission']],
        [{[endKey]:now-10000}, 'close', 'Closed for submission', ['Move to Draft', 'Publish']],
        [{[startKey]:now+86400000}, 'publish', 'Published · Scheduled', ['Move to Draft', 'Publish now', 'Close for Submission']]
      ]) {
        const row = contentLifecycleControls({kind, item:{...item,...variant}, course, request:async()=>snapshot(kind), showStatus:false, showSchedule:false});
        assert.equal(row.children.length, 1);
        const children = row.children[0].children;
        const indicator = children.find(el => el.dataset.lifecycleState);
        assert.equal(indicator.tag, 'span');
        assert.equal(indicator.dataset.lifecycleState, state);
        assert.equal(indicator.children[1].textContent, label);
        assert.equal(indicator.onclick, undefined);
        assert.deepEqual(labels(children.filter(el => el.tag === 'button')), actions);
      }
    }
  } finally { globalThis.document = old; }
});

test('primary actions respect unsaved edits and use fenced immutable publish and close commands', async () => {
  const old = globalThis.document;
  globalThis.document = {body: new Element('body'), createElement: tag => new Element(tag)};
  try {
    let allowed = false, reads = 0, changes = 0;
    const posts = [];
    const request = async (path, options) => {
      assert.equal(path, '/api/content/class/item/lifecycle');
      if (!options) { reads++; return snapshot('class'); }
      posts.push(options.body);
      if (posts.length === 1) throw new Error('Network unavailable');
      return {};
    };
    const row = contentLifecycleControls({kind:'class', item:{...item, publication_state:'draft'}, course, request, beforeChange: () => allowed, onChange: () => changes++});
    const [, publish, close, , menu] = row.children[1].children;
    await publish.onclick();
    assert.equal(reads, 0);
    allowed = true;
    await publish.onclick();
    const form = document.body.children.at(-1).children[0];
    assert.match(textOf(form), /starts stay unchanged/);
    assert.match(textOf(form), /remain drafts/);
    await form.onsubmit({preventDefault() {}});
    assert.equal(form.children.at(-1).children.at(-1).textContent, 'Retry same command');
    await form.onsubmit({preventDefault() {}});
    assert.equal(posts[0], posts[1]);
    assert.equal(JSON.parse(posts[0]).expected_revision, 3);
    assert.equal(JSON.parse(posts[0]).expected_hierarchy_revision, 7);
    assert.equal(JSON.parse(posts[0]).action, 'publish');
    assert.equal(JSON.parse(posts[0]).recursive, undefined);
    await close.onclick();
    const closing = document.body.children.at(-1).children[0];
    assert.match(textOf(closing), /server timestamp/);
    assert.match(textOf(closing), /due dates and grace periods remain unchanged/);
    await closing.onsubmit({preventDefault() {}});
    assert.equal(JSON.parse(posts[2]).action, 'close');
    assert.equal(JSON.parse(posts[2]).schedule, undefined);
    await menu.children[1].children[1].onclick();
    const recursive = document.body.children.at(-1).children[0];
    await recursive.onsubmit({preventDefault() {}});
    assert.equal(JSON.parse(posts[3]).recursive, true);
    assert.equal(changes, 3);
  } finally { globalThis.document = old; }
});
