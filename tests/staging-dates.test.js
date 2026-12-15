import test from 'node:test';
import assert from 'node:assert/strict';
import {stagingGroups} from './classes-data/manual/staging-dates.mjs';
import {scheduleTimestamp} from '../shared/classes-data/schedule-dates.js';
import {isInactiveClass} from '../shared/classes-data/class-projection.js';

for (const instant of ['2026-12-31T23:59Z', '2027-01-01T00:01Z', '2028-02-29T12:00Z']) {
  test('staging class groups retain their lifecycle at ' + instant, () => {
    const now = Date.parse(instant);
    const groups = stagingGroups(now);
    assert.equal(groups.length, 5);
    for (const timezone of ['America/New_York', 'Pacific/Kiritimati', 'Pacific/Honolulu']) {
      const states = groups.map(({count, start, end}) => {
        assert.equal(count, 6);
        if (!start) return 'draft';
        const first = scheduleTimestamp(start, timezone);
        const last = scheduleTimestamp(end, timezone, true);
        assert.ok(first < last);
        if (isInactiveClass({publication_state: 'published', ends_at: last, units: []}, now)) return 'inactive';
        return first > now ? 'future' : 'current';
      });
      assert.deepEqual(states, ['draft', 'current', 'future', 'inactive', 'inactive']);
    }
  });
}
