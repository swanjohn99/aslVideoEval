import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createMediaSession, bindMediaPlayer} from '../web/media-session.js';
import {mountMediaSyncUi, mountInlineUploadProgress, installPendingUploadWarning} from '../web/media-sync-ui.js';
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

function fakeElement(tagName = 'div') {
  return {
    tagName, hidden:false, children:[], attributes:{}, parentNode:null,
    append(...children) {
      for (const child of children) {child.parentNode = this; this.children.push(child);}
    },
    replaceChildren(...children) {
      for (const child of this.children) child.parentNode = null;
      this.children = [];
      this.append(...children);
    },
    setAttribute(name, value) {this.attributes[name] = String(value);},
    remove() {
      if (!this.parentNode) return;
      this.parentNode.children = this.parentNode.children.filter(child => child !== this);
      this.parentNode = null;
    }
  };
}

test('async upload status appears below studio media controls with retry and discard', () => {
  const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  const controls = html.indexOf('<div class="transport">');
  const slot = html.indexOf('<div id="media-sync-slot"', controls);
  const endOfStage = html.indexOf('</section>', controls);
  assert.ok(controls >= 0 && slot > controls && slot < endOfStage, 'inline slot follows playback controls');
  const oldDocument = globalThis.document;
  const root = fakeElement('body'), target = fakeElement('div');
  root.append(target);
  root.querySelector = selector => selector === '#media-sync-slot' ? target : null;
  globalThis.document = {createElement: fakeElement};
  let render, retries = 0, discards = 0, dispose;
  const session = {
    subscribe(listener) {
      render = listener;
      listener({jobs:[{id:'one', direction:'upload', name:'signing.webm', status:'failed', error:'Network offline'}]});
      return () => {render = null;};
    },
    retry:async () => {retries++;},
    discard:async () => {discards++;}
  };
  try {
    dispose = mountMediaSyncUi({session, root});
    assert.equal(root.children.length, 1, 'no fixed overlay appended to the page');
    const bar = target.children[0];
    assert.equal(bar.className, 'media-sync-bar');
    assert.equal(bar.hidden, false);
    const jobs = bar.children[2];
    assert.equal(jobs.hidden, true);
    bar.children[1].onclick();
    assert.equal(jobs.hidden, false);
    assert.equal(jobs.children[0].children[0].textContent, 'signing.webm · failed: Network offline');
    jobs.children[0].children[1].onclick();
    jobs.children[0].children[2].onclick();
    assert.equal(retries, 1);
    assert.equal(discards, 1);
    render({jobs:[]});
    assert.equal(bar.hidden, true);
  } finally {
    dispose?.();
    globalThis.document = oldDocument;
  }
  assert.equal(target.children.length, 0);
});

test('legacy asynchronous upload progress is inline with cancel and verification states', () => {
  const oldDocument = globalThis.document;
  const root = fakeElement('body'), target = fakeElement('div');
  root.append(target);
  root.querySelector = selector => selector === '#media-sync-slot' ? target : null;
  globalThis.document = {createElement: fakeElement};
  let canceled = 0;
  try {
    const ui = mountInlineUploadProgress({root, onCancel:() => {canceled++;}});
    assert.equal(target.children.length, 1);
    const [label, progress, cancel] = target.children[0].children;
    ui.update(.42);
    assert.equal(label.textContent, 'Uploading video · 42%');
    assert.equal(progress.value, .42);
    cancel.onclick();
    assert.equal(canceled, 1);
    assert.equal(cancel.disabled, true);
    ui.update(1);
    assert.equal(label.textContent, 'Verifying and saving your submission…');
    ui.remove();
    assert.equal(target.children.length, 0);
  } finally {
    globalThis.document = oldDocument;
  }
});

test('media session exposes local acceptance and final-action journals without waiting for uploads',async()=>{
  const {createBrowserMediaStore}=await import('../web/browser-media-store.js');
  const {FakeIndexedDB}=await import('./helpers/fake-indexeddb.js');
  const store=createBrowserMediaStore({indexedDB:new FakeIndexedDB(),dbName:'session-durable',accountId:'student-a'});
  const accepted=[];
  const mock={acceptMedia:async args=>{accepted.push(args);return store.acceptMedia(args);},
    pumpQueue:()=>new Promise(()=>{}),ensureWorkflow:async()=>({workflowId:'wf',workflowGeneration:1}),stop(){}};
  const s=createMediaSession({userId:'student-a',store,uploadManager:mock,playbackManager:player()});
  const saved=await s.saveLocal({id:'media-local',blob:new Blob(['local']),context:{type:'feedback'}});
  assert.equal(saved.media.id,'media-local');
  assert.equal((await s.recover()).jobs.length,0);
  const result=await s.acceptMedia({mediaId:'media-local',target:{kind:'review',id:'r1'},
    destination:{kind:'feedback'},mutation:{client_request_id:'req-1'}});
  assert.equal(result.jobId,'req-1');
  assert.equal(accepted.length,1);
  assert.equal((await s.recover()).jobs.length,1);
  const req=await s.requestDone({kind:'review',id:'r1',payload:{client_request_id:'done-1'}});
  assert.equal(req.state,'local_pending');
  assert.equal((await store.getDraft({kind:'review',id:'r1'})).pendingActions.done.requestId,'done-1');
  s.dispose();
  assert.equal((await store.getJob('req-1')).status,'queued');
});

test('v2 startup retains legacy upload bytes and recovers them as a private manifested draft',async()=>{
  const {createBrowserMediaStore}=await import('../web/browser-media-store.js');
  const {FakeIndexedDB}=await import('./helpers/fake-indexeddb.js');
  const store=createBrowserMediaStore({indexedDB:new FakeIndexedDB(),dbName:'legacy-cutover',accountId:'legacy-user'});
  await store.saveLocal({id:'retained',blob:new Blob(['retained bytes']),job:{id:'legacy-job',status:'failed',
    destination:{kind:'submission',assignment_id:'assignment'},filename:'take.webm'}});
  const s=createMediaSession({userId:'legacy-user',protocolVersion:2,store,
    loadDependencies:async()=>({uploads:{createUploadManager:()=>({pumpQueue:async()=>{},stop(){}})}})});
  try {
    await s.ready;
    assert.equal(s.snapshot().error,null);
    assert.equal((await store.getJob('legacy-job')).status,'discarded');
    assert.equal((await store.getJob('legacy-job:v2')).protocolVersion,2);
    assert.equal((await store.readDraft({accountId:'legacy-user',assignmentId:'assignment'})).jobId,'legacy-job:v2');
    assert.equal(await (await store.readBlob('retained')).text(),'retained bytes');
    assert.equal(await store.readFinalIntent({accountId:'legacy-user',assignmentId:'assignment'}),null);
  }finally{s.dispose();}
});
