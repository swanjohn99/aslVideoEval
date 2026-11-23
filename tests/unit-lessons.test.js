import test from 'node:test';
import assert from 'node:assert/strict';
import {lifecycleMiniflareFixture} from './helpers/lifecycle-miniflare.mjs';
import {unitLessonsRoute,unitLessonWorkspace,validateLessonDescription} from '../cloudflare/unit-lessons.js';

const user={id:'teacher',email:'teacher@example.test'};
const description=text=>[{type:'p',children:[{type:'text',text}]}];
const request=(path,method='GET',body)=>new Request('https://test.example'+path,{
  method,headers:{'content-type':'application/json'},
  ...(body?{body:JSON.stringify(body)}:{})
});
async function send(env,path,method='GET',body){
  const response=await unitLessonsRoute(request(path,method,body),env,user,path);
  return {status:response.status,body:await response.json()};
}
async function fixture(t){
  const app=await lifecycleMiniflareFixture();t.after(()=>app.close());
  const db=app.db,now=Date.now();
  await db.prepare('INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at) VALUES(?,?,?,?,?,?,?)')
    .bind('teacher',user.email,'Teacher','salt','hash',now,now).run();
  await db.prepare('INSERT INTO classes(id,name,owner_id,created_at) VALUES(?,?,?,?)')
    .bind('class','ASL I','teacher',now).run();
  await db.prepare('INSERT INTO units(id,class_id,title,position) VALUES(?,?,?,?)')
    .bind('unit','class','Greetings',0).run();
  await db.prepare('INSERT INTO assets(id,owner_id,kind,object_key,filename,mime,size,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)')
    .bind('asset','teacher','reference','shared/original.webm','original.webm','video/webm',2048,now,now).run();
  return {db,env:{DB:db,VIDEOS:{put(){throw new Error('Reusing a lesson must not copy media');}}},now};
}

test('unit title, rich description and video overrides never modify their source Library entry',async t=>{
  const {db,env,now}=await fixture(t);
  await db.prepare(`INSERT INTO teaching_library_entries(id,owner_id,library_type,asset_id,title,description_json,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?)`)
    .bind('source','teacher','unit','asset','ASL Greeting',JSON.stringify(description('Library description')),now,now).run();
  const route='/api/units/unit/lessons';
  const saved=await send(env,route,'PUT',{revision:0,title:'Renamed unit',lessons:[{
    id:'lesson',source_library_id:'source',title_override:'Custom greeting',
    description_override:description('Unit only description'),
    video_mode:'inherit',asset_override_id:null
  }]});
  assert.equal(saved.status,200,JSON.stringify(saved.body));
  const result=await send(env,route);
  assert.equal(result.body.unit.title,'Renamed unit');
  assert.equal(result.body.lessons[0].title,'Custom greeting');
  assert.deepEqual(result.body.lessons[0].description,description('Unit only description'));
  assert.equal(result.body.lessons[0].asset_id,'asset');
  const source=await db.prepare('SELECT title,description_json,asset_id FROM teaching_library_entries WHERE id=?').bind('source').first();
  assert.equal(source.title,'ASL Greeting');
  assert.deepEqual(JSON.parse(source.description_json),description('Library description'));
  assert.equal(source.asset_id,'asset');
  const restored=await send(env,route,'PUT',{revision:1,title:'Renamed unit',lessons:[{
    id:'lesson',source_library_id:'source',title_override:null,
    description_override:[],video_mode:'remove'
  }]});
  // Both effective sources removed: the API must not save an invalid lesson.
  assert.equal(restored.status,400);
  const revert=await send(env,route,'PUT',{revision:1,title:'Renamed unit',lessons:[{
    id:'lesson',source_library_id:'source',title_override:null,
    description_override:null,video_mode:'inherit'
  }]});
  assert.equal(revert.status,200);
  assert.equal((await send(env,route)).body.lessons[0].title,'ASL Greeting');
});

test('unit lessons accept the same assignment Library asset without an R2 copy',async t=>{
  const {db,env,now}=await fixture(t);
  await db.prepare(`INSERT INTO teaching_library_entries
    (id,owner_id,library_type,asset_id,title,description_json,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?)`)
    .bind('assignment-source','teacher','assignment','asset','Assignment Example','[]',now,now).run();
  const path='/api/units/unit/lessons';
  const response=await send(env,path,'PUT',{revision:0,title:'Greetings',lessons:[
    {id:'a',source_library_id:'assignment-source',video_mode:'inherit'},
    {id:'b',source_library_id:'assignment-source',video_mode:'inherit',title_override:'Alternate lesson'}
  ]});
  assert.equal(response.status,200,JSON.stringify(response.body));
  const lessons=(await send(env,path)).body.lessons;
  assert.deepEqual(lessons.map(item=>item.asset_id),['asset','asset']);
  assert.deepEqual(lessons.map(item=>item.title),['Assignment Example','Alternate lesson']);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM assets').first()).n,1);
});

test('pending local-first media attaches after upload without changing the source object',async t=>{
  const {db,env}=await fixture(t);
  const path='/api/units/unit/lessons';
  const stored=await send(env,path,'PUT',{revision:0,title:'Greetings',lessons:[{
    id:'upload-lesson',base_title:'New recording',title_override:'New recording',
    video_mode:'replace',pending_job_id:'device-queued-job'
  }]});
  assert.equal(stored.status,200,JSON.stringify(stored.body));
  let lesson=(await send(env,path)).body.lessons[0];
  assert.equal(lesson.pending_job_id,'device-queued-job');
  assert.equal(lesson.asset_id,null);
  const synced=await send(env,path+'/upload-lesson/media','PATCH',
    {job_id:'device-queued-job',asset_id:'asset'});
  assert.equal(synced.status,200,JSON.stringify(synced.body));
  lesson=(await send(env,path)).body.lessons[0];
  assert.equal(lesson.asset_id,'asset');
  assert.equal(lesson.pending_job_id,null);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM assets').first()).n,1);
  const repeated=await send(env,path+'/upload-lesson/media','PATCH',
    {job_id:'device-queued-job',asset_id:'asset'});
  assert.equal(repeated.status,200);
  assert.equal(repeated.body.already_synced,true);
});

test('legacy unit videos appear in the new editor and can be removed without deleting media',async t=>{
  const {db,env,now}=await fixture(t);
  await db.prepare('INSERT INTO unit_feedback_videos(id,unit_id,asset_id,title,created_at) VALUES(?,?,?,?,?)')
    .bind('legacy-video','unit','asset','Existing posted video',now).run();
  const path='/api/units/unit/lessons';
  const first=await send(env,path);
  assert.equal(first.body.lessons.length,1);
  assert.equal(first.body.lessons[0].title,'Existing posted video');
  const removed=await send(env,path,'PUT',{revision:0,title:'Greetings',lessons:[]});
  assert.equal(removed.status,200,JSON.stringify(removed.body));
  assert.deepEqual((await send(env,path)).body.lessons,[]);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM unit_feedback_videos').first()).n,1);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM assets').first()).n,1);
});

test('rich descriptions reject scriptable or external image content',()=>{
  assert.equal(validateLessonDescription(description('An ASL lesson')).hasContent,true);
  assert.throws(()=>validateLessonDescription([{type:'img',src:'https://example.com/script.svg'}]));
  assert.throws(()=>validateLessonDescription([{type:'script',children:[]}]));
});

test('enrolled students receive resolved rich descriptions and text-only lessons without duplicate assets',async t=>{
  const {db,env,now}=await fixture(t);
  await db.prepare('INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at) VALUES(?,?,?,?,?,?,?)')
    .bind('student','student@example.test','Student','salt','hash',now,now).run();
  await db.prepare('INSERT INTO class_memberships(id,class_id,email,user_id,created_at) VALUES(?,?,?,?,?)')
    .bind('membership','class','student@example.test','student',now).run();
  await db.prepare('INSERT INTO unit_feedback_videos(id,unit_id,asset_id,title,created_at) VALUES(?,?,?,?,?)')
    .bind('original-video','unit','asset','Original recorded lesson',now).run();
  await db.prepare(`INSERT INTO teaching_library_entries(id,owner_id,library_type,asset_id,title,description_json,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?)`)
    .bind('source','teacher','unit','asset','Shared lesson',JSON.stringify(description('Formatted teacher notes')),now,now).run();
  const response=await send(env,'/api/units/unit/lessons','PUT',{revision:0,title:'Greetings',lessons:[
    {id:'legacy:original-video',source_feedback_id:'original-video',video_mode:'inherit',
      description_override:description('Words for the original video')},
    {id:'linked-lesson',source_library_id:'source',video_mode:'inherit'},
    {id:'text-lesson',base_title:'Reading notes',base_description:description('Read before class'),
      title_override:'Reading notes',description_override:null,video_mode:'remove'}
  ]});
  assert.equal(response.status,200,JSON.stringify(response.body));
  const projection=await unitLessonWorkspace(env,{id:'student'},'participating');
  assert.equal(projection.length,3);
  // Legacy linked posts are filtered by workspace() and replaced by lesson rows.
  const original=projection.find(item=>item.id==='legacy:original-video');
  assert.equal(original.source_feedback_id,'original-video');
  assert.equal(original.source_feedback_asset_id,'asset');
  assert.deepEqual(original.description,description('Words for the original video'));
  const linked=projection.find(item=>item.id==='linked-lesson');
  assert.equal(linked.asset_id,'asset');
  assert.deepEqual(linked.description,description('Formatted teacher notes'));
  const notes=projection.find(item=>item.id==='text-lesson');
  assert.equal(notes.asset_id,null);
  assert.deepEqual(notes.description,description('Read before class'));
  assert.equal(notes.source_feedback_id,null);
  assert.deepEqual(await unitLessonWorkspace(env,{id:'outsider'},'participating'),[]);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM assets').first()).n,1);
});

test('hidden legacy posts remain hidden from students while preserving original media',async t=>{
  const {db,env,now}=await fixture(t);
  await db.prepare('INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at) VALUES(?,?,?,?,?,?,?)')
    .bind('student','student@example.test','Student','salt','hash',now,now).run();
  await db.prepare('INSERT INTO class_memberships(id,class_id,email,user_id,created_at) VALUES(?,?,?,?,?)')
    .bind('membership','class','student@example.test','student',now).run();
  await db.prepare('INSERT INTO unit_feedback_videos(id,unit_id,asset_id,title,created_at) VALUES(?,?,?,?,?)')
    .bind('original-video','unit','asset','Historical lesson',now).run();
  assert.equal((await send(env,'/api/units/unit/lessons','PUT',
    {revision:0,title:'Greetings',lessons:[]})).status,200);
  const projection=await unitLessonWorkspace(env,{id:'student'},'participating');
  assert.deepEqual(projection,[]);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM unit_feedback_videos').first()).n,1);
});

test('Studio projection preserves lesson positions, rich text, and inherited asset references',async t=>{
  const {db,env,now}=await fixture(t);
  await db.prepare(`INSERT INTO teaching_library_entries
    (id,owner_id,library_type,asset_id,title,description_json,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?)`)
    .bind('source','teacher','unit','asset','Video from Library',
      JSON.stringify(description('Inherited rich text')),now,now).run();
  const saved=await send(env,'/api/units/unit/lessons','PUT',{
    revision:0,title:'Greetings',lessons:[
      {id:'text',base_title:'Text only',description_override:description('Read this first'),video_mode:'remove'},
      {id:'linked',source_library_id:'source',video_mode:'inherit'},
      {id:'pending',base_title:'Coming soon',description_override:description('Available now'),
        video_mode:'replace',pending_job_id:'job'}
    ]
  });
  assert.equal(saved.status,200,JSON.stringify(saved.body));
  const projected=await unitLessonWorkspace(env,user,'teaching');
  assert.deepEqual(projected.map(item=>item.id),['text','linked','pending']);
  assert.deepEqual(projected.map(item=>item.position),[0,1,2]);
  assert.equal(projected[0].asset_id,null);
  assert.deepEqual(projected[0].description,description('Read this first'));
  assert.equal(projected[1].asset_id,'asset');
  assert.deepEqual(projected[1].description,description('Inherited rich text'));
  assert.equal(projected[2].pending_job_id,'job');
  assert.equal(projected[0].unit_id,'unit');
  assert.equal(projected[0].class_id,'class');
});

test('a concurrent Unit Save cannot overwrite newer lessons after its initial read',async t=>{
  const {db,env}=await fixture(t);
  const raceDB={
    prepare:(...args)=>db.prepare(...args),
    batch:async statements=>{
      // Race occurs after the handler has checked the old revision and built
      // its D1 statements, immediately before its atomic batch begins.
      await db.prepare('UPDATE units SET lessons_revision=lessons_revision+1 WHERE id=?')
        .bind('unit').run();
      return db.batch(statements);
    }
  };
  const result=await send({...env,DB:raceDB},'/api/units/unit/lessons','PUT',{
    revision:0,title:'Stale title',lessons:[{
      id:'raced',base_title:'Do not save',description_override:description('Stale lesson'),
      video_mode:'remove'
    }]
  });
  assert.equal(result.status,409,JSON.stringify(result.body));
  const unit=await db.prepare('SELECT title,lessons_revision FROM units WHERE id=?')
    .bind('unit').first();
  assert.equal(unit.title,'Greetings');
  assert.equal(unit.lessons_revision,1);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM unit_lessons').first()).n,0);
});

test('a locally queued lesson video binds only to its job and accepts exact retries',async t=>{
  const {db,env}=await fixture(t);
  const route='/api/units/unit/lessons';
  const first=await send(env,route,'PUT',{
    revision:0,title:'Greetings',lessons:[{
      id:'pending',base_title:'New video',description_override:description('Watch soon'),
      video_mode:'replace',pending_job_id:'job-one'
    }]
  });
  assert.equal(first.status,200,JSON.stringify(first.body));
  const attach=await send(env,route+'/pending/media','PATCH',{
    job_id:'job-one',asset_id:'asset'
  });
  assert.equal(attach.status,200,JSON.stringify(attach.body));
  const retry=await send(env,route+'/pending/media','PATCH',{
    job_id:'job-one',asset_id:'asset'
  });
  assert.equal(retry.status,200,JSON.stringify(retry.body));
  assert.equal(retry.body.already_synced,true);
  const wrongAsset=await send(env,route+'/pending/media','PATCH',{
    job_id:'job-one',asset_id:'other'
  });
  assert.equal(wrongAsset.status,409);
  const second=await send(env,route,'PUT',{
    revision:1,title:'Greetings',lessons:[{
      id:'pending',base_title:'New video',description_override:description('Watch soon'),
      video_mode:'replace',pending_job_id:'job-two'
    }]
  });
  assert.equal(second.status,200,JSON.stringify(second.body));
  const stale=await send(env,route+'/pending/media','PATCH',{
    job_id:'job-one',asset_id:'asset'
  });
  assert.equal(stale.status,409);
  const pending=await db.prepare('SELECT pending_job_id FROM unit_lessons WHERE id=?')
    .bind('pending').first();
  assert.equal(pending.pending_job_id,'job-two');
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM assets').first()).n,1);
});
