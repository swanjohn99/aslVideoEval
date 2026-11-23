import test from 'node:test';
import assert from 'node:assert/strict';
import {DEFAULT_VIDEO_RETENTION_DAYS,normalizeVideoRetentionDays,videoRetentionDeadline,videoRetentionStatus,cleanupExpiredVideos} from '../cloudflare/video-retention.js';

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

test('a D1 retention lookup error does not break playback or permit cleanup to delete R2 bytes',async()=>{
  const now=Date.parse('2026-11-22T20:00:00Z');
  const recent={id:'recent',object_key:'recent.webm',created_at:now-5*86400000};
  const old={id:'old',object_key:'old.webm',created_at:now-100*86400000};
  let deleted=0;
  const env={
    DB:{prepare:()=>({bind:()=>({
      first:async()=>{throw new Error('D1 lookup temporarily unavailable');},
      all:async()=>({results:[old]})
    })})},
    VIDEOS:{delete:async()=>{deleted++;}}
  };
  const originalError=console.error;
  console.error=()=>{};
  try {
    const recentStatus=await videoRetentionStatus(env,recent,now);
    assert.equal(recentStatus.lookupFailed,true);
    assert.equal(recentStatus.expired,false);
    assert.equal(recentStatus.days,60);
    const oldStatus=await videoRetentionStatus(env,old,now);
    assert.equal(oldStatus.lookupFailed,true);
    assert.equal(oldStatus.expired,true);
    const outcome=await cleanupExpiredVideos(env,now);
    assert.equal(outcome.deleted,0);
    assert.equal(deleted,0);
  } finally {console.error=originalError;}
});
