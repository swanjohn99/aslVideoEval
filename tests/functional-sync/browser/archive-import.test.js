import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {archiveBoundary} from '../../helpers/archive-boundary.mjs';
import {classroomBrowser} from '../../helpers/classroom-browser.mjs';
import {videoPayload} from '../../media-functional/mp4-helper.mjs';
import {importArchiveKey,writeClassArchive} from '../../../web/class-archive-format.js';
import {hashChunk,computeContentFingerprint,DIGEST_ALG} from '../../../shared/media-fingerprint.js';

test('native archive import binds the original account and reopens a completed personal video offline after membership removal', {timeout:120000,skip:'ARCHIVE_DEFERRED: student class archive export is deferred on prototype'},async t=>{
  const boundary=await archiveBoundary(t);
  const verbose=process.env.ASL_BROWSER_VERBOSE==='1';
  const note=msg=>{if(verbose)console.log('[archive-import visual check] '+msg);};
  const clip=await videoPayload('standard');
  const forgedClip=await videoPayload('alternate');
  const digest=await computeContentFingerprint({totalBytes:clip.buffer.length,partHashes:[await hashChunk(clip.buffer)]});
  const forgedDigest=await computeContentFingerprint({totalBytes:forgedClip.buffer.length,partHashes:[await hashChunk(forgedClip.buffer)]});
  boundary.db.prepare("INSERT INTO media_objects(id,digest_alg,digest,size,object_key,state,created_at,updated_at) VALUES('archive-object',?,?,?,'objects/archive-fixture.mp4','ready',?,?)").run(DIGEST_ALG,digest,clip.buffer.length,boundary.now,boundary.now);
  boundary.db.prepare("INSERT INTO assets(id,owner_id,kind,filename,mime,size,created_at,media_object_id) VALUES('personal-clip','alice','submission','standard.mp4','video/mp4',?,?,'archive-object')").run(clip.buffer.length,boundary.now);
  const sent=await boundary.request('/student/responses/original',{method:'POST',body:{
    class_id:'course',assignment_version:boundary.item.definition_revision,expected_student_revision:1,
    client_request_id:'video',patch:{video:{asset_id:'personal-clip',recording_source:'uploaded'}}}});
  assert.equal(sent.status,200);
  const envelope=await (await boundary.acquire()).json();
  const keyResult=await (await boundary.request('/student/archives/key')).json();
  const key=await importArchiveKey(keyResult.key);

  const parts=[];
  let issuedCompletion='';
  await writeClassArchive({key,envelope,ownerId:'alice',sink:{write:async bytes=>parts.push(new Blob([bytes]))},
    authorize:async id=>({allowed:id==='personal-clip',asset_id:id,size:clip.buffer.length,digest,digestAlg:DIGEST_ALG,mime:'video/mp4'}),
    loadBlob:async()=>new Blob([clip.buffer],{type:'video/mp4'}),
    finalize:async (e,mediaDigest)=>{
      const response=await boundary.finalize(e,mediaDigest);
      assert.equal(response.status,200);
      issuedCompletion=(await response.json()).completion;
      return issuedCompletion;
    }});
  const file={name:'personal.clipresponse',mimeType:'application/octet-stream',buffer:Buffer.from(await new Blob(parts).arrayBuffer())};
  const forgedParts=[];
  await writeClassArchive({key,envelope,ownerId:'alice',sink:{write:async bytes=>forgedParts.push(new Blob([bytes]))},
    authorize:async id=>({allowed:id==='personal-clip',asset_id:id,size:forgedClip.buffer.length,digest:forgedDigest,digestAlg:DIGEST_ALG,mime:'video/mp4'}),
    loadBlob:async()=>new Blob([forgedClip.buffer],{type:'video/mp4'}),
    finalize:async()=>issuedCompletion});
  const forgedFile={name:'forged.clipresponse',mimeType:'application/octet-stream',buffer:Buffer.from(await new Blob(forgedParts).arrayBuffer())};
  const {session}=await classroomBrowser(t);
  const {page,context}=await session('student');
  // Mount the production archive component. Its metadata requests use the
  // real class route handler and isolated SQLite fixture with Alice/Bob identities.
  let viewer='alice';
  const calls=[];
  await context.route('**/api/classes-data/student/archives/**',async route=>{
    const r=route.request();
    const path=new URL(r.url()).pathname.replace('/api/classes-data','');
    calls.push(path);
    const response=await boundary.request(path,{user:viewer,method:r.method(),body:r.postData()??undefined,
      headers:{'X-Archive-Signature':r.headers()['x-archive-signature']||'','X-Archive-Completion':r.headers()['x-archive-completion']||'','X-Archive-Media-Digest':r.headers()['x-archive-media-digest']||''}});
    await route.fulfill({status:response.status,contentType:'application/json',body:await response.text()});
  });
  const html=await readFile(new URL('../../../web/index.html',import.meta.url),'utf8');
  const dialog=html.match(/<dialog id="studio-archive-preview"[\s\S]*?<\/dialog>/)[0];
  await page.goto('/runtime-config.js');
  await page.setContent('<link rel="stylesheet" href="/style.css">'+dialog);
  await page.evaluate(async()=>{
    const {mountClassArchiveView}=await import('/class-archive-view.js');
    window.archiveAccount='alice';
    window.archiveView=mountClassArchiveView(document.querySelector('#studio-archive-preview'),{getAccountId:()=>window.archiveAccount});
  });
  const root=page.locator('#studio-archive-preview');
  const open=async account=>{
    viewer=account;
    await page.evaluate(async account=>{
      const dialog=document.querySelector('#studio-archive-preview');
      if(dialog.open)await new Promise(resolve=>{dialog.addEventListener('close',resolve,{once:true});dialog.close();});
      window.archiveAccount=account;
      dialog.showModal();
      await window.archiveView.openPicker();
    },account);
  };
  await open('alice');
  note('STEP 1/4 — Tampered archive rejection (#359): Importing a forged .clipresponse file re-encrypted with Alice\'s real account key after substituting video bytes and recomputing descriptors (reusing the real completion seal).');
  note('  LOOK FOR: Status message stating archive completion could not be verified, Import button re-enabled, and 0 archives listed.');
  await root.locator('[data-archive-file]').setInputFiles(forgedFile);
  await root.locator('[data-archive-import]:enabled').waitFor();
  assert.match(await root.locator('[data-archive-status]').textContent(),/Archive completion could not be verified/);
  assert.equal(await root.locator('.class-archive-list-row').count(),0);

  note('STEP 2/4 — Authentic archive import: Importing Alice\'s unmodified completed .clipresponse file.');
  note('  LOOK FOR: One archive row appearing in Alice\'s local list with class title, export timestamp, and file size.');
  await root.locator('[data-archive-file]').setInputFiles(file);
  await root.locator('.class-archive-list-row').waitFor();
  assert.equal((await boundary.remove()).status,200);
  const requests=calls.length;
  note('STEP 3/4 — Offline playback after membership removal: Removing Alice from the class, switching offline, opening the archive, and playing/seeking video to 0:30.');
  note('  LOOK FOR: Amber read-only Archive Mode header ("Stored on this device"), smooth video playback past 0:30 with zero network calls, and no editable text boxes.');
  await context.setOffline(true);
  await root.locator('.class-archive-list-row button').first().click();
  await root.locator('[data-archive-media] button').click();
  const video=root.locator('[data-archive-media] video');
  await video.waitFor();
  await page.waitForFunction(()=>document.querySelector('[data-archive-media] video')?.readyState>=2);
  assert.equal(await video.evaluate(el=>el.duration),120);
  await video.evaluate(el=>{el.pause();el.currentTime=30;});
  await page.waitForFunction(()=>Math.abs(document.querySelector('[data-archive-media] video').currentTime-30)<0.25);
  await video.evaluate(el=>el.play());
  await page.waitForFunction(()=>document.querySelector('[data-archive-media] video').currentTime>30.25);
  assert.equal(await root.locator('[data-archive-detail] [contenteditable="true"],[data-archive-detail] textarea').count(),0);
  assert.equal(calls.length,requests,'Local viewing must not request live authorization');

  note('STEP 4/4 — Wrong-account isolation: Switching to Bob while online and attempting to import Alice\'s archive, then switching back to Alice.');
  note('  LOOK FOR: Empty list for Bob, import rejected with an error status, and Alice\'s stored archive still present when switching back.');
  await open('bob');
  assert.equal(await root.locator('.class-archive-list-row').count(),0);
  await context.setOffline(false);
  await root.locator('[data-archive-file]').setInputFiles(file);
  await root.locator('[data-archive-import]:enabled').waitFor();
  assert.equal(await root.locator('.class-archive-list-row').count(),0);
  await open('alice');
  await root.locator('.class-archive-list-row').waitFor();
  assert.equal(await root.locator('.class-archive-list-row').count(),1);
});
