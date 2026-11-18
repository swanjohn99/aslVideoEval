import test from 'node:test';
import assert from 'node:assert/strict';
import {createMediaSession, bindMediaPlayer} from '../web/media-session.js';
import {installPendingUploadWarning} from '../web/media-sync-ui.js';
import {rebaseMediaWorkspace, mergeMediaWorkflowReceipt, queueFeedbackMedia, resolvePendingFeedbackMedia} from '../web/workspace-media-rebase.js';

const user = () => 'media-user-' + crypto.randomUUID();
const queue = () => ({enqueue:async () => ({id:'job-1'}), pumpQueue:async () => {},
  awaitSynced:async () => ({asset:{id:'asset-1'}}), retry:async () => {},
  discard:async () => {}, handleAccountChange() {}});
const player = () => ({acquireUrl:async id => ({url:'blob:' + id, release() {}}), invalidateAsset() {}});

test('one account uses one session, and logout discards it', async () => {
  const id = user(), first = createMediaSession({userId:id, uploadManager:queue(), playbackManager:player()});
  assert.strictEqual(first, createMediaSession({userId:id}));
  assert.equal(first.snapshot().pending, 0);
  first.dispose();
  const next = createMediaSession({userId:id, uploadManager:queue(), playbackManager:player()});
  assert.notStrictEqual(first, next);
  next.dispose();
});

test('queue receipts are pending until acknowledged; retry and discard remain available', async () => {
  const s = createMediaSession({userId:user(), uploadManager:queue(), playbackManager:player()});
  const states = []; s.subscribe(x => states.push(x.pending));
  const receipt = await s.enqueue(new Blob(['x']), {kind:'correction', filename:'clip.webm'});
  assert.equal(receipt.pending,true);
  assert.equal(s.snapshot().pending,1);
  await s.retry(receipt.job_id);
  assert.equal(s.snapshot().pending,1);
  assert.equal((await s.awaitSynced(receipt.job_id)).asset.id,'asset-1');
  assert.equal(s.snapshot().pending,0);
  assert.deepEqual(states,[0,1,1,0]);
  s.dispose();
});

test('legacy uploads are tracked rather than silently claiming a pending save succeeded', async () => {
  const s = createMediaSession({userId:user(), uploadManager:null, playbackManager:player(), loadDependencies:async () => null});
  let finish;
  const pending = s.trackUpload(() => new Promise(resolve => {finish=resolve;}), {name:'student.webm'});
  assert.equal(s.snapshot().pending,1);
  finish({asset:{id:'id-1'}}); await pending;
  assert.equal(s.snapshot().pending,0);
  s.dispose();
});

test('warning only blocks leaving with unsynchronized uploads', async () => {
  const s = createMediaSession({userId:user(), uploadManager:queue(), playbackManager:player()});
  let handler = null;
  const target = {addEventListener:(name,fn) => {if(name==='beforeunload')handler=fn;},
    removeEventListener:(name,fn) => {if(handler===fn)handler=null;}};
  const detach = installPendingUploadWarning({session:s,target});
  const event = () => ({prevented:false,preventDefault() {this.prevented=true;}});
  let e=event();handler(e);assert.equal(e.prevented,false);
  const receipt = await s.enqueue(new Blob(['x']),{filename:'still.webm'});
  e=event();handler(e);assert.equal(e.prevented,true);
  await s.awaitSynced(receipt.job_id);
  e=event();handler(e);assert.equal(e.prevented,false);
  detach();assert.equal(handler,null);s.dispose();
});

test('playback lease is released for stale results and account invalidation', async () => {
  let resolveFirst;
  let markFirstStarted;
  const firstStarted = new Promise(resolve => {markFirstStarted = resolve;});
  const releases = [];
  const p = {acquireUrl:asset => (typeof asset === 'string' ? asset : asset.assetId)==='old' ? new Promise(resolve => {resolveFirst=resolve; markFirstStarted();}) :
    Promise.resolve({url:'blob:new',release() {releases.push('new');}}),
  invalidateAsset:id => releases.push('invalidated:'+id)};
  const s=createMediaSession({userId:user(),uploadManager:queue(),playbackManager:p});
  const video={classList:{add() {},remove() {}},setAttribute() {},removeAttribute() {},load() {},src:''};
  const slow = bindMediaPlayer(video,'old',{session:s});
  await firstStarted;
  const fast = bindMediaPlayer(video,'new',{session:s});
  await fast;
  resolveFirst({url:'blob:old',release() {releases.push('old');}});
  await slow;
  assert.equal(video.src,'blob:new');
  assert.deepEqual(releases,['old']);
  const third = await bindMediaPlayer(video,'new',{session:s});
  third.clear();
  assert.ok(releases.includes('new'));
  s.invalidateAsset('new'); assert.ok(releases.includes('invalidated:new'));
  s.dispose();
});

test('local library changes survive background server commits', () => {
  const base={library:[{id:'a',title:'old'},{id:'b',title:'second'}],submissions:[],session:{assignment_id:'a'}};
  const local={...structuredClone(base),library:[{id:'a',title:'local'},{id:'b',title:'second'},{id:'c',title:'new'}]};
  const remote={...structuredClone(base),library:[{id:'a',title:'remote'},{id:'b',title:'server change'}],session:{assignment_id:'b'}};
  remote.library[1].title='server change';
  const result=rebaseMediaWorkspace({base,local,remote});
  assert.deepEqual(result.state.library.map(x=>x.title),['local','server change','new']);
  assert.equal(result.state.session.assignment_id,'a');
  assert.deepEqual(result.conflicts,[{collection:'library',id:'a'}]);
});

test('workflow receipts reject stale revisions and conflicting foreground edits', () => {
  const workspace={library:[{id:'a',asset_id:'old'}]};
  const receipt={target:{collection:'library',id:'a'},patch:{asset_id:'new'}};
  assert.equal(mergeMediaWorkflowReceipt({workspace,receipt,expectedRevision:1,currentRevision:2}).applied,false);
  assert.equal(mergeMediaWorkflowReceipt({workspace,receipt,expectedRevision:1,currentRevision:1,edits:{a:{asset_id:'draft'}}}).applied,false);
  const applied=mergeMediaWorkflowReceipt({workspace,receipt,expectedRevision:1,currentRevision:1});
  assert.equal(applied.state.library[0].asset_id,'new');
  assert.equal(workspace.library[0].asset_id,'old');
});

test('feedback media can wait for durable completion without losing its file', async () => {
  const s=createMediaSession({userId:user(),uploadManager:queue(),playbackManager:player()});
  const file=new Blob(['clip']); const pending=await queueFeedbackMedia({session:s,file,details:{kind:'correction'}});
  assert.equal(pending.file,file);assert.equal(pending.status,'pending');
  let resolved='';
  await resolvePendingFeedbackMedia(pending,{session:s,onResolved:asset => {resolved=asset.id;}});
  assert.equal(resolved,'asset-1');
  s.dispose();
});
