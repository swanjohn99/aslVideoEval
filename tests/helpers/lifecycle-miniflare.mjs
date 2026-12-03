import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {readFile,readdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {createLifecycleServerServices} from '../../cloudflare/lifecycle-services.js';
const root = resolve(import.meta.dirname,'../..');

/** D1-only service fixture. Hooks run before the named migration. */
export async function lifecycleMiniflareFixture({beforeFoundation,beforeReset,beforeScheduling,sharedContent=false,beforeSharedContent,beforeClassInvitations}={}) {
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules:true,script:'export default {async fetch(){return new Response("ok");}}',
    compatibilityDate:'2026-11-05',cf:false,host:'127.0.0.1',d1Databases:['DB']
  }));
  try {
    const db=await mf.getD1Database('DB');
    const migrations=(await readdir(resolve(root,'migrations-personal'))).filter(x=>x.endsWith('.sql')).sort();
    for(const file of migrations){
      // The current client stays on the pre-reset schema until the coordinated PR 4 rollout.
      if((file.endsWith('_assignment_replacements.sql')||file.endsWith('_rich_text_document_lookup.sql'))&&!sharedContent) continue;
      if(file.endsWith('_shared_content.sql')) {
        if(!sharedContent) continue;
        if(beforeSharedContent) await beforeSharedContent(db);
      }
      if(file.startsWith('0102_') && beforeFoundation) await beforeFoundation(db);
      if(file.startsWith('0112_') && beforeReset) await beforeReset(db);
      if(file.startsWith('0117_') && beforeScheduling) await beforeScheduling(db);
      if(file.endsWith('_class_invitations.sql') && beforeClassInvitations) await beforeClassInvitations(db);
      const sql=(await readFile(resolve(root,'migrations-personal',file),'utf8')).replace(/--[^\n]*/g,'').replace(/\n/g,' ');
      await db.exec(sql);
    }
    return {db,mf,close:()=>mf.dispose(),services:(overrides={})=>createLifecycleServerServices({
      db,authorizeAssignment:async(_actor,id)=>({id}),
      authorizeReview:async(_actor,kind,id)=>({kind,id}),
      lookupAsset:id=>db.prepare('SELECT * FROM assets WHERE id=?').bind(id).first(),
      reviewFingerprint:async review=>JSON.stringify(review),...overrides
    })};
  }catch(error){await mf.dispose();throw error;}
}

export async function seedLegacyLifecycleData(db){
  const n=1700000000000;
  const run=(q,...args)=>db.prepare(q).bind(...args).run();
  for(const id of ['teacher','student','student2'])
    await run('INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at) VALUES(?,?,?,?,?,?,?)',id,id+'@example.test',id,'s','h',n,n);
  await run('INSERT INTO classes(id,name,owner_id,created_at) VALUES(?,?,?,?)','class','Class','teacher',n);
  await run('INSERT INTO units(id,class_id,title,position) VALUES(?,?,?,?)','unit','class','Unit',0);
  await run('INSERT INTO assignments(id,unit_id,title,position) VALUES(?,?,?,?)','assignment','unit','Assignment',0);
  await run('INSERT INTO assets(id,owner_id,kind,object_key,filename,mime,size,created_at) VALUES(?,?,?,?,?,?,?,?)','asset','student','submission','key','clip.webm','video/webm',20,n);
  await run('INSERT INTO uploads(id,owner_id,kind,assignment_id,asset_id,object_key,multipart_id,filename,mime,size,metadata_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)','inbox','teacher','assignment_inbox','assignment','asset','key2','m','teacher.mp4','video/mp4',20,'{}',n);
  await run('INSERT INTO submissions(id,assignment_id,participant_id,asset_id,review_json,render_key,published,submission_locked,in_progress_locked,published_at,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)','submission','assignment','student','asset','{"feedback":[{"text":"old"}]}','render',1,1,1,n+100,n);
  await run('INSERT INTO assignment_inbox_reviews(id,assignment_id,teacher_id,filename,asset_id,review_json,render_key,published,published_at,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)','inbox','assignment','teacher','teacher.mp4','asset','{"feedback":[{"text":"inbox"}]}','render',1,n+200,n);
  await run('INSERT INTO evaluation_attempts(id,request_id,assignment_id,participant_id,teacher_asset_id,teacher_duration,extra_time_seconds,status,attempt_count,started_at,submitted_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)','attempt','req','assignment','student','asset',5,10,'submitted',2,n,n+300);
}
