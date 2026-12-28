import assert from 'node:assert/strict';

// Diagnostic evidence from the local test process. A reviewer still evaluates the assertion.
export function outcome(t, actual, expected, description) {
  const id = /^\[([\d]+-[a-z0-9-]+)\] /.exec(t.name)?.[1];
  assert.ok(id && typeof description === 'string' && description.trim(), 'Expected a named rapid outcome');
  assert.deepEqual(actual, expected, description);
  t.diagnostic('rapid outcome:'+id+':'+description);
}
