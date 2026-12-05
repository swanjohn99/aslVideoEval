import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {generate,CLOCK,SMOKE,NORMAL,json} from '../../../scripts/classes-data/generate.mjs';
import {generateArtifacts,fixtureFingerprint} from '../../../scripts/classes-data/artifacts.mjs';
import {loadLocal} from '../../../scripts/classes-data/load-local.mjs';
import {stressCases} from '../../../scripts/classes-data/stress.mjs';
import {measure} from '../../../scripts/classes-data/measure.mjs';
import {decodeDocument,readUtf8} from '../../../shared/classes-data/codec.js';
import {canonicalJson,validateChunkDescriptor} from '../../../shared/classes-data/contracts.js';
import {classRecords,validateClass,canParticipate} from '../../../shared/classes-data/model.js';
import {scheduleTimestamp} from '../../../web/schedule-dates.js';
const fixture=async()=> (await generate().next()).value;
async function scratch(fn){const path=await mkdtemp(join(tmpdir(),'classes fixture # '));try{return await fn(path);}finally{await rm(path,{recursive:true,force:true});}}
test('deterministic recipes, local DST and independent participation',async()=>{
  const a=await fixture(),b=await fixture();assert.equal(json(a),json(b));
  assert.equal(NORMAL.teachers*NORMAL.classes*NORMAL.units*NORMAL.items,252000);
  assert.equal(NORMAL.teachers*NORMAL.events,45000);
  assert.equal(a.workspace.classes.length,SMOKE.classes);
  assert.equal(a.scenarios.future.published,true);assert.equal(a.scenarios.future.participates,false);
  for(const phase of ['draft','draft-unit'])assert.equal(a.scenarios[phase].published,false);
  for(const phase of ['race','after-end','grace'])assert.equal(a.scenarios[phase].participates,true);
  assert.equal(a.scenarios.manual.participates,false);
  const ended=a.workspace.classes.find(c=>c.id===a.scenarios['after-end'].class_id);
  assert.ok(ended.ends_at<CLOCK&&ended.units[0].items[0].starts_at>ended.ends_at);
  assert.equal(new Date(scheduleTimestamp('2026-07-01','America/New_York',true,'16:00')).getUTCHours(),20);
  assert.equal(new Date(scheduleTimestamp('2026-12-01','America/New_York',true,'16:00')).getUTCHours(),21);
  for(const e of a.events){
    const c=a.workspace.classes.find(c=>c.id===e.command.class_id),u=c.units.find(u=>u.items.some(i=>i.id===e.command.assignment_id)),i=u.items.find(i=>i.id===e.command.assignment_id);
    assert.notEqual(c.id,a.scenarios.race.class_id);assert.ok(e.acceptance.accepted_at<i.closes_at);
    assert.equal(e.command.definition_revision,i.definition_revision);
    assert.ok(canParticipate({course:c,unit:u,item:i,membership:a.memberships.some(m=>m.class_id===c.id&&m.student_id===e.student_id&&m.active),eligible:i.submission_student_ids.includes(e.student_id),now:e.acceptance.accepted_at}));
  }
});
test('stress recipe generates verified split bytes and negative cases',async()=>{
  const names=[];
  for await(const c of stressCases('test')){
    names.push(c.name);
    if(c.valid){
      assert.ok(c.descriptor.chunks.length>1);
      const text=await readUtf8(decodeDocument(c.descriptor,d=>c.files[d.ordinal].bytes));
      if(c.name==='utf8-boundary')assert.ok(text.includes('🤟'));
      if(c.name==='large-class')for await(const row of validateClass(classRecords(JSON.parse(text)))){void row;}
    }else if(c.descriptor){
      await assert.rejects(readUtf8(decodeDocument(c.descriptor,d=>c.files[d.ordinal]?.bytes)));
    }else if(c.name==='oversized-transport'){
      assert.ok(c.gzip_bytes>=1800000);
      assert.throws(()=>validateChunkDescriptor({ordinal:0,chunk_id:'oversized',raw_bytes:c.raw_bytes,gzip_bytes:c.gzip_bytes,raw_sha256:c.raw_sha256}),{code:'CHUNK_TOO_LARGE'});
    }else if(c.name==='duplicate-ids'){
      await assert.rejects(async()=>{for await(const row of validateClass(classRecords(JSON.parse(c.files[0].bytes)))){void row;}});
    }else if(c.name==='depth-overflow')assert.throws(()=>canonicalJson(JSON.parse(c.files[0].bytes)),{code:'INVALID_DOCUMENT'});
  }
  assert.equal(names.length,12);
});
test('restartable binary importer and synthetic target guard',()=>scratch(async root=>{
  const dir=join(root,'artifacts'),db=join(root,'scratch.classes-fixture.sqlite');
  const m=await generateArtifacts(dir,{stress:false}),fingerprint=fixtureFingerprint(m);
  assert.equal(m.counts.teachers,2);assert.equal(m.counts.items,192);
  assert.equal(fixtureFingerprint(await generateArtifacts(dir,{stress:false})),fingerprint);
  await assert.rejects(loadLocal(dir,db,'wrong'));
  assert.equal((await loadLocal(dir,db,fingerprint,{stopAfter:1})).complete,false);
  assert.equal((await loadLocal(dir,db,fingerprint)).complete,true);
  assert.equal((await loadLocal(dir,db,fingerprint)).complete,true);
  const sqlite=new DatabaseSync(db);
  try{
    sqlite.exec('PRAGMA foreign_keys=ON');
    const event=sqlite.prepare('SELECT * FROM activity LIMIT 1').get();
    assert.throws(()=>sqlite.prepare('UPDATE activity SET class=? WHERE event=?').run('wrong-class',event.event));
  }finally{sqlite.close();}
  const file=join(dir,m.teachers[0].path),original=await readFile(file);original[0]^=255;await writeFile(file,original);
  await assert.rejects(loadLocal(dir,db,fingerprint),/hash mismatch/);
}));
test('measurement records only executed profiles and detects unequal output',()=>scratch(async root=>{
  const identity={fixture_fingerprint:'same',clock:CLOCK,accounts_hash:'same',logical_tree_hash:'same',actions_hash:'same'};
  const driver=(database_id,visible_output_hash)=>({identity:async()=>({...identity,database_id}),prepare:async()=>{},run:async()=>({visible_output_hash,errors:0})});
  const result=await measure({baseline:driver('a','x'),experiment:driver('b','y'),profiles:['cold-open'],repetitions:2,output:join(root,'result.json')});
  assert.equal(result.raw.length,4);assert.equal(result.summary[0].comparable,false);
  assert.equal(result.summary[0].metrics.wall_ms.n,2);assert.equal(result.summary[0].metrics.cpu_ms,undefined);
}));
