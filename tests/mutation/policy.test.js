import test from 'node:test';
import assert from 'node:assert/strict';
import {canParticipate} from '../../shared/classes-data/model.js';
import {protectedContentChanged} from '../../shared/classes-data/protected-instructions.js';
import {planAssignmentSync} from '../../web/classes-data/assignment-splits.js';

const START = Date.UTC(2032, 0, 10, 12);
const END = START + 86400000;
function fixture() {
  const item = {id: 'assignment', type: 'assignment', publication_state: 'published',
    starts_at: null, ends_at: null, grace_days: 0, closes_at: END, close_origin: 'scheduled',
    library_id: 'library', reuse_mode: 'link', group_id: 'assignment', version: 1,
    predecessor_id: null, comments: [{id: 'instruction', purpose: 'instruction', status: 'published', content: {richText: [{type: 'text', text: 'Original'}]}}]};
  const unit = {id: 'unit', publication_state: 'published', starts_at: null, ends_at: null, items: [item]};
  const course = {id: 'class', publication_state: 'published', timezone: 'UTC', starts_at: START, ends_at: END, units: [unit]};
  return {course, unit, item};
}

test('mutation pilot: participation requires membership, eligibility and published ancestors', () => {
  const data = fixture();
  const allowed = {...data, membership: true, eligible: true, now: START};
  assert.equal(canParticipate({...allowed, membership: false}), false, 'nonmember is denied');
  assert.equal(canParticipate(allowed), true, 'authorized student is allowed');
  assert.equal(canParticipate({...allowed, eligible: false}), false, 'ineligible student is denied');
  for (const node of ['course', 'unit', 'item']) {
    const hidden = structuredClone(allowed);
    hidden[node].publication_state = 'draft';
    assert.equal(canParticipate(hidden), false, node + ' draft denies participation');
  }
});

test('mutation pilot: start is inclusive and deadline is exclusive', () => {
  const allowed = {...fixture(), membership: true, eligible: true};
  for (const [now, expected] of [[START - 1, false], [START, true], [END - 1, true], [END, false], [END + 1, false]]) {
    assert.equal(canParticipate({...allowed, now}), expected, 'boundary ' + now);
  }
});

test('mutation pilot: changed published instructions are protected and original accepted work survives splitting', async () => {
  const {course: before} = fixture();
  const accepted = structuredClone(before);
  const candidate = structuredClone(before);
  candidate.units[0].items[0].comments[0].content.richText[0].text = 'Updated';
  assert.equal(protectedContentChanged(before, candidate), true, 'published instruction change is detected');
  const ops = await planAssignmentSync(before, candidate, async () => [{id: 'assignment', authorized: ['a', 'b'], started: ['a'], retained: true}], START, () => 'replacement');
  assert.equal(ops[0].type, 'split');
  assert.equal(candidate.units[0].items.length, 2);
  assert.deepEqual(candidate.units[0].items[0].comments, accepted.units[0].items[0].comments, 'original instructions survive');
  assert.equal(candidate.units[0].items[1].comments[0].content.richText[0].text, 'Updated');
  assert.deepEqual(before, accepted, 'accepted input remains untouched');
});
