import test from 'node:test';
import assert from 'node:assert/strict';
import {personalCloudflareFixture} from './helpers/personal-cloudflare.mjs';
import {scheduledCleanup} from '../cloudflare/lms.js';

test('personal workspace enforces membership and private media byte ranges', async () => {
  const app=await personalCloudflareFixture();
  try {
    const teacher=await app.account('integration-teacher'),student=await app.account('integration-student'),outsider=await app.account('integration-outsider');
    const course=await app.ok('/api/classes',{cookie:teacher.cookie,body:{name:'Integration'}},201);
    const unit=await app.ok('/api/units',{cookie:teacher.cookie,body:{class_id:course.id,title:'Unit'}},201);
    const assignment=await app.ok('/api/assignments',{cookie:teacher.cookie,body:{unit_id:unit.id,name:'Prompt',description:'Describe this video.'}},201);
    await app.ok(`/api/classes/${course.id}/members`,{cookie:teacher.cookie,body:{emails:[student.email]}},201);
    const prompt=await app.upload(teacher,{kind:'assignment',assignment_id:assignment.id});
    const submission=await app.upload(student,{kind:'submission',assignment_id:assignment.id});
    const studentState=await app.ok('/api/state?view=participating',{cookie:student.cookie});
    const submissionAsset=studentState.state.submissions[0].asset_id;
    assert.equal((await app.api(`/media/${submissionAsset}`,{cookie:outsider.cookie})).status,403);
    assert.equal((await app.api(`/media/${prompt.asset.id}`,{cookie:student.cookie,headers:{Range:'bytes=0-3'}})).status,206);
    assert.equal((await app.api(`/media/${prompt.asset.id}`,{cookie:student.cookie,headers:{Range:'bytes=99-100'}})).status,416);
  } finally {await app.close();}
});

test('cleanup skips referenced objects and reaches later deletions past retained rows', async () => {
  const app=await personalCloudflareFixture();
  try {
    const teacher=await app.account('cleanup-teacher'),bucket=await app.mf.getR2Bucket('VIDEOS');
    const course=await app.ok('/api/classes',{cookie:teacher.cookie,body:{name:'Cleanup'}},201);
    const unit=await app.ok('/api/units',{cookie:teacher.cookie,body:{class_id:course.id,title:'Unit'}},201);
    const assignment=await app.ok('/api/assignments',{cookie:teacher.cookie,body:{unit_id:unit.id,name:'Prompt',description:'Prompt'}},201);
    const prompt=await app.upload(teacher,{kind:'assignment',assignment_id:assignment.id});
    await app.db.prepare('INSERT INTO object_deletions(object_key,created_at) SELECT object_key,0 FROM assets WHERE id=?').bind(prompt.asset.id).run();
    const statements=[], retained=[];
    for(let index=0;index<101;index++) {
      const id=`kept-${index}`,key=`kept/${index}`;
      statements.push(app.db.prepare("INSERT INTO assets(id,owner_id,kind,object_key,filename,mime,size,created_at) VALUES(?,?,'reference',?,'v.mp4','video/mp4',1,0)").bind(id,teacher.id,key));
      statements.push(app.db.prepare('INSERT INTO object_deletions(object_key,created_at) VALUES(?,0)').bind(key));
      retained.push({asset_id:id});
    }
    await app.db.batch(statements);
    await app.db.prepare('UPDATE workspace_states SET library_json=? WHERE user_id=?').bind(JSON.stringify(retained),teacher.id).run();
    await bucket.put('orphan/later',new Uint8Array([1]));
    await app.db.prepare("INSERT INTO object_deletions(object_key,created_at) VALUES('orphan/later',1)").run();
    await scheduledCleanup({DB:app.db,VIDEOS:bucket});
    const promptKey=await app.db.prepare('SELECT object_key FROM assets WHERE id=?').bind(prompt.asset.id).first();
    assert.ok(await bucket.head(promptKey.object_key));
    assert.equal(await bucket.head('orphan/later'),null);
  } finally {await app.close();}
});

test('assignment publication remains atomic without replacing its source media', async () => {
  const app=await personalCloudflareFixture();
  try {
    const teacher=await app.account('publish-teacher'),student=await app.account('publish-student');
    const course=await app.ok('/api/classes',{cookie:teacher.cookie,body:{name:'Publish'}},201);
    const unit=await app.ok('/api/units',{cookie:teacher.cookie,body:{class_id:course.id,title:'Unit'}},201);
    const assignment=await app.ok('/api/assignments',{cookie:teacher.cookie,body:{unit_id:unit.id,name:'Prompt',description:'Prompt'}},201);
    await app.ok(`/api/classes/${course.id}/members`,{cookie:teacher.cookie,body:{emails:[student.email]}},201);
    const original=await app.upload(student,{kind:'submission',assignment_id:assignment.id});
    const originalAsset=(await app.ok('/api/state?view=participating',{cookie:student.cookie})).state.submissions[0].asset_id;
    let workspace=await app.ok('/api/state?view=teaching',{cookie:teacher.cookie});
    workspace.state.submissions[0].feedback=[{id:'feedback',start:0,end:1,note:'Good work',clips:[]}];
    workspace.state.submissions[0].status='Ready';

    await app.ok('/api/state?view=teaching',{cookie:teacher.cookie,body:{state:workspace.state,revision:workspace.revision}});
    workspace=await app.ok('/api/state?view=teaching',{cookie:teacher.cookie});
    const review=workspace.state.submissions[0];
    await app.ok('/api/teacher/review-in-progress',{cookie:teacher.cookie,
      body:{submission_id:review.id,asset_id:review.asset_id}});
    await app.ok('/api/teacher/publish',{cookie:teacher.cookie,body:{submission_id:review.id}});
    assert.equal((await app.api(`/media/${originalAsset}`,{cookie:student.cookie})).status,200);
    const published=(await app.ok('/api/state?view=participating',{cookie:student.cookie})).state.submissions[0];
    assert.equal(published.asset_id,originalAsset);
    assert.equal(published.feedback.length,1);
    assert.equal((await app.api('/api/uploads',{cookie:student.cookie,body:{kind:'submission',assignment_id:assignment.id,filename:'late.mp4',mime:'video/mp4',size:12,metadata:{duration:3,width:160,height:120}}})).status,409);
  } finally {await app.close();}
});


test('Cloud Library Delete is revision-fenced and cleans up unreferenced R2 videos', async () => {
  const app = await personalCloudflareFixture();
  try {
    const teacher = await app.account('library-delete-teacher');
    const outsider = await app.account('library-delete-outsider');
    const bucket = await app.mf.getR2Bucket('VIDEOS');
    const uploaded = await app.upload(teacher, {kind: 'reference'});
    const object = await app.db.prepare('SELECT object_key FROM assets WHERE id=?').bind(uploaded.asset.id).first();
    let workspace = await app.ok('/api/state?view=teaching', {cookie: teacher.cookie});
    workspace.state.library.push({id:'library-delete-one', asset_id:uploaded.asset.id, title:'Practice clip', tags:[], description:''});
    await app.ok('/api/state?view=teaching', {cookie:teacher.cookie,
      body:{state:workspace.state,revision:workspace.revision}});
    workspace = await app.ok('/api/state?view=teaching', {cookie:teacher.cookie});

    const endpoint = '/api/library/library-delete-one';
    assert.equal((await app.api(endpoint, {cookie:outsider.cookie,method:'DELETE',
      body:{revision:workspace.revision}})).status, 404);
    assert.equal((await app.api(endpoint, {cookie:teacher.cookie,method:'DELETE',
      body:{revision:workspace.revision-1}})).status, 409);
    const deleted = await app.ok(endpoint, {cookie:teacher.cookie,method:'DELETE',
      body:{revision:workspace.revision}});
    assert.equal(deleted.revision,workspace.revision+1);
    const after = await app.ok('/api/state?view=teaching', {cookie:teacher.cookie});
    assert.equal(after.state.library.length,0);
    assert.equal((await app.db.prepare('SELECT object_key FROM object_deletions WHERE object_key=?')
      .bind(object.object_key).first()).object_key,object.object_key);
    await scheduledCleanup({DB:app.db,VIDEOS:bucket});
    assert.equal(await bucket.head(object.object_key),null);
    assert.equal(await app.db.prepare('SELECT id FROM assets WHERE id=?').bind(uploaded.asset.id).first(),null);
  } finally {await app.close();}
});

test('Deleting a Library clip preserves already-published student feedback video', async () => {
  const app = await personalCloudflareFixture();
  try {
    const teacher=await app.account('library-linked-teacher');
    const student=await app.account('library-linked-student');
    const bucket=await app.mf.getR2Bucket('VIDEOS');
    const course=await app.ok('/api/classes',{cookie:teacher.cookie,body:{name:'Library feedback'}},201);
    const unit=await app.ok('/api/units',{cookie:teacher.cookie,body:{class_id:course.id,title:'Unit'}},201);
    const assignment=await app.ok('/api/assignments',{cookie:teacher.cookie,
      body:{unit_id:unit.id,name:'Prompt',description:'Describe the sign'}},201);
    await app.ok(`/api/classes/${course.id}/members`,{cookie:teacher.cookie,body:{emails:[student.email]}},201);
    await app.upload(student,{kind:'submission',assignment_id:assignment.id});
    const uploaded=await app.upload(teacher,{kind:'reference'});
    const object=await app.db.prepare('SELECT object_key FROM assets WHERE id=?').bind(uploaded.asset.id).first();
    let state=await app.ok('/api/state?view=teaching',{cookie:teacher.cookie});
    state.state.library.push({id:'library-linked',asset_id:uploaded.asset.id,
      title:'Reusable correction',description:'Practice again',tags:[]});
    const review=state.state.submissions[0];
    review.feedback=[{id:'feedback-one',start:0,end:1,note:'Practice again',
      clips:[{id:'correction-one',asset_id:uploaded.asset.id,title:'Reusable correction',library_id:'library-linked'}]}];
    review.status='Ready';
    await app.ok('/api/state?view=teaching',{cookie:teacher.cookie,
      body:{state:state.state,revision:state.revision}});
    state=await app.ok('/api/state?view=teaching',{cookie:teacher.cookie});
    await app.ok('/api/teacher/review-in-progress',{cookie:teacher.cookie,
      body:{submission_id:review.id,asset_id:review.asset_id}});
    await app.ok('/api/teacher/publish',{cookie:teacher.cookie,body:{submission_id:review.id}});
    state=await app.ok('/api/state?view=teaching',{cookie:teacher.cookie});
    await app.ok('/api/library/library-linked',{cookie:teacher.cookie,method:'DELETE',
      body:{revision:state.revision}});
    await scheduledCleanup({DB:app.db,VIDEOS:bucket});
    assert.ok(await bucket.head(object.object_key));
    const published=(await app.ok('/api/state?view=participating',{cookie:student.cookie})).state.submissions[0];
    assert.equal(published.feedback[0].clips[0].asset_id,uploaded.asset.id);
    assert.equal((await app.api(`/media/${uploaded.asset.id}`,{cookie:student.cookie})).status,200);
  } finally {await app.close();}
});
