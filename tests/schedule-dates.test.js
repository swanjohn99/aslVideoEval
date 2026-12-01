import test from 'node:test';
import assert from 'node:assert/strict';
import {scheduleTimestamp,scheduleDate,displayScheduleDate,normalizeScheduleTimezone,normalizeDeadlineTime,submissionDeadlineLabel} from '../web/schedule-dates.js';
import {DEFAULT_CLASS_WEEKS, DEFAULT_UNIT_WEEKS, inclusiveEndDate, wholeScheduleWeeks} from '../web/schedule-dates.js';
import {createScheduleEditor} from '../web/schedule-editor.js';
import {openContentLifecycleAction, lifecycleScheduleText} from '../web/content-lifecycle-controls.js';
test('fixed class timezone and daylight saving offsets',()=>{
  assert.equal(scheduleTimestamp('2027-01-11','America/New_York'),Date.UTC(2027,0,11,6));
  assert.equal(scheduleTimestamp('2027-05-21','America/New_York',true),Date.UTC(2027,4,22,4));
  assert.equal(scheduleTimestamp('2027-03-14','America/New_York'),Date.UTC(2027,2,14,6));
  assert.equal(scheduleTimestamp('2027-03-14','America/New_York',true),Date.UTC(2027,2,15,4));
  assert.equal(scheduleTimestamp('2027-11-07','America/New_York'),Date.UTC(2027,10,7,5));
  assert.equal(scheduleTimestamp('2027-11-07','America/New_York',true),Date.UTC(2027,10,8,5));
  assert.equal(scheduleTimestamp('2027-05-21','Asia/Kolkata'),Date.UTC(2027,4,20,19,30));
  assert.equal(normalizeScheduleTimezone('Asia/Kolkata'),'Asia/Kolkata');
  assert.equal(displayScheduleDate(Date.UTC(2027,4,22,4),'America/New_York',true),'05/21/2027');
  assert.equal(scheduleDate(Date.UTC(2027,0,11,6),'America/New_York'),'2027-01-11');
  assert.throws(()=>scheduleTimestamp('2027-02-30','UTC'));
  assert.throws(()=>scheduleTimestamp(123456,'UTC'));
  assert.throws(()=>normalizeScheduleTimezone('not/a-zone'));
});

test('configurable submission deadlines follow the class timezone and daylight saving',()=>{
  assert.equal(scheduleTimestamp('2027-01-11','America/New_York',true,'17:00'),Date.UTC(2027,0,11,22));
  assert.equal(scheduleTimestamp('2027-05-21','America/New_York',true,'17:00'),Date.UTC(2027,4,21,21));
  assert.equal(scheduleDate(Date.UTC(2027,4,21,21),'America/New_York',true),'2027-05-21');
  assert.equal(submissionDeadlineLabel('17:00','America/New_York',Date.UTC(2027,0,11)),'Submission at 5 PM (EST)');
  assert.equal(submissionDeadlineLabel('17:00','America/New_York',Date.UTC(2027,4,21)),'Submission at 5 PM (EDT)');
  assert.throws(()=>normalizeDeadlineTime('25:00'));
});

test('shared week helpers count inclusive dates without DST or device timezone drift', () => {
  assert.equal(DEFAULT_CLASS_WEEKS, 16);
  assert.equal(DEFAULT_UNIT_WEEKS, 2);
  assert.equal(inclusiveEndDate('2027-01-11', DEFAULT_CLASS_WEEKS), '2027-05-02');
  assert.equal(inclusiveEndDate('2027-03-08', DEFAULT_UNIT_WEEKS), '2027-03-21');
  assert.equal(inclusiveEndDate('2028-02-26', 1), '2028-03-03');
  assert.equal(wholeScheduleWeeks('2027-01-11', '2027-05-02'), 16);
  assert.equal(wholeScheduleWeeks('2027-03-08', '2027-03-21'), 2);
  assert.equal(wholeScheduleWeeks('2027-03-08', '2027-03-22'), null);
  assert.equal(wholeScheduleWeeks('2027-03-08', null), null);
  assert.equal(wholeScheduleWeeks('2027-03-08', '2027-03-07'), null);
  assert.throws(() => inclusiveEndDate('2027-02-30', 2));
  assert.throws(() => inclusiveEndDate('2027-01-01', 1.5));
});

// Small DOM double for the editor contract and command-flow regressions.
// Real-browser native validation and layout still need browser verification.
class Element {
  constructor(tag) {
    this.tag = tag; this.children = []; this.textContent = '';
    this.disabled = false; this.value = ''; this.listeners = {};
    this.attributes = {};
  }
  get value() { return this._value; }
  set value(value) { this._value = String(value); }
  append(...children) {
    for (const child of children) {
      if (child.tag === '#fragment') this.children.push(...child.children.splice(0));
      else this.children.push(child);
    }
  }
  replaceChildren() { this.children = []; }
  setAttribute(key, value) { this.attributes[key] = value; }
  addEventListener(key, fn) { this.listeners[key] = fn; }
  checkValidity() {
    if (this.disabled || this.type !== 'number') return true;
    return String(this.value) !== '' && Number.isInteger(Number(this.value)) &&
      Number(this.value) >= Number(this.min) && Number(this.value) <= Number(this.max);
  }
  showModal() { this.open = true; }
  close() { this.open = false; this.listeners.close?.(); }
  remove() {}
}
function mockDocument() {
  return {body: new Element('body'), createElement: tag => new Element(tag),
    createDocumentFragment: () => new Element('#fragment')};
}
const inputsOf = element => element.children.filter(child => child.tag === 'label').map(label => label.children[0]);
const assignment = {
  id: 'a', kind: 'assignment', title: 'Assignment', lifecycle_revision: 2,
  starts_at: scheduleTimestamp('2027-03-08', 'UTC'),
  due_at: scheduleTimestamp('2027-03-21', 'UTC', true),
  closes_at: scheduleTimestamp('2027-03-18', 'UTC', true),
  grace_days: 3, end_origin: 'manual_close', submission_settings_configured: true
};

test('schedule editor preserves wire keys, unchanged/manual cutoff and date clearing', () => {
  const old = globalThis.document; globalThis.document = mockDocument();
  try {
    const editor = createScheduleEditor({item: assignment, timezone: 'UTC'});
    const [start, due, grace] = inputsOf(editor.element);
    assert.deepEqual(editor.changedPatch(), {});
    assert.equal(due.value, '2027-03-21');
    assert.equal(editor.validate(), true);
    assert.match(lifecycleScheduleText(assignment, 'UTC'), /manual early cutoff/);
    due.value = ''; grace.value = '5';
    assert.deepEqual(editor.changedPatch(), {due: null, grace_days: 5});
    grace.value = '-1';
    assert.equal(editor.validate(), false);
    editor.setDisabled(true);
    assert.ok([start, due, grace].every(input => input.disabled));
    assert.equal(editor.validate(), true);
    editor.setDisabled(false);
    assert.equal(editor.validate(), false);
    grace.value = '3'; due.value = '2027-03-21';
    assert.deepEqual(editor.changedPatch(), {});
    for (const kind of ['class', 'unit', 'lesson']) {
      const item = {...assignment, kind, ends_at: assignment.due_at, submission_settings_configured: false};
      const e = createScheduleEditor({item, timezone: 'UTC'});
      assert.deepEqual(e.changedPatch(), kind === 'class' ? {timezone: 'UTC', deadline_time: '00:00'} : {});
      assert.deepEqual(e.changedPatch({...item, submission_settings_configured: true}), {});
      const [startField, endField] = inputsOf(e.element);
      endField.value = '';
      assert.deepEqual(e.changedPatch({...item, submission_settings_configured: true}), {end: null});
      startField.value = '2027-03-09'; startField.listeners.input();
      assert.match(e.element.children.at(-1).children[0].textContent, /moves 1 calendar days/);
    }
  } finally { globalThis.document = old; }
});

test('schedule commands retain original edits, refresh fences, and retry verbatim', async () => {
  const old = globalThis.document; globalThis.document = mockDocument();
  try {
    const base = {item: assignment, hierarchy_revision: 4, subtree_summary: {assignment: 1}, descendants: []};
    const fresh = {...base, item: {...assignment, lifecycle_revision: 3}, hierarchy_revision: 5};
    const posts = []; let gets = 0, saved = 0;
    const request = async (path, options) => {
      assert.equal(path, '/api/content/assignment/a/lifecycle');
      if (!options) return gets++ ? fresh : base;
      posts.push(options.body);
      if (posts.length === 1) throw Object.assign(new Error('Revision conflict'), {status: 409});
      if (posts.length === 2) throw new Error('Network error');
      return {};
    };
    await openContentLifecycleAction({kind: 'assignment', id: 'a', course: {schedule_timezone: 'UTC'}, request, onChange: () => saved++});
    const dialog = document.body.children[0], form = dialog.children[0];
    const fields = inputsOf(form);
    fields[1].value = '2027-03-22';
    const [cancel, reload, save] = form.children.at(-1).children;
    const submit = () => form.onsubmit({preventDefault() {}});
    await submit();
    assert.deepEqual(JSON.parse(posts[0]).schedule, {due: '2027-03-22'});
    assert.equal(JSON.parse(posts[0]).expected_revision, 2);
    assert.equal(reload.hidden, false);
    assert.equal(fields[1].value, '2027-03-22');
    await reload.onclick();
    await submit();
    assert.equal(JSON.parse(posts[1]).expected_revision, 3);
    assert.equal(JSON.parse(posts[1]).expected_hierarchy_revision, 5);
    assert.deepEqual(JSON.parse(posts[1]).schedule, {due: '2027-03-22'});
    assert.equal(save.textContent, 'Retry same command');
    assert.ok(fields.every(input => input.disabled));
    await submit();
    assert.equal(posts[2], posts[1]);
    assert.equal(saved, 1);
    assert.equal(dialog.open, false);
    assert.equal(cancel.disabled, false);
  } finally { globalThis.document = old; }
});
