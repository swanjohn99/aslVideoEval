import test from 'node:test';
import assert from 'node:assert/strict';
import {DEFAULT_VIDEO_RETENTION_DAYS,normalizeVideoRetentionDays,videoRetentionDeadline} from '../cloudflare/video-retention.js';

test('class video retention is 60 days by default and validates overrides',()=>{
  assert.equal(DEFAULT_VIDEO_RETENTION_DAYS,60);
  assert.equal(normalizeVideoRetentionDays(undefined),60);
  for(const days of [60,90,180,365,730]) assert.equal(normalizeVideoRetentionDays(String(days)),days);
  for(const days of [0,15,30,61,91,10000,'forever']) assert.throws(()=>normalizeVideoRetentionDays(days),RangeError);
});
test('retention is based on last media update, never view/play activity',()=>{
  const date=Date.parse('2026-10-01T00:00:00Z');
  assert.equal(videoRetentionDeadline(date),date+60*86400000);
  assert.equal(videoRetentionDeadline(date,180),date+180*86400000);
});
