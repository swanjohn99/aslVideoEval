import test from 'node:test';
import assert from 'node:assert/strict';
import {lifecycleMiniflareFixture,seedLegacyLifecycleData} from './helpers/lifecycle-miniflare.mjs';
import {handleLms} from '../cloudflare/lms.js';

test('both libraries persist favorites, preserve edits, and enforce owner isolation',async t=>{
  const app=await lifecycleMiniflareFixture();t.after(()=>app.close());
  const db=app.db,env={DB:db},user={id:'owner'};
  await db.prepare(`INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at)
    VALUES(?,?,?,?,?,?,?)`).bind('owner','teacher@example.test','Teacher','salt','hash',1,Date.now()).run();
  const send=async(method,path,body,actor=user)=>handleLms(new Request('https://test.example'+path,{
    method,...(body?{body:JSON.stringify(body),headers:{'content-type':'application/json'}}:{})
  }),env,actor,path);
  const description=[{type:'p',children:[{type:'strong',children:[{type:'text',text:'Formatted lesson'}]}]}];
  for(const type of ['unit','assignment']){
    const value={id:type,library_type:type,title:'Same title',tags:['ASL'],description};
    assert.equal((await send('POST','/api/teaching-library',value)).status,201);
    let list=await (await send('GET','/api/teaching-library')).json();
    assert.equal(list.entries.find(x=>x.id===type).favorite,false);
    await send('PATCH','/api/teaching-library/'+type,{favorite:true});
    // An ordinary content edit by an older client must retain the saved star.
    await send('PATCH','/api/teaching-library/'+type,{title:'Edited title',tags:['Edited'],description});
    list=await (await send('GET','/api/teaching-library')).json();
    const saved=list.entries.find(x=>x.id===type);
    assert.equal(saved.favorite,true);assert.equal(saved.title,'Edited title');
    assert.deepEqual(saved.description,description);assert.deepEqual(saved.tags,['Edited']);
    await assert.rejects(send('PATCH','/api/teaching-library/'+type,{favorite:false},{id:'other'}),{status:404});
    await assert.rejects(send('PATCH','/api/teaching-library/'+type,{favorite:'true'}),{status:400});
    await send('PATCH','/api/teaching-library/'+type,{favorite:false});
  }
  await send('POST','/api/teaching-library',{id:'imported',library_type:'unit',title:'Imported favorite',description,favorite:true});
  const list=await (await send('GET','/api/teaching-library')).json();
  assert.equal(list.entries.find(x=>x.id==='imported').favorite,true);
  assert.ok(list.entries.filter(x=>x.id!=='imported').every(x=>x.favorite===false));
  const foreign=await (await send('GET','/api/teaching-library',null,{id:'other'})).json();
  assert.deepEqual(foreign.entries,[]);
});


test('assignment text uses the existing permanent lock, including a lock racing a PATCH',async t=>{
  const app=await lifecycleMiniflareFixture();t.after(()=>app.close());
  const db=app.db,user={id:'teacher'};
  await seedLegacyLifecycleData(db);
  await db.prepare("INSERT INTO assignments(id,unit_id,title,instructions,position) VALUES(?,?,?,?,?)")
    .bind('text-only','unit','Original','Original instructions',1).run();
  const path='/api/assignments/text-only';
  const description=[{type:'p',children:[{type:'strong',children:[{type:'text',text:'Saved instructions'}]}]}];
  let lockBeforeBatch=false;
  const insertLock=()=>db.prepare('INSERT OR IGNORE INTO media_replacement_locks(destination_key,locked_at,trigger_kind,triggered_by) VALUES(?,?,?,?)')
    .bind('assignment:text-only',Date.now(),'test',user.id).run();
  const env={DB:{
    prepare:sql=>db.prepare(sql),
    batch:async statements=>{
      if(lockBeforeBatch){lockBeforeBatch=false;await insertLock();}
      return db.batch(statements);
    }
  }};
  const patch=async body=>(await handleLms(new Request('https://test.example'+path,{
    method:'PATCH',body:JSON.stringify(body),headers:{'content-type':'application/json'}
  }),env,user,path)).json();
  const read=()=>db.prepare('SELECT title,instructions,description_json,video_asset_id,continuous_recording_only FROM assignments WHERE id=?').bind('text-only').first();
  assert.equal((await patch({name:'Saved title',description:'Saved instructions',description_rich:description})).ok,true);
  const before=await read();
  assert.equal(before.title,'Saved title');assert.equal(before.instructions,'Saved instructions');
  assert.deepEqual(JSON.parse(before.description_json),description);assert.equal(before.video_asset_id,null);
  lockBeforeBatch=true;
  const rejected=await patch({name:'Race title',description:'Race instructions',description_rich:[]});
  assert.equal(rejected.content_locked,true);
  assert.equal(rejected.assignment.title,'Saved title');
  assert.deepEqual(await read(),before);
  for(const payload of [{name:'Late title'},{description:'Late instructions'},{description_rich:[]}]) {
    assert.equal((await patch(payload)).content_locked,true);
    assert.deepEqual(await read(),before);
  }
  assert.equal((await patch({continuous_recording_only:true})).ok,true);
  assert.deepEqual(await read(),{...before,continuous_recording_only:1});
});
