import test from 'node:test';
import assert from 'node:assert/strict';
import {videoRetentionStatus,cleanupExpiredVideos,DAY_MS} from '../cloudflare/video-retention.js';
const now=Date.parse('2026-11-22T00:00:00Z');
function db({days=60,library=false,instructional=false,assets=[]}={}) {
  const statements=[];
  return {
    statements,
    prepare(sql) {
      const values=[];
      const stmt={
        bind(...params){values.push(...params);return this},
        async first(){
          statements.push({sql,values,method:'first'});
          if(sql.includes('workspace_states w'))return library?{exists:1}:null;
          if(sql.includes('FROM assets source'))return instructional?{exists:1}:null;
          if(sql.includes('MAX(c.video_retention_days)'))return {days};
          if(sql.includes('media_workflows w'))return null;
          if(sql.includes('SELECT * FROM assets WHERE id=?'))return assets.find(asset=>asset.id===values[0]) || null;
          return null;
        },
        async all(){
          statements.push({sql,values,method:'all'});
          if(sql.includes('FROM assets a'))return {results:assets};
          if(sql.includes('FROM assets WHERE object_key'))return {results:assets};
          return {results:[]};
        },
        async run(){statements.push({sql,values,method:'run'});return {meta:{changes:1}};}
      };
      return stmt;
    }
  };
}
const old={id:'asset1',object_key:'object1',updated_at:now-61*DAY_MS,created_at:now-65*DAY_MS};
test('normal class videos expire at 60 days, longer class policies protect them',async()=>{
  assert.equal((await videoRetentionStatus({DB:db()},old,now)).expired,true);
  assert.equal((await videoRetentionStatus({DB:db({days:90})},old,now)).expired,false);
});
test('Library R2 assets never expire under class retention policy',async()=>{
  assert.equal((await videoRetentionStatus({DB:db({library:true})},old,now)).expired,false);
});
test('assignment and lesson instructional videos are permanent',async()=>{
  const status=await videoRetentionStatus({DB:db({instructional:true})},old,now);
  assert.equal(status.expired,false);assert.equal(status.instructional,true);assert.equal(status.expiresAt,null);
});
test('cleanup deletes bytes, not the video asset or the text feedback',async()=>{
  const DB=db({assets:[old]}), deletes=[];
  const VIDEOS={delete:async key=>deletes.push(key)};
  await cleanupExpiredVideos({DB,VIDEOS},now,100);
  assert.ok(deletes.includes('object1'));
  assert.ok(DB.statements.some(s=>s.sql.includes('UPDATE assets SET retention_deleted_at')));
  assert.equal(DB.statements.some(s=>/DELETE FROM (assets|submissions|assignment_inbox_reviews)/i.test(s.sql)),false);
});
