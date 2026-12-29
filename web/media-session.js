import {createOfflineMediaGrantStore} from './offline-media-grants.js';
import {studioConnectivity} from './studio-connectivity.js';
import {createWorkerUploadManager} from './media-sync-worker-client.js';
import {
  MEDIA_SYNC_EVENTS,
  isLocalMediaId,
  toLocalMediaRef,
  extractConfirmedAssetId,
  acquireLocalMediaUrl,
  dispatchMediaSyncEvent
} from './local-media.js';

// PR4 adapter. All PR2/PR3 factories are injected or loaded lazily: a standalone
// PR4 checkout must not import modules that have not yet merged.
const sessions = new Map();
const identity = user => String(user?.id || user?.user_id || user || '');
export function createMediaSession({user, userId = undefined, storage = undefined, store, uploadManager, playbackManager, transport, loadDependencies, enableOptionalModules = false, uploadQueueOnly = false, playbackOnly = false, protocolVersion = 1} = {}) {
  const accountId = identity(userId || user);
  if (!accountId) throw new Error('A signed-in account is required for media synchronization.');
  if (!playbackOnly && sessions.has(accountId)) {const active = sessions.get(accountId); active.retain(); return active;}
  const listeners = new Set(), jobs = new Map();
  let closed = false, references = 1, queue = playbackOnly ? null : uploadManager || null, player = playbackManager || null;
  let cachedPlayerFactory = null;
  let localStore = store || null, initError = null, unsubscribeWorkerConnectivity = null;
  const syncWaiters = new Map();
  const reflectJob = job => {
    if (closed || !job?.id) return;
    const previous = jobs.get(job.id);
    const assetId = extractConfirmedAssetId(job);
    jobs.set(job.id, {id:job.id,direction:'upload',name:job.filename||'Video',status:job.status,error:job.lastError||null,details:job.destination,stage:job.stage,updatedAt:job.updatedAt||Date.now(),durable:true,
      ...(job.mediaId?{mediaId:job.mediaId}:{}),
      ...(assetId?{assetId}:{}),
      ...(job.commentPublication?{commentPublication:job.commentPublication}:{}),
      ...(job.commentResult?{commentResult:job.commentResult}:{})});
    emit();
    if (job.status==='synced'&&!job.commentPublication&&previous?.status!=='synced') {
      dispatchMediaSyncEvent(MEDIA_SYNC_EVENTS.VIDEO_SYNCED, {
        kind:'video',
        accountId,
        jobId:job.id,
        mediaId:job.mediaId||null,
        localId:job.mediaId?toLocalMediaRef(job.mediaId):null,
        assetId
      });
    }
  };
  const emit = () => {for (const fn of [...listeners]) {try {fn(session.snapshot());} catch (error) {console.error(error);}}};
  const assertOpen = () => {if (closed) throw new Error('Media session ended. Sign in again.');};
  const asId = item => String(item?.id || item?.job_id || item?.client_request_id || item || '');
  const mutate = (id, patch) => {const prior = jobs.get(id); if (!prior) return; jobs.set(id, {...prior, ...patch,updatedAt:Date.now()}); emit();};
  async function initializeUploads(dependencies){
    if(!queue && enableOptionalModules && !loadDependencies && !store && typeof globalThis.Worker==='function') {
      try {
        queue=await createWorkerUploadManager({accountId,protocolVersion,onChange:reflectJob,onError:error=>{if(!closed){initError=error;emit();}}});
        if(closed){queue.stop();return;}
        unsubscribeWorkerConnectivity=studioConnectivity.subscribe(offline=>queue.setOnline(!offline));
      } catch(error){console.warn('Media worker unavailable; using existing local scheduler:',error.message);initError=null;}
    }
    queue ||= dependencies.uploads?.createUploadManager?.({
      store: localStore, transport, accountId, userId: accountId,
      protocolVersion,
      autoStart:false,
      inspectMetadata: blob => storage.inspectUploadMetadata(blob),
      onChange: reflectJob
    });
    if (localStore?.listJobs) {
      for (const job of await localStore.listJobs(accountId)) {
        jobs.set(job.id, {id:job.id, direction:'upload', name:job.filename || 'Video',
          status:job.status, error:job.lastError || null, details:job.destination,stage:job.stage,updatedAt:job.updatedAt||0,durable:true,
          ...(job.commentPublication?{commentPublication:job.commentPublication,mediaId:job.mediaId}:{})});
      }
      emit();
    }
  }
  const ready = (async () => {
    if (queue && player) return;
    if (!loadDependencies && !enableOptionalModules) return;
    try {
      const dependencies = loadDependencies ? await loadDependencies() : await (async () => {
        const modules = await Promise.allSettled([
          import('./browser-media-store.js'), import('./upload-manager.js'),
          import('./playback-manager.js'), import('./cloudflare-media-transport.js'),
          import('./cached-player.js')
        ]);
        if (modules.some(result => result.status !== 'fulfilled')) return null;
        return {store: modules[0].value, uploads: modules[1].value, playback: modules[2].value,
          transport: modules[3].value, cachedPlayer: modules[4].value};
      })();
      if (closed || !dependencies) return;
      cachedPlayerFactory = dependencies.cachedPlayer?.createCachedPlayer || null;
      const createStore = dependencies.store?.createBrowserMediaStore;
      localStore ||= createStore?.({accountId, userId: accountId});
      const createTransport = dependencies.transport?.createCloudflareMediaTransport;
      transport ||= createTransport?.({storage, accountId, userId: accountId});
      if(!playbackOnly)await initializeUploads(dependencies);
      if(closed)return;
      if (!uploadQueueOnly && !player && dependencies.playback?.createPlaybackManager && localStore) {
        // PR3 uses versioned asset descriptors while PR2 persists account-
        // scoped media by string key. Adapt their stores without importing
        // either unfinished implementation on PR4's base branch.
        const versionedId = (assetId, version) => 'playback:' + assetId + ':' + version;
        const localPreview=(id,blob)=>{
          if(blob && accountId===String(storage?.user?.id||''))storage?.queueThumbnailsForAsset?.(id,blob);
          return blob;
        };
        const playbackStore = {
          async readBlob({assetId, version, accountId: owner}) {
            // A verified grant or online permission precedes this lookup. A canonical
            // committed-asset alias can reuse retained immutable upload bytes.
            const alias = await localStore.getAssetAlias?.(assetId, owner);
            if (alias?.mediaId) {
              const retained = await localStore.readBlob(alias.mediaId, owner);
              if (retained?.size) return localPreview(assetId,retained);
            }
            const versioned = await localStore.readBlob(versionedId(assetId, version), owner);
            if (versioned) return localPreview(assetId,versioned);
            // Never reuse an older unversioned file if the immutable source
            // changed. Only a matching, explicitly stamped upload is eligible.
            const legacy = await localStore.getMedia?.(assetId, owner);
            if (legacy?.metadata?.sourceKey === version) return localPreview(assetId,await localStore.readBlob(assetId, owner));
            // An expired R2 asset may be absent from today's D1 asset list,
            // so its source key is no longer available. Asset IDs are immutable:
            // after server permission succeeds, an older locally retained
            // versioned blob for this exact asset ID is still safe to use.
            const historical=(await localStore.listMedia?.(owner) || []).find(item =>
              item.id.startsWith('playback:'+assetId+':') && item.kind==='download' &&
              item.size);
            return historical ? localPreview(assetId,await localStore.readBlob(historical.id, owner)) : null;
          },
          async attachCachedFingerprint({assetId,version,accountId:owner,digestAlg,digest,size,mime}){
            const id=versionedId(assetId,version),source=storage?.records?.get(assetId);
            const row=await localStore.attachCachedFingerprint({id,owner,digestAlg,digest,size,mime,
              metadata:{assetId,sourceKey:version,availableAt:source?.created_at??null}});
            return row?localPreview(assetId,await localStore.readBlob(id,owner)):null;
          },
          async saveLocal({assetId, version, accountId: owner, blob, fingerprint}) {
            const source=storage?.records?.get(assetId);
            const id=versionedId(assetId,version);
            await localStore.saveLocal({id, owner,
              blob, kind:'download', disposable:true,
              metadata:{assetId,sourceKey:version,availableAt:source?.created_at ?? null}});
            const saved=await localStore.fingerprintMedia(id,owner);
            if(fingerprint && (saved.digest!==fingerprint.digest || saved.size!==fingerprint.size)){
              await localStore.evictDisposableMedia({owner,ids:[id]});
              throw new Error('Downloaded media fingerprint does not match the authorized source.');
            }
            localPreview(assetId,blob);
            return saved;
          }
        };
        const offlineGrants = createOfflineMediaGrantStore();
        player = dependencies.playback.createPlaybackManager({
          store:playbackStore,
          getAccountId:() => accountId,
          authorize: async asset => {
            const permission = await storage?.authorizeMedia?.(asset.assetId || asset.id,
              {version:asset.version});
            return {allowed:true,download_available:permission?.download_available !== false,
              ...(permission?.grant ? {grant:permission.grant} : {}),
              asset_id:permission?.asset_id,digestAlg:permission?.digestAlg,digest:permission?.digest,size:permission?.size,mime:permission?.mime};
          },
          loadGrant: offlineGrants.loadGrant,
          saveGrant: offlineGrants.saveGrant,
          verifyOfflineGrant: offlineGrants.verifyOfflineGrant,
          download: async (asset, {signal}) => fetch('/media/' + encodeURIComponent(asset.assetId || asset.id),
            {credentials:'same-origin',signal,cache:'no-store'}),
          // Follow the Studio's network state; never invent a grant offline.
          isOffline:() => studioConnectivity.isOffline(),
        });
      }
      if(queue?.start)queue.start();
      else if (queue?.pumpQueue) void Promise.resolve(queue.pumpQueue()).catch(error => {initError = error; emit();});
    } catch (error) {initError = error; emit();}
  })();
  const session = {
    retain() {assertOpen(); references++; return session;},
    release() {if (--references <= 0) session.dispose();},
    userId: accountId, get store() {return playbackOnly ? null : localStore;}, get uploadManager() {return queue;},
    get playbackManager() {return player;}, get cachedPlayerFactory() {return cachedPlayerFactory;},
    get queueAvailable() {return !!queue?.enqueue;},
    get commentQueueAvailable() {return !!queue?.supportsCommentPublication;},
    async enqueueComment(blob,publication) {
      assertOpen();await ready;assertOpen();
      if(!queue?.supportsCommentPublication)throw Error('Background comment synchronization unavailable.');
      let job;
      try {
        job=await queue.enqueue({blob,filename:blob.name||'video-feedback.webm',destination:{kind:'reference',filename:blob.name||'video-feedback.webm'},
          commentPublication:{...publication,state:'queued'},clientRequestId:publication.record.commentId,mediaId:publication.record.commentId});
      } catch(error) {
        // A worker may terminate between the committed IndexedDB transaction
        // and its reply. Reconcile the exact intent before reporting failure.
        const existing=await localStore.getJob(publication.record.commentId,accountId);
        const persisted=existing?.commentPublication;
        if(!persisted||persisted.record.requestId!==publication.record.requestId||
          persisted.target.id!==publication.target.id||persisted.target.class_id!==publication.target.class_id)throw error;
        job=existing;reflectJob(job);
      }
      return {id:'local:'+job.mediaId,job_id:job.id};
    },
    retryComment(id){assertOpen();return queue?.retryComment?.(id)||Promise.reject(Error('Reload to restart background synchronization'));},
    describeAsset(assetId) {
      const id = String(assetId), record = storage?.records?.get(id) || {};
      return {...record, assetId:id,
        version:String(record.sourceKey || record.source_key || record.object_key ||
          record.version || record.etag || id)};
    },
    ready,
    snapshot() {return {userId: accountId, jobs: [...jobs.values()].map(x => ({...x})),
      uploading: [...jobs.values()].filter(x => ['queued','uploading','retrying'].includes(x.status)).length,
      pending: [...jobs.values()].filter(x => !['synced','discarded'].includes(x.status) && x.direction === 'upload').length,
      downloading: [...jobs.values()].filter(x => x.direction === 'download' && x.status === 'downloading').length,
      error: initError?.message || null};},
    subscribe(listener) {assertOpen(); listeners.add(listener); listener(session.snapshot()); return () => listeners.delete(listener);},
    async trackUpload(operation, {name = 'Video', type = 'upload', activityId, automaticRetry=false} = {}) {
      if(playbackOnly)throw Error('This viewer is read-only.');
      assertOpen(); const id = activityId || globalThis.crypto?.randomUUID?.() || String(Date.now()) + ':' + Math.random();
      jobs.set(id, {id, name, direction:'upload', type, status:'uploading',updatedAt:Date.now()}); emit();
      try {const result = await operation(); mutate(id, {status: 'synced'}); return result;}
      catch (error) {mutate(id, {status: 'failed', stage:automaticRetry?'retry_wait':undefined,error: error?.message || String(error)}); throw error;}
    },
    async enqueue(blob, details = {}, {fallback} = {}) {
      assertOpen(); await ready; assertOpen();
      const name = details.filename || blob?.name || 'Video';
      if (!queue?.enqueue) {
        if (!fallback) throw new Error('The upload queue is not available.');
        return session.trackUpload(() => fallback(blob, details), {name});
      }
      // PR2 owns the atomic blob+job write. Destination is its required
      // structured field; a generic "details" property would be ignored.
      const job = await queue.enqueue({blob, destination:details, filename:name,
        metadata:details.metadata || {}, accountId, userId:accountId});
      const id = asId(job);
      if (!id) throw new Error('The upload queue did not return a job ID.');
      if(!jobs.has(id))jobs.set(id, {id, direction:'upload', name, status:'queued', details,durable:true,updatedAt:Date.now()}); emit();
      void Promise.resolve(queue.pumpQueue?.()).catch(error => mutate(id, {status:'failed', error:error.message}));
      return {pending:true, job_id:id, job};
    },
    // Distinct local and server boundaries. A successful IndexedDB transaction
    // is sufficient for UI acceptance; neither method waits for network bytes.
    async saveLocal({blob, context = {}, ...options} = {}) {
      assertOpen(); await ready; assertOpen();
      if (!session.store?.saveLocal) throw new Error('Durable local media storage is unavailable.');
      return localStore.saveLocal({blob, owner:accountId, metadata:context, ...options});
    },
    async acceptMedia({mediaId, destination, target, mutation} = {}) {
      assertOpen(); await ready; assertOpen();
      if (!queue?.acceptMedia) throw new Error('The durable acceptance queue is not available.');
      const receipt = await queue.acceptMedia({mediaId,destination,target,mutation,owner:accountId});
      jobs.set(receipt.jobId,{id:receipt.jobId,direction:'upload',
        name:mutation?.filename || 'Video',status:'queued',details:destination,durable:true,updatedAt:Date.now()});
      emit();
      return receipt;
    },
    async ensureWorkflow(jobId) {
      assertOpen(); await ready; assertOpen();
      if (!queue?.ensureWorkflow) throw new Error('Workflow registration is unavailable.');
      return queue.ensureWorkflow(jobId);
    },
    get submissionJournal() {return session.store;},
    async requestDone(target) {
      assertOpen(); await ready; assertOpen();
      if (!session.store?.requestDone) throw new Error('Persistent review actions are unavailable.');
      return localStore.requestDone({...target,accountId});
    },
    async requestSubmit(target) {
      assertOpen(); await ready; assertOpen();
      if (!session.store?.requestSubmit) throw new Error('Persistent submission actions are unavailable.');
      return localStore.requestSubmit({...target,accountId});
    },
    async requestPublish(target) {
      assertOpen(); await ready; assertOpen();
      if (!session.store?.requestPublish) throw new Error('Persistent publication actions are unavailable.');
      return localStore.requestPublish({...target,accountId});
    },
    async recover() {
      assertOpen(); await ready; assertOpen();
      if(playbackOnly)return {jobs:[],drafts:[]};
      queue?.wake?.();
      return {jobs:await localStore?.listJobs?.(accountId) || [],
        drafts:await localStore?.listDrafts?.(accountId) || []};
    },
    async awaitSynced(job) {
      assertOpen(); const id = asId(job);
      if (!queue?.awaitSynced) return job;
      if(!syncWaiters.has(id)){
        const wait=queue.awaitSynced(id).then(result=>{mutate(id,{status:'synced'});return result;}).finally(()=>syncWaiters.delete(id));
        syncWaiters.set(id,wait);
      }
      return syncWaiters.get(id);
    },
    async retry(id) {
      assertOpen(); if (!queue?.retry) throw new Error('Retry requires the durable upload queue.');
      const prior=jobs.get(id);
      mutate(id,{status:'retrying',stage:undefined,error:null});
      const optimistic=jobs.get(id);
      try{return await queue.retry(id);}catch(error){if(prior&&jobs.get(id)===optimistic){jobs.set(id,prior);emit();}throw error;}
    },
    async discard(id) {assertOpen(); if (!queue?.discard) throw new Error('Discard requires the durable upload queue.'); await queue.discard(id); mutate(id, {status:'discarded'});},
    async acquireUrl(assetId, {signal} = {}) {
      assertOpen(); await ready; assertOpen();
      const id = String(assetId), token = 'download:' + id;
      if (isLocalMediaId(id)) {
        return acquireLocalMediaUrl(id, {
          session,
          owner: accountId,
          expectedOwner: () => (closed ? '' : accountId)
        });
      }
      if (player?.acquireUrl) {
        jobs.set(token, {id:token, name:id, direction:'download', status:'downloading'}); emit();
        const asset = session.describeAsset(id);
        try {const lease = await player.acquireUrl(asset, {signal, accountId}); mutate(token,{status:'synced'}); return lease;}
        catch (error) {mutate(token,{status:'failed',error:error.message}); throw error;}
      }
      if (!storage?.cachedPlaybackUrl) throw new Error('Playback is unavailable.');
      jobs.set(token,{id:token,name:id,direction:'download',status:'downloading'}); emit();
      try {const url = await storage.cachedPlaybackUrl(id); mutate(token,{status:'synced'}); return {url, release() {}};}
      catch (error) {mutate(token,{status:'failed',error:error.message}); throw error;}
    },
    invalidateAsset(assetId, options = {}) {player?.invalidateAsset?.(assetId, options); jobs.delete('download:' + assetId); emit();},
    async bindPlayer(element, assetId, options) {return bindMediaPlayer(element, assetId, {session, ...options});},
    dispose() {
      if (closed) return;
      globalThis.window?.removeEventListener?.('pagehide',onPageHide);
      closed = true; if(!playbackOnly)sessions.delete(accountId);
      // Abort active work on logout without assigning it to another real user.
      // PR2 requires a nonempty replacement account ID.
      // Stop the previous account's runner outright. Never create a
      // synthetic account scheduler on logout; its records stay recoverable.
      unsubscribeWorkerConnectivity?.();
      queue?.stop?.();
      player?.destroy?.();
      for (const job of jobs.values()) if (job.direction === 'download') player?.invalidateAsset?.(job.name);
      listeners.clear(); jobs.clear();
    }
  };
  const onPageHide=()=>session.dispose();
  globalThis.window?.addEventListener?.('pagehide',onPageHide,{once:true});
  if(!playbackOnly)sessions.set(accountId, session);
  return session;
}
export function getMediaSession(userId) {return sessions.get(identity(userId)) || null;}
const playerBindings = new WeakMap();
export function clearMediaPlayer(element) {
  playerBindings.get(element)?.clear();
}
// Returns a promise only for a player waiting for an explicit Play gesture.
// Custom transport controls can use this rather than calling video.play()
// before a remote source has been fetched.
export function requestMediaPlayerPlay(element) {
  const binding = playerBindings.get(element);
  return binding?.manualPlay?.() || null;
}
export async function bindMediaPlayer(element, assetId, {session, fallback, onError, onLoaded, deferDownload = false} = {}) {
  clearMediaPlayer(element);
  let disposed = false, lease = null, generation = Symbol('player');
  const state = {assetId, generation, clear() {
    disposed = true; if (lease) lease.release?.();
    if (playerBindings.get(element) === state) {
      playerBindings.delete(element);
      if (element?.dataset) delete element.dataset.mediaAssetId;
    }
  }};
  playerBindings.set(element, state);
  if (element?.dataset && assetId) element.dataset.mediaAssetId=String(assetId);
  if (!assetId || !element) return state;
  const localRef = isLocalMediaId(String(assetId));
  if (deferDownload && !localRef && typeof document !== 'undefined') {
    const action = document.createElement('button');
    action.type = 'button';
    action.className = 'media-manual-play';
    action.textContent = '▶ Play video (download if needed)';
    action.setAttribute('aria-label', 'Play this video; download it if necessary');
    element.insertAdjacentElement('afterend', action);
    let starting = null;
    state.manualPlay = () => {
      if (disposed) return null;
      if (starting) return starting;
      action.disabled = true;
      action.textContent = 'Loading video…';
      starting = (async () => {
        const current = await bindMediaPlayer(element, assetId, {session, fallback, onError});
        if (!element.getAttribute('src')) throw new Error('This video could not be downloaded.');
        if (!element.isConnected) return current;
        await element.play();
        onLoaded?.();
        return current;
      })().catch(error => {
        onError?.(error);
        throw error;
      }).finally(() => {
        starting = null;
        if (action.isConnected) {
          action.disabled = false;
          action.textContent = '▶ Play video (download if needed)';
        }
      });
      return starting;
    };
    action.addEventListener('click', () => {void state.manualPlay()?.catch(() => {});});
    state.clear = () => {
      if (disposed) return;
      disposed = true;
      action.remove();
      if (playerBindings.get(element) === state) {
        playerBindings.delete(element);
        if (element?.dataset) delete element.dataset.mediaAssetId;
      }
    };
    return state;
  }
  await session?.ready;
  if (disposed || playerBindings.get(element) !== state) return state;
  if (!localRef && session?.cachedPlayerFactory && session.playbackManager) {
    // Use PR3's authoritative player when available; its own spinner,
    // source-generation guard, and URL lease cleanup replace the fallback.
    if (typeof document !== 'undefined' && !document.querySelector('link[data-cached-player]')) {
      const stylesheet = document.createElement('link');
      stylesheet.rel = 'stylesheet'; stylesheet.href = new URL('./cached-player.css',import.meta.url).href;
      stylesheet.dataset.cachedPlayer = 'true';
      document.head.append(stylesheet);
    }
    const player = session.cachedPlayerFactory({video:element,
      playbackManager:session.playbackManager, onError:onError || (() => {})});
    state.clear = () => {
      if (disposed) return;
      disposed = true; player.destroy();
      if (playerBindings.get(element) === state) {
        playerBindings.delete(element);
        if (element?.dataset) delete element.dataset.mediaAssetId;
      }
    };
    state.retry = () => player.retry();
    try {await player.load(session.describeAsset(assetId));} catch { /* PR3 already displays retry UI. */ }
    return state;
  }
  let retry = element.parentElement?.querySelector('[data-media-retry-for]');
  if (!retry && element.parentElement && typeof document !== 'undefined') {
    retry = document.createElement('button');
    retry.type = 'button'; retry.className = 'media-player-retry';
    retry.dataset.mediaRetryFor = ''; retry.hidden = true; retry.textContent = 'Retry video download';
    element.parentElement.append(retry);
  }
  const load = async () => {
    if (disposed) return;
    element.setAttribute('aria-busy', 'true');
    element.classList.add('media-player-loading');
    if (retry) retry.hidden = true;
    try {
      const result = session ? await session.acquireUrl(assetId) : {url:await fallback?.(assetId)};
      if (disposed || playerBindings.get(element) !== state) {result?.release?.(); return;}
      lease?.release?.(); lease = typeof result === 'string' ? {url:result,release() {}} : result;
      const url = lease?.url || lease?.href || lease?.objectUrl;
      if (!url) throw new Error('The video is not ready for playback.');
      element.src = url; element.load?.();
    } catch (error) {
      if (!disposed) {if (retry) retry.hidden = false; onError?.(error);}
    } finally {
      if (!disposed) {element.removeAttribute('aria-busy'); element.classList.remove('media-player-loading');}
    }
  };
  if (retry) retry.onclick = () => void load();
  state.retry = load;
  await load();
  return state;
}
