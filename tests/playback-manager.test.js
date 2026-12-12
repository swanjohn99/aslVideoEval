import test from 'node:test';
import assert from 'node:assert/strict';
import {createPlaybackManager} from '../web/playback-manager.js';

const asset = (id = 'one', version = 'v1') => ({id, version, size: 5});
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => {resolve = yes; reject = no;});
  return {promise, resolve, reject};
};
function fixture(extra = {}) {
  let account = 'student-a', offline = false, ticks = Date.UTC(2026, 10, 18);
  let downloads = 0, authorizations = 0;
  const blobs = new Map(), grants = new Map(), created = [], revokedUrls = [];
  const key = ({assetId, version, accountId}) => JSON.stringify([accountId, assetId, version]);
  const store = {
    async readBlob(info) {return blobs.get(key(info)) || null;},
    async saveLocal(info) {blobs.set(key(info), info.blob);},
  };
  let downloader = async () => new Blob(['video']);
  const manager = createPlaybackManager({
    store, getAccountId: () => account,
    authorize: async () => {authorizations++; return {allowed: true};},
    download: (...args) => {downloads++; return downloader(...args);},
    loadGrant: async info => grants.get(key(info)),
    saveGrant: async info => grants.set(key(info), info.grant),
    verifyOfflineGrant: async () => true,
    isOffline: () => offline, now: () => ticks,
    createObjectURL: () => {const url = 'blob:test-' + (created.length + 1); created.push(url); return url;},
    revokeObjectURL: url => revokedUrls.push(url),
    ...extra,
  });
  return {manager, blobs, grants, key, store, created, revokedUrls,
    setDownloader: value => downloader = value,
    setAccount: value => account = value,
    setOffline: value => offline = value,
    setTime: value => ticks = value,
    get downloads() {return downloads;}, get authorizations() {return authorizations;},
  };
}

test('complete local files are authorized and used before any download', async () => {
  const f = fixture();
  const cached = new Blob(['video']);
  f.blobs.set(f.key({assetId: 'one', accountId: 'student-a', version: 'v1'}), cached);
  assert.equal(await f.manager.resolveBlob(asset()), cached);
  assert.equal(f.downloads, 0);
  assert.equal(f.authorizations, 1);
  f.manager.destroy();
});

test('concurrent readers share one download and cancellation only removes its own reader', async () => {
  const f = fixture(), pending = deferred();
  f.setDownloader(() => pending.promise);
  const abort = new AbortController();
  const first = f.manager.resolveBlob(asset(), {signal: abort.signal});
  const second = f.manager.resolveBlob(asset());
  abort.abort();
  await assert.rejects(first, {name: 'AbortError'});
  pending.resolve(new Blob(['video']));
  assert.equal((await second).size, 5);
  assert.equal(f.downloads, 1);
  assert.equal(f.blobs.size, 1);
  f.manager.destroy();
});

test('download queue has a concurrency limit and skips abandoned queued requests', async () => {
  const first = deferred(), f = fixture({maxConcurrent: 1});
  f.setDownloader(media => media.id === 'a' ? first.promise : new Blob(['video']));
  const busy = f.manager.resolveBlob(asset('a'));
  const abort = new AbortController();
  const queued = f.manager.resolveBlob(asset('b'), {signal: abort.signal});
  abort.abort();
  await assert.rejects(queued, {name: 'AbortError'});
  first.resolve(new Blob(['video']));
  await busy;
  assert.equal(f.downloads, 1);
  f.manager.destroy();
});

test('source-version changes reject a late old response and never store it', async () => {
  const old = deferred(), f = fixture();
  f.setDownloader(media => media.version === 'v1' ? old.promise : new Blob(['video']));
  const stale = f.manager.resolveBlob(asset('one', 'v1'));
  const fresh = f.manager.resolveBlob(asset('one', 'v2'));
  old.resolve(new Blob(['video']));
  await assert.rejects(stale, error => error.code === 'ABORTED' || error.code === 'STALE_SOURCE');
  assert.equal((await fresh).size, 5);
  assert.deepEqual([...f.blobs.keys()], [f.key({accountId: 'student-a', assetId: 'one', version: 'v2'})]);
  f.manager.destroy();
});

test('URL leases are reference counted and held until the last consumer releases', async () => {
  const f = fixture();
  const [a, b] = await Promise.all([f.manager.acquireUrl(asset()), f.manager.acquireUrl(asset())]);
  assert.equal(a.url, b.url);
  assert.equal(f.created.length, 1);
  a.release();
  assert.deepEqual(f.revokedUrls, []);
  f.manager.invalidateAsset('one'); // Ordinary source transition respects leases.
  assert.deepEqual(f.revokedUrls, []);
  b.release(); b.release();
  assert.deepEqual(f.revokedUrls, [a.url]);
  f.manager.destroy();
});

test('revocation invalidates the source and forcibly revokes active URLs', async () => {
  const f = fixture(), events = [];
  f.manager.onInvalidate(event => events.push(event));
  const lease = await f.manager.acquireUrl(asset());
  f.manager.invalidateAsset('one', {reason: 'revoked'});
  assert.deepEqual(f.revokedUrls, [lease.url]);
  assert.equal(events[0].reason, 'revoked');
  await assert.rejects(f.manager.resolveBlob(asset()), {code: 'REVOKED'});
  lease.release();
  assert.deepEqual(f.revokedUrls, [lease.url]);
  f.manager.destroy();
});

test('account change cancels playback, removes leases, and isolates cached media', async () => {
  const f = fixture();
  const lease = await f.manager.acquireUrl(asset());
  f.setAccount('student-b');
  f.manager.handleAccountChange();
  assert.deepEqual(f.revokedUrls, [lease.url]);
  const second = await f.manager.acquireUrl(asset());
  assert.notEqual(second.url, lease.url);
  assert.equal(f.blobs.size, 2);
  second.release(); lease.release(); f.manager.destroy();
});

test('offline grants are bound to account, asset, version, and a maximum 24 hours', async () => {
  const f = fixture(), start = Date.UTC(2026, 10, 18);
  f.blobs.set(f.key({accountId: 'student-a', assetId: 'one', version: 'v1'}), new Blob(['video']));
  f.grants.set(f.key({accountId: 'student-a', assetId: 'one', version: 'v1'}), {
    accountId: 'student-a', assetId: 'one', version: 'v1', issuedAt: start,
    expiresAt: start + 3 * 24 * 60 * 60 * 1000,
  });
  f.setOffline(true);
  f.setTime(start + 23 * 60 * 60 * 1000);
  assert.equal((await f.manager.resolveBlob(asset())).size, 5);
  f.setTime(start + 24 * 60 * 60 * 1000);
  await assert.rejects(f.manager.resolveBlob(asset()), {code: 'OFFLINE_GRANT_EXPIRED'});
  assert.equal(f.downloads, 0);
  f.manager.destroy();
});

test('offline grants must be independently verified and cannot fetch missing files', async () => {
  const now = Date.UTC(2026, 10, 18);
  const f = fixture({verifyOfflineGrant: async () => false});
  f.grants.set(f.key({assetId: 'one', version: 'v1', accountId: 'student-a'}), {
    assetId: 'one', version: 'v1', accountId: 'student-a', issuedAt: now, expiresAt: now + 3600000,
  });
  f.setOffline(true);
  await assert.rejects(f.manager.resolveBlob(asset()), {code: 'OFFLINE_GRANT_EXPIRED'});
  f.manager.destroy();
  const g = fixture();
  g.grants.set(g.key({assetId: 'one', version: 'v1', accountId: 'student-a'}), {
    assetId: 'one', version: 'v1', accountId: 'student-a', issuedAt: now, expiresAt: now + 3600000,
  });
  g.setOffline(true);
  await assert.rejects(g.manager.resolveBlob(asset()), {code: 'OFFLINE_NOT_CACHED'});
  assert.equal(g.downloads, 0);
  g.manager.destroy();
});

test('offline access is revoked when the 24-hour grant timer expires during playback', async () => {
  const tasks = [];
  const f = fixture({setTimeoutFn: callback => {tasks.push(callback); return tasks.length;}, clearTimeoutFn: () => {}});
  const now = Date.UTC(2026, 10, 18);
  f.blobs.set(f.key({assetId: 'one', version: 'v1', accountId: 'student-a'}), new Blob(['video']));
  f.grants.set(f.key({assetId: 'one', version: 'v1', accountId: 'student-a'}), {
    assetId: 'one', version: 'v1', accountId: 'student-a', issuedAt: now, expiresAt: now + 3600000,
  });
  f.setOffline(true);
  const lease = await f.manager.acquireUrl(asset());
  tasks[0]();
  assert.deepEqual(f.revokedUrls, [lease.url]);
  f.manager.destroy();
});

test('wrong byte count never becomes a playable or persisted file', async () => {
  const f = fixture();
  f.setDownloader(() => new Blob(['short']));
  await assert.rejects(f.manager.resolveBlob({...asset(), size: 10}), {code: 'INCOMPLETE_MEDIA'});
  assert.equal(f.blobs.size, 0);
  f.manager.destroy();
});

test('Play downloads a deleted local video again when its server asset remains available',async()=>{
  const f=fixture(), a=asset();
  const first=await f.manager.acquireUrl(a);
  assert.equal(f.downloads,1);
  first.release();
  // Simulate "Clear storage now" removing the cached complete blob.
  f.blobs.delete(f.key({assetId:'one',version:'v1',accountId:'student-a'}));
  const restored=await f.manager.acquireUrl(a);
  assert.equal(f.downloads,2);
  assert.equal((await f.store.readBlob({assetId:'one',version:'v1',accountId:'student-a'})).size,5);
  restored.release();
  f.manager.destroy();
});

test('an expired R2 asset still plays a complete cached copy without downloading', async () => {
  const f = fixture({authorize: async () => ({allowed:true, download_available:false})});
  const cached = new Blob(['video']);
  f.blobs.set(f.key({assetId:'one',version:'v1',accountId:'student-a'}),cached);
  assert.equal(await f.manager.resolveBlob(asset()), cached);
  assert.equal(f.downloads,0);
  f.manager.destroy();
});

test('expired R2 asset without local bytes says video no longer available and never downloads', async () => {
  const f = fixture({authorize: async () => ({allowed:true, download_available:false})});
  await assert.rejects(f.manager.resolveBlob(asset()),{code:'VIDEO_EXPIRED',message:'Video no longer available.'});
  assert.equal(f.downloads,0);
  f.manager.destroy();
});

test('actual permission revocation still denies locally cached media', async () => {
  const f = fixture({authorize: async () => ({allowed:false, download_available:false})});
  f.blobs.set(f.key({assetId:'one',version:'v1',accountId:'student-a'}),new Blob(['video']));
  await assert.rejects(f.manager.resolveBlob(asset()),error =>
    ['ABORTED','REVOKED'].includes(error.code));
  // Once the in-flight job is cancelled, a new request must be denied.
  await assert.rejects(f.manager.resolveBlob(asset()),{code:'REVOKED'});
  assert.equal(f.downloads,0);
  f.manager.destroy();
});

test('trusted permission fingerprint reuses local bytes before download; a different asset permission cannot',async()=>{
  const digest='a'.repeat(64);
  let attached=0;
  const cached=new Blob(['video']);
  const f=fixture({authorize:async asset=>({allowed:true,asset_id:asset.id==='wrong'?'another':asset.id,
    digestAlg:'sha256-chunks-10m-v1',digest,size:5,mime:'video/mp4'})});
  f.store.attachCachedFingerprint=async info=>{
    attached++;assert.equal(info.digest,digest);assert.equal(info.accountId,'student-a');return cached;
  };
  try{
    assert.equal(await f.manager.resolveBlob(asset('copy')),cached);
    assert.equal(attached,1);assert.equal(f.downloads,0);
    assert.equal((await f.manager.resolveBlob(asset('wrong'))).size,5);
    assert.equal(attached,1);assert.equal(f.downloads,1);
  }finally{f.manager.destroy();}
});
test('revoked permission cannot reach the cross-ID digest cache',async()=>{
  let attached=0;
  const f=fixture({authorize:async()=>({allowed:false,asset_id:'one',
    digestAlg:'sha256-chunks-10m-v1',digest:'a'.repeat(64),size:5})});
  f.store.attachCachedFingerprint=async()=>{attached++;return new Blob(['video']);};
  try{await assert.rejects(f.manager.resolveBlob(asset()),error=>['ABORTED','REVOKED'].includes(error.code));assert.equal(attached,0);assert.equal(f.downloads,0);}
  finally{f.manager.destroy();}
});
