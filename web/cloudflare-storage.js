import {validAttachmentNode,isAttachmentId} from './rich-text-attachment.js';
import {createAttachmentUploadAdapter} from './attachment-upload-adapter.js';
import {trimVideo} from './video-trimmer.js';
import {CloudCacheStorage} from './cloud-cache-storage.js';
import {reviewFingerprint} from './review-version.js';
import {forgetLocalThumbnail} from './local-thumbnails.js';
import {inspectVideoBlob} from './media-inspection.js';
import {createLifecycleClient} from './lifecycle-client.js?v=20261122-local-library';
import {createMediaSession, bindMediaPlayer, clearMediaPlayer} from './media-session.js';
import {studioConnectivity} from './studio-connectivity.js';
import {createOfflineMediaGrantStore} from './offline-media-grants.js';
import {createR2ThumbnailManager} from './r2-thumbnails.js';
import {eligibleForAutomaticDownload, eligibleForLocalCleanup, readLocalVideoRetention, saveLocalVideoRetention, readNoAutoDownload, saveNoAutoDownload} from './local-video-retention.js';
import {createCommentController} from './classes-data/comment-controller.js';
import {createStudentStudioStore} from './classes-data/student-studio-store.js';
import {createStudentResponseStore} from './classes-data/student-response-store.js';
import {createTeacherStudioStore} from './classes-data/teacher-studio-store.js';
import {projectStudentStudioData,projectTeacherStudioData,findTeacherStudioDraftTarget} from './classes-data/student-studio-projection.js';

export async function probeVideo(blob) {
  // MediaRecorder WebM files can report Infinity in an HTMLVideoElement.
  // Read the container timestamps with the same library used by the renderer.
  return inspectVideoBlob(blob, async ({input, track}) => {
    if (!track) throw new Error('Choose a file containing a video track.');
    return {duration: await input.computeDuration(), width: await track.getDisplayWidth(), height: await track.getDisplayHeight()};
  });
}

export class CloudflareStorage extends CloudCacheStorage {
  constructor() {
    super();
    this.mode = 'cloudflare';
    this.view = new URLSearchParams(globalThis.location?.search || '').get('view');
    this.records = new Map();
    this.revokedMedia = new Set();
    this.mediaSession = null;
    this.commentControllers = new Map();
    this.studentClassStore = null;
    this.studentResponseStore = null;
    this.lastStudentProjection = null;
    this.lastStudentSyncAt = 0;
    this.teacherClassStore = null;
    this.lastTeacherProjection = null;
    this.lastTeacherSyncAt = 0;
    this.pendingOperationalState = null;
    this.attachmentUploads=createAttachmentUploadAdapter(this);
    this.offlineMediaGrants = createOfflineMediaGrantStore();
    this.localVideoRetentionDays = null;
    this.noAutoVideoDownload = false;
    this.lastLocalCleanupAt = 0;
    // Leases obtained for legacy URLs share the versioned playback-manager
    // cache with Preview and the feedback-panel player.
    this.mediaLeases = new Map();
    this.thumbnailManager = createR2ThumbnailManager({
      getAccountId: () => this.user?.id,
      onUpdated: assetId => {
        if (typeof window !== 'undefined')
          window.dispatchEvent(new CustomEvent('still-library-thumbnail-ready', {detail:{assetId}}));
      }
    });
    this.unmountSync = null;
    this.removePendingWarning = null;
    this.channel = typeof window !== 'undefined' && typeof BroadcastChannel === 'function' ? new BroadcastChannel('still-cloud-media') : null;
    this.channel?.addEventListener('message', event => {
      if (event.data.userId === this.user?.id && event.data.assetId) {
        void this.evictMedia(event.data.assetId);
        if (event.data.publishedAssetId) this.pendingPublishedAsset = event.data.publishedAssetId;
        window.dispatchEvent(new CustomEvent('still-cloud-published'));
      }
    });
    this.channel?.addEventListener('message', event => {
      if (event.data.userId === this.user?.id && event.data.reviewPublished) window.dispatchEvent(new CustomEvent('still-cloud-published'));
    });
  }
  getCommentController(isTeacher,request){
    if(!this.user?.id)throw Error('Sign in to access comments.');
    const role=Boolean(isTeacher);
    if(!this.commentControllers.has(role))this.commentControllers.set(role,createCommentController({accountId:this.user.id,isTeacher:role,request,online:()=>!studioConnectivity.isOffline()}));
    return this.commentControllers.get(role);
  }
  setUser(user) {
    if (this.user?.id === user?.id) return;
    for(const controller of this.commentControllers.values())controller.close();
    this.commentControllers.clear();
    this.mediaSession?.release();
    this.lifecycle?.dispose(); this.lifecycle=null;
    this.studentClassStore?.close(); this.studentClassStore = null;
    this.studentResponseStore?.close(); this.studentResponseStore = null;
    this.lastStudentProjection = null;
    this.lastStudentSyncAt = 0;
    this.teacherClassStore?.close(); this.teacherClassStore = null;
    this.lastTeacherProjection = null;
    this.lastTeacherSyncAt = 0;
    this.pendingOperationalState = null;
    this.unmountSync?.(); this.removePendingWarning?.();
    this.mediaSession = null;
    this.thumbnailManager.reset();
    this.dispose();
    // A pending download must never be reused under a different account.
    this.mediaDownloads.clear();
    this.user = user;
    this.localVideoRetentionDays = readLocalVideoRetention(user?.id);
    this.noAutoVideoDownload = readNoAutoDownload(user?.id);
    this.lastLocalCleanupAt = 0;
    this.revokedMedia.clear();
    this.mediaCacheName = `still-cloud-media-v1-${user?.id || 'signed-out'}`;
    this.legacyCacheCleanup = this.removeLegacyEvaluatedCaches();
    if (user?.id) {
      this.mediaSession = createMediaSession({userId:user.id, storage:this,
        enableOptionalModules:true, protocolVersion:2});
      this.lifecycle=createLifecycleClient(this);
      this.studentClassStore = createStudentStudioStore({accountId:user.id});
      this.studentClassStore.subscribe(detail=>{
        this.lastStudentSyncAt=Math.max(this.lastStudentSyncAt,Number(detail.syncedAt||0));
        if(detail.changed){
          this.lastStudentProjection=null;
          this.onStudentClassUpdated?.(detail);
        }
      });
      this.studentResponseStore = createStudentResponseStore({accountId:user.id});
      this.teacherClassStore = createTeacherStudioStore({
        accountId:user.id,
        onChange:detail=>{
          if (Number(detail?.syncedAt || 0) > this.lastTeacherSyncAt) {
            this.lastTeacherSyncAt = Number(detail.syncedAt);
          }
          this.lastTeacherSnapshot = null;
          this.lastTeacherProjection = null;
          this.onTeacherClassUpdated?.(detail);
        }
      });
      this.attachmentUploads.start(this.mediaSession,user.id);
      // Queued uploads are recovered in the background; they do not interrupt
      // student or teacher workflows with global status banners or unload prompts.
      this.removePendingWarning = () => {};
    }
  }
  async request(path, options = {}) {
    if(/\/api\/assignments\/[^/]+\/evaluation-attempts$/.test(path) && options.method==='POST') {
      const assignmentId=path.split('/')[3], body=JSON.parse(options.body);
      const attempt=await this.lifecycle.json(`/api/student/assignments/${assignmentId}/attempts`,
        {protocol_version:2,client_request_id:body.request_id});
      return {attempt};
    }
    if (path === '/api/student/submit' && options.body instanceof Blob) {
      await this.waitForMediaQueue();
      const headers = new Headers(options.headers);
      return this.lifecycle.stageStudent(options.body,{
        assignment_id:headers.get('X-Assignment-Id'),filename:decodeURIComponent(headers.get('X-Filename')||'recording.webm'),
        recording_source:headers.get('X-Recording-Source')||'uploaded',
        evaluation_attempt_id:headers.get('X-Evaluation-Attempt-Id')||undefined,
        timed_take_id:options.body.timedTakeId||undefined,
        evaluation_manifest:headers.get('X-Evaluation-Manifest')?JSON.parse(decodeURIComponent(headers.get('X-Evaluation-Manifest'))):undefined});

    }
    if (studioConnectivity.isOffline()) {
      const error = new Error('Offline: cloud operation deferred until connectivity returns.');
      error.code = 'OFFLINE';
      throw error;
    }
    let response;
    try {
      response = await fetch(path, {credentials: 'same-origin', ...options});
      studioConnectivity.reportSuccess();
    } catch (error) {
      studioConnectivity.reportFailure(error);
      throw error;
    }
    let result;
    try {result = await response.json();} catch {throw new Error(`The Cloudflare request failed (${response.status}).`);}
    if (!response.ok) {
      const error = new Error(result.error?.message || result.error || `The Cloudflare request failed (${response.status}).`);
      error.code=result.error?.code || result.code;
      error.conflicting_ids=result.error?.conflicting_ids || result.conflicting_ids || [];
      error.status = response.status; throw error;
    }
    return result;
  }
  async pendingSubmission(assignmentId) {
    const cache = await caches.open(`still-cloud-pending-v1-${this.user.id}`);
    const response = await cache.match(new Request(new URL('/pending-submissions/' + encodeURIComponent(assignmentId), location.origin)));
    if (!response) return null;
    const file = new File([await response.blob()], decodeURIComponent(response.headers.get('X-Filename') || 'submission.mp4'),
      {type: response.headers.get('Content-Type') || 'video/mp4'});
    file.evaluationAttemptId = response.headers.get('X-Evaluation-Attempt-Id') || null;
    file.timedTakeId = response.headers.get('X-Timed-Take-Id') || null;
    file.recordingSource = response.headers.get('X-Recording-Source') || 'uploaded';
    try {file.evaluationManifest = JSON.parse(decodeURIComponent(response.headers.get('X-Evaluation-Manifest') || ''));} catch {}
    return file;
  }
  async savePendingEvaluation(assignmentId, file) {
    const cache = await caches.open(`still-cloud-pending-v1-${this.user.id}`);
    const request = new Request(new URL('/pending-submissions/' + encodeURIComponent(assignmentId), location.origin));
    await cache.put(request, new Response(file, {headers:{'Content-Type':file.type || 'video/webm',
      'X-Filename':encodeURIComponent(file.name || 'timed-evaluation.webm'),
      'X-Evaluation-Attempt-Id':file.evaluationAttemptId || '',
      'X-Timed-Take-Id':file.timedTakeId || '',
      'X-Evaluation-Manifest':encodeURIComponent(JSON.stringify(file.evaluationManifest || {})),
      'X-Recording-Source':file.recordingSource || 'recorded'}}));
  }
  async clearPendingEvaluation(assignmentId) {
    const cache = await caches.open(`still-cloud-pending-v1-${this.user.id}`);
    return cache.delete(new Request(new URL('/pending-submissions/' + encodeURIComponent(assignmentId), location.origin)));
  }
  inspectUploadMetadata(blob) {return probeVideo(blob);}
  async waitForMediaQueue() {
    const session = this.mediaSession;
    await session?.ready;
    if (session !== this.mediaSession) throw new Error('Your account changed. Select the video again.');
    if (!session?.queueAvailable)
      throw new Error(session?.snapshot().error || 'Local video storage could not start. Reload and try again.');
  }
  async uploadVideo(blob, details, {signal, onProgress = () => {}} = {}) {
    await this.waitForMediaQueue();
    // Consumers that require an asset (publication, quiz authoring, unit posts)
    // wait on their durable queue receipt before committing metadata.
    if (this.mediaSession?.queueAvailable) {
      const receipt = await this.mediaSession.enqueue(blob, details);
      const raw = receipt.pending ? await this.mediaSession.awaitSynced(receipt.job_id) : receipt;
      const result = raw?.receipt && !raw.asset_id && !raw.asset ? raw.receipt : raw;
      // PR1 workflow commits can return an asset_id without an embedded asset.
      // Keep the facade's historical result shape for existing application code.
      const assetId = result?.asset_id || result?.assetId || result?.asset?.id;
      let asset = result?.asset;
      if (!asset && assetId) {
        const measured = await probeVideo(blob);
        asset = {id:assetId, filename:details.filename || blob.name || 'video.mp4',
          mime:blob.type || 'video/mp4', kind:details.kind, size:blob.size,
          ...measured};
      }
      if (asset?.id) {
        this.records.set(asset.id, asset);
        // The committed asset alias points to the original IndexedDB Blob.
        // Do not write the same upload into CacheStorage under a second key.
        this.queueThumbnailsForAsset(asset.id, blob);
      }
      return {...result, ...(asset ? {asset} : {})};
    }
    throw new Error('Local video storage is unavailable.');
  }
  async saveVideo(blob, details = {}) {
    await this.waitForMediaQueue();
    if (!this.mediaSession?.queueAvailable) throw new Error('Local video storage is unavailable.');
    const receipt = await this.mediaSession.enqueue(blob, details);
    const localId = 'local:' + receipt.job.mediaId;
    this.queueThumbnailsForJob(receipt.job_id, blob);
    this.records.set(localId, {id:localId,job_id:receipt.job_id,kind:details.kind,
      filename:details.filename || blob.name || 'Video',mime:blob.type,size:blob.size});
    void this.mediaSession.awaitSynced(receipt.job_id).then(async result => {
      const assetId=result?.asset_id || result?.asset?.id;
      if (!assetId) return;
      const record=this.records.get(localId);
      if(record) this.records.set(assetId,{...record,...result.asset,id:assetId});
      window.dispatchEvent(new CustomEvent('still-video-saved', {detail:{localId,assetId,jobId:receipt.job_id,details}}));
    }).catch(() => {});
    return {id:localId,job_id:receipt.job_id,local:true};
  }
  async loadStudentClassBlobs({sync = true, maxAgeMs = 0} = {}) {
    if (!this.studentClassStore) throw new Error('Sign in is required.');
    let snapshot;
    if (sync && !studioConnectivity.isOffline()) {
      try {
        snapshot = await this.studentClassStore.sync({maxAgeMs});
        studioConnectivity.reportSuccess();
        void this.studentResponseStore?.sync().catch(error => console.warn('Student response sync deferred:', error.message));
      } catch (error) {
        if (error?.status && error.status < 500) throw error;
        studioConnectivity.reportFailure(error);
        snapshot = await this.studentClassStore.hydrate();
      }
    } else {
      snapshot = await this.studentClassStore.hydrate();
    }
    this.lastStudentSyncAt=Math.max(this.lastStudentSyncAt,Number(snapshot.lastSyncedAt||0));
    const projected = projectStudentStudioData(snapshot.courses, snapshot.assets);
    this.lastStudentProjection = projected;
    return projected;
  }
  async loadTeacherClassBlobs({sync = true, activeOnly = false} = {}) {
    if (!this.teacherClassStore) throw new Error('Sign in is required.');
    let snapshot;
    if (sync && !studioConnectivity.isOffline()) {
      try {
        snapshot = await this.teacherClassStore.sync({activeOnly});
        studioConnectivity.reportSuccess();
      } catch (error) {
        if (error?.status && error.status < 500) throw error;
        studioConnectivity.reportFailure(error);
        snapshot = await this.teacherClassStore.hydrate();
      }
    } else {
      snapshot = await this.teacherClassStore.hydrate();
    }
    if (Number(snapshot?.lastSyncedAt || 0) > this.lastTeacherSyncAt) {
      this.lastTeacherSyncAt = Number(snapshot.lastSyncedAt);
    }
    this.lastTeacherSnapshot = snapshot;
    const projected = projectTeacherStudioData(snapshot.courses, snapshot.assets, Date.now(), {
      memberCounts: snapshot.memberCounts,
      activityByClass: snapshot.activityByClass
    });
    this.lastTeacherProjection = projected;
    return projected;
  }
  async findTeacherDraftTarget(target = {}) {
    if (!this.teacherClassStore) return null;
    const snapshot = this.lastTeacherSnapshot || await this.teacherClassStore.hydrate();
    return findTeacherStudioDraftTarget(snapshot.courses, snapshot.assets, target, Date.now(), {
      memberCounts: snapshot.memberCounts,
      activityByClass: snapshot.activityByClass
    });
  }
  async readTeacherWorkspaceMetadata(){
    const store=this.teacherClassStore;
    const cached=await store?.readOperationalMetadata?.().catch(()=>null);
    const known=Number.isSafeInteger(cached?.revision)&&cached?.state?cached.revision:null;
    const path='/api/teacher/workspace-metadata?include_assets=0'+(known===null?'':'&known_revision='+known);
    try{
      const result=await this.request(path);
      if(result?.unchanged===true){
        if(known===null||result.revision!==known)throw Error('Invalid workspace revision acknowledgement');
        return cached;
      }
      if(!Number.isSafeInteger(result?.revision)||!result?.state)throw Error('Invalid workspace metadata');
      await store?.cacheOperationalMetadata?.(result).catch(()=>{});
      return result;
    }catch(error){
      if(error?.status&&error.status<500)throw error;
      return cached??null;
    }
  }
  prefetchTeacherWorkspaceMetadata() {
    if (this.view !== 'teaching' || studioConnectivity.isOffline()) return null;
    if (this.pendingOperationalState?.view === 'teaching') return this.pendingOperationalState.promise;
    const promise = this.readTeacherWorkspaceMetadata().catch(error => {
      if (error?.status && error.status < 500) throw error;
      return null;
    });
    // Prevent unhandled rejection if caller skips consuming the prefetched promise.
    void promise.catch(() => {});
    this.pendingOperationalState = {view: 'teaching', promise};
    return promise;
  }
  async loadWorkspace({skipOperational = false} = {}) {
    void this.legacyCacheCleanup?.catch(() => {});
    let data;
    if (this.view === 'participating') {
      const projected = this.lastStudentProjection || await this.loadStudentClassBlobs({sync: !studioConnectivity.isOffline()});
      this.lastStudentProjection = null;
      const mergedAssets = new Map();
      for (const asset of projected.assets || []) if (asset?.id) mergedAssets.set(asset.id, asset);
      data = {
        revision: 0,
        unit_lessons: projected.unit_lessons,
        unit_videos: projected.unit_lessons,
        pending_media: [],
        state: {
          assignments: projected.assignments,
          submissions: [],
          library: [],
          session: {
            scale: 1,
            countdown: 3,
            gamepad: {},
            shortcuts: {},
            assignment_id: projected.assignments[0]?.id || null,
            submission_id: null,
            feedback_id: null,
            source_folder: ''
          }
        },
        assets: [...mergedAssets.values()],
        capabilities: {
          cloudflare: true, r2: true, cleanup: false, delete_library: false,
          open_folder: false, ffmpeg: false, ffprobe: false
        },
        r2_hierarchy: true,
        source_folder: '',
        output_folder: 'Chrome local storage',
        categories: ['General feedback', 'Handshape', 'Orientation', 'Location', 'Movement', 'Facial marker', 'Grammar', 'Use of space', 'Sentence meaning', 'Fluency'],
        purposes: ['Correction', 'Practice suggestion', 'Question', 'Strength'],
        not_submitted: []
      };
    } else {
      const projected = this.lastTeacherProjection || await this.loadTeacherClassBlobs({sync: !studioConnectivity.isOffline()});
      this.lastTeacherProjection = null;
      let operational = null;
      if (!skipOperational && !studioConnectivity.isOffline()) {
        try {
          if (this.pendingOperationalState?.view === 'teaching') {
            const pending = this.pendingOperationalState.promise;
            this.pendingOperationalState = null;
            operational = await pending;
          } else {
            operational = await this.readTeacherWorkspaceMetadata();
          }
        } catch (error) {
          if (error?.status && error.status < 500) throw error;
        }
      } else if(!skipOperational){
        operational=await this.teacherClassStore?.readOperationalMetadata?.().catch(()=>null);
      }
      const mergedAssets = new Map();
      for (const asset of operational?.assets || []) if (asset?.id) mergedAssets.set(asset.id, asset);
      for (const asset of projected.assets || []) if (asset?.id) mergedAssets.set(asset.id, asset);
      const savedSession = operational?.state?.session || {};
      const validAssignmentId = projected.assignments.some(a => a.id === savedSession.assignment_id)
        ? savedSession.assignment_id : (projected.assignments[0]?.id || null);
      data = {
        revision: operational?.revision || 0,
        unit_lessons: projected.unit_lessons,
        unit_videos: projected.unit_lessons,
        pending_media: [],
        state: {
          assignments: projected.assignments,
          submissions: [],
          library: operational?.state?.library || [],
          session: {
            scale: 1,
            countdown: 3,
            gamepad: {},
            shortcuts: {},
            ...savedSession,
            assignment_id: validAssignmentId,
            submission_id: null,
            feedback_id: null,
            source_folder: ''
          }
        },
        assets: [...mergedAssets.values()],
        capabilities: {
          cloudflare: true, r2: true, cleanup: false, delete_library: true,
          open_folder: false, ffmpeg: false, ffprobe: false
        },
        r2_hierarchy: true,
        source_folder: '',
        output_folder: 'Chrome local storage',
        categories: ['General feedback', 'Handshape', 'Orientation', 'Location', 'Movement', 'Facial marker', 'Grammar', 'Use of space', 'Sentence meaning', 'Fluency'],
        purposes: ['Correction', 'Practice suggestion', 'Question', 'Strength'],
        not_submitted: []
      };
    }
    this.records = new Map(data.assets.map(asset => [asset.id, asset]));
    if(this.lifecycle) await this.lifecycle.hydrate(data);
    this.records = new Map(data.assets.map(asset => [asset.id, asset]));
    const cache = await this.mediaCache();
    for (const request of await cache.keys()) {
      const id = decodeURIComponent(new URL(request.url).pathname.slice('/media/'.length));
      // An absent D1 asset is not proof that the device copy is disposable.
      // R2 retention may have expired, leaving this as the sole copy.
      if (!this.records.has(id)) continue;
    }
    if (this.localVideoRetentionDays != null &&
        Date.now() - this.lastLocalCleanupAt > 6 * 60 * 60 * 1000) {
      this.lastLocalCleanupAt = Date.now();
      void this.cleanupOldLocalVideos().catch(error => console.warn('Local video cleanup deferred:',error.message));
    }
    return data;
  }
  async removeLegacyEvaluatedCaches() {
    if (!('caches' in globalThis)) return;
    for (const name of await caches.keys()) if (name.startsWith('still-cloud-exports-')) await caches.delete(name);
  }
  saveWorkspace(state, revision) {
    return this.lifecycle.saveWorkspace(state,revision);
  }
  async deleteLibraryClip(id, revision) {
    await this.request(`/api/library/${encodeURIComponent(id)}`, {
      method: 'DELETE', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({revision})
    });
    // Rehydrate with the authoritative D1 revision and Library state.
    // Keep attached review media cached: they may still be needed for playback.
    return this.loadWorkspace();
  }
  async evictMedia(id, broadcast = false) {
    this.revokedMedia.add(id);
    this.mediaLeases.get(id)?.release?.();
    this.mediaLeases.delete(id);
    this.mediaSession?.invalidateAsset(id, {reason:'revoked'});
    const url = this.mediaUrls.get(id);
    if (url) URL.revokeObjectURL(url);
    this.mediaUrls.delete(id);
    await (await this.mediaCache()).delete(new Request(new URL(`/media/${id}`, location.origin)));
    await forgetLocalThumbnail(id);
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('still-media-cache-changed'));
    if (broadcast) this.channel?.postMessage({userId: this.user?.id, assetId: id});
  }
  async authorizeMedia(id, {version = null} = {}) {
    // The authorization decision is D1-backed. R2 may have expired while
    // the user's previously downloaded bytes are still available locally.
    const query = version ? '?version=' + encodeURIComponent(version) : '';
    const path=isAttachmentId(id)?'/api/attachments/permission/'+encodeURIComponent(id):'/api/media/cached/'+encodeURIComponent(id)+'/permission';
    const response = await fetch(path+query, {
      method: 'GET', credentials: 'same-origin', cache: 'no-store'});
    if (!response.ok) {
      // An older backend could still use 410 for R2 retention. It must not
      // evict or deny already-cached bytes; fresh downloads remain blocked.
      if (response.status === 410) return {allowed:true,download_available:false};
      // The media permission route explicitly returns 403 for unavailable or
      // unauthorized assets. A 404 can instead mean a missing API route;
      // fail closed without permanently revoking access or evicting the cache.
      const denied = [401, 403].includes(response.status);
      if (denied) await this.evictMedia(id);
      const label=isAttachmentId(id)?'attachment':'video';
      const error = new Error(denied
        ? 'This '+label+' is no longer available to this account. Refresh the assignment.'
        : 'Could not verify access to this '+label+'. Retry when connected.');
      error.status = response.status;
      throw error;
    }
    return response.json();
  }
  async cacheUploadedMedia(id, blob) {
    if (this.revokedMedia.has(id)) throw new Error('This video is no longer available to this account.');
    // Do not retain an older manager lease when replacing a legacy local URL.
    if (this.mediaLeases.has(id)) {
      this.mediaLeases.get(id)?.release?.();
      this.mediaLeases.delete(id);
      this.mediaUrls.delete(id);
    }
    const url = await super.cacheUploadedMedia(id, blob);
    this.queueThumbnailsForAsset(id, blob);
    return url;
  }
  thumbnailRemoteUrl(id, size = 'small') {return this.thumbnailManager.url(id, size);}
  queueThumbnailsForAsset(id, blob) {
    if (typeof document === 'undefined' || !blob?.size || String(id).startsWith('local:')) return;
    void this.thumbnailManager.uploadFromBlob(id, blob).catch(error =>
      console.warn('R2 thumbnail upload will retry on Preview:', error.message));
  }
  queueThumbnailsForJob(jobId, blob) {
    if (typeof document === 'undefined' || !jobId || !blob?.size) return;
    const accountId = this.user?.id, session = this.mediaSession;
    void (async () => {
      const receipt = await session.awaitSynced(jobId);
      if (this.user?.id !== accountId || this.mediaSession !== session) return;
      const assetId = receipt?.asset_id || receipt?.asset?.id ||
        receipt?.receipt?.asset_id || receipt?.receipt?.asset?.id;
      if (assetId) await this.thumbnailManager.uploadFromBlob(assetId, blob);
    })().catch(error => console.warn('Queued video thumbnail will backfill on Preview:', error.message));
  }
  async backfillLibraryThumbnails(id) {
    if (String(id).startsWith('local:')) return;
    return this.thumbnailManager.backfillAfterPreview(id, () => this.videoBlob(id));
  }
  registerAttachment(node){
    if(!validAttachmentNode(node))return false;
    this.records.set(node.id,{id:node.id,filename:node.name,size:node.size,kind:'attachment',created_at:node.created_at,sourceKey:node.id});
    return true;
  }
  saveAttachment(file){return this.attachmentUploads.save(file);}
  async attachmentBlob(node){
    if(!this.registerAttachment(node))throw new Error('Invalid attachment.');
    const session=this.mediaSession,owner=this.user?.id;
    await session?.ready;
    if(!owner||session!==this.mediaSession||!session?.store)throw new Error('Sign in to download this file.');
    const local=await session.store.getMedia(node.id,owner);
    if(session!==this.mediaSession||owner!==this.user?.id)throw new Error('Account changed.');
    // Unsynchronized files are only readable by the account that staged them.
    if(local?.kind==='attachment-upload') {
      const blob=await session.store.readBlob(node.id,owner);
      if(session!==this.mediaSession||owner!==this.user?.id)throw new Error('Account changed.');
      if(blob)return blob;
    }
    if(!session.playbackManager)throw new Error('The file cache could not start. Reload and try again.');
    return session.playbackManager.resolveBlob(session.describeAsset(node.id));
  }
  async videoBlob(id) {
    if(this.lifecycle && String(id).startsWith('local:')) return this.lifecycle.localBlob(id);
    await this.legacyCacheCleanup;
    const session = this.mediaSession;
    await session?.ready;
    if (session === this.mediaSession && session?.playbackManager?.resolveBlob) {
      // Export, feedback handoff and Preview must read the same versioned
      // IndexedDB file, not start a separate CacheStorage download.
      return session.playbackManager.resolveBlob(session.describeAsset(id));
    }
    await this.authorizeMedia(id);
    // Full local files take precedence, without bypassing account authorization.
    const stored = await this.mediaSession?.store?.readBlob?.(id, this.user?.id);
    if (stored) return stored;
    const cache = await this.mediaCache(), request = new Request(new URL(`/media/${id}`, location.origin));
    let response = await cache.match(request);
    if (!response) {
      response = await fetch(request, {credentials: 'same-origin'});
      if (!response.ok) throw new Error('The video could not be downloaded.');
      await cache.put(request, response.clone());
    }
    return response.blob();
  }
  getLocalVideoRetention() { return readLocalVideoRetention(this.user?.id); }
  getNoAutoDownload() { return readNoAutoDownload(this.user?.id); }
  setNoAutoDownload(value) {
    this.noAutoVideoDownload = saveNoAutoDownload(this.user?.id, value);
    return this.noAutoVideoDownload;
  }
  setLocalVideoRetention(value) {
    this.localVideoRetentionDays = saveLocalVideoRetention(this.user?.id, value);
    this.lastLocalCleanupAt = 0;
    return this.localVideoRetentionDays;
  }
  isAutomaticMediaAllowed(id) {
    return !this.getNoAutoDownload() &&
      eligibleForAutomaticDownload(this.records.get(id),this.getLocalVideoRetention());
  }
  async hasCachedMedia(id) {
    const session=this.mediaSession;
    await session?.ready;
    const store=session?.store, owner=this.user?.id;
    if (!store || !owner) return false;
    const alias=await store.getAssetAlias?.(id,owner);
    if (alias?.mediaId && await store.readBlob(alias.mediaId,owner)) return true;
    const version=session.describeAsset(id).version;
    if (await store.readBlob('playback:'+id+':'+version,owner) || await store.readBlob(id,owner)) return true;
    // Preexisting caches may have been stored under an older source key.
    // Only an immutable matching asset ID is eligible for reuse.
    const entries=await store.listMedia(owner);
    const match=entries.find(item => item.kind==='download' && item.size &&
      (item.metadata?.assetId===id || item.id.startsWith('playback:'+id+':')));
    return !!(match && await store.readBlob(match.id,owner));
  }
  // Read-only readiness check: no network access and no media downloads.
  // This must match the playback manager's account/version/grant requirements.
  async offlineMediaReadiness(id) {
    const session=this.mediaSession, owner=String(this.user?.id || '');
    if (!owner || !session || this.revokedMedia.has(id)) return null;
    await session.ready;
    if (session !== this.mediaSession || String(this.user?.id || '') !== owner) return null;
    const version=session.describeAsset(id).version;
    const info={accountId:owner,assetId:String(id),version};
    const grant=await this.offlineMediaGrants.loadGrant(info);
    const issued=Number(grant?.issuedAt), expires=Number(grant?.expiresAt), now=Date.now();
    const expiresAt=Math.min(expires,issued+86400000);
    if (!grant || grant.accountId!==owner || grant.assetId!==String(id) ||
        grant.version!==version || !Number.isFinite(issued) || !Number.isFinite(expires) ||
        issued>now || expires<=issued || expiresAt<=now) return null;
    if (!await this.hasCachedMedia(id) ||
        !await this.offlineMediaGrants.verifyOfflineGrant(grant,{assetId:String(id),version}))
      return null;
    if (session !== this.mediaSession || String(this.user?.id || '') !== owner ||
        this.revokedMedia.has(id) || expiresAt<=Date.now()) return null;
    return {expiresAt};
  }
  async shouldAutoLoad(id) {
    return this.isAutomaticMediaAllowed(id) || await this.hasCachedMedia(id);
  }
  async localMediaUsage() {
    const session=this.mediaSession;
    await session?.ready;
    const media=await session?.store?.listMedia?.(this.user?.id) || [];
    const unique=new Map(media.map(item=>[JSON.stringify(item.blobKey),item.size||0]));
    return {count:media.length,bytes:[...unique.values()].reduce((sum,size)=>sum+size,0),
      pending:media.filter(item=>!['synced','downloaded'].includes(item.status)).length};
  }
  async cleanupOldLocalVideos({allAges = false} = {}) {
    const session=this.mediaSession, owner=this.user?.id, days=this.getLocalVideoRetention();
    await session?.ready;
    if (!owner || (!allAges && days == null) || !session?.store)
      return {deletedBytes:0,eligible:0};
    const store=session.store;
    const [media, aliases]=await Promise.all([
      store.listMedia(owner),store.listAssetAliases?.(owner) || []
    ]);
    const aliasByMedia=new Map(aliases.map(alias=>[alias.mediaId,alias.assetId]));
    const knownIds=new Set([...this.records.keys(),...this.mediaUrls.keys(),...this.mediaLeases.keys()]);
    const now=Date.now(), allowed=[];
    for (const item of media) {
      const assetId=item.metadata?.assetId || aliasByMedia.get(item.id) ||
        (knownIds.has(item.id) ? item.id :
          [...knownIds].find(id=>item.id?.startsWith('playback:'+id+':')));
      const asset=assetId ? this.records.get(assetId) : null;
      // A completed upload or download can be deleted even if R2 expired
      // or this asset no longer appears in the D1 workspace listing.
      if (!eligibleForLocalCleanup(item,asset,days,now,{allAges})) continue;
      const players=typeof document==='undefined' ? [] : [...document.querySelectorAll('video')];
      const url=assetId ? this.mediaUrls.get(assetId) : null;
      const attached=assetId ? players.filter(player=>player.dataset.mediaAssetId===assetId ||
        (url && (player.currentSrc===url || player.src===url))) : [];
      // Do not interrupt playback; this is a temporary scheduling delay,
      // not permanent protection of a completed file.
      if (attached.some(player=>!player.paused)) continue;
      if (allAges) {
        for(const player of attached) {
          clearMediaPlayer(player);
          player.removeAttribute('src');
          player.load();
        }
        if (assetId) {
          const lease=this.mediaLeases.get(assetId);
          lease?.release?.();
          this.mediaLeases.delete(assetId);
          if (url && !lease) URL.revokeObjectURL(url);
          this.mediaUrls.delete(assetId);
        }
      } else if (attached.length || (assetId &&
        (this.mediaLeases.has(assetId) || this.mediaUrls.has(assetId)))) continue;
      allowed.push(item.id);
    }
    // The write transaction rechecks the job journal: a newly queued or
    // failed upload is never deleted, even if another tab starts it now.
    const deletedBytes=allowed.length && this.user?.id===owner && this.getLocalVideoRetention()===days
      ? await store.evictDisposableMedia({owner,ids:allowed,olderThan:0,allowCompleted:true}) : 0;
    let legacyDeleted=0;
    // Historic versions may also hold downloaded bytes in CacheStorage.
    // That cache contains playback copies only; unfinished uploads live in
    // a distinct journal/cache namespace and must never be touched here.
    if (allAges && this.user?.id===owner && 'caches' in globalThis) {
      const cache=await caches.open(this.mediaCacheName);
      for (const request of await cache.keys()) {
        const path=new URL(request.url).pathname;
        if (!path.startsWith('/media/')) continue;
        const assetId=decodeURIComponent(path.slice('/media/'.length));
        const players=typeof document==='undefined' ? [] : [...document.querySelectorAll('video')];
        const url=this.mediaUrls.get(assetId);
        const attached=players.filter(player=>player.dataset.mediaAssetId===assetId ||
          (url && (player.currentSrc===url || player.src===url)));
        if (attached.some(player=>!player.paused)) continue;
        for(const player of attached) {
          clearMediaPlayer(player);
          player.removeAttribute('src');
          player.load();
        }
        this.mediaLeases.get(assetId)?.release?.();
        this.mediaLeases.delete(assetId);
        if (url) URL.revokeObjectURL(url);
        this.mediaUrls.delete(assetId);
        if (await cache.delete(request)) legacyDeleted++;
      }
    }
    return {deletedBytes,legacyDeleted,eligible:allowed.length};
  }
  async bindPlayer(element, assetId, options = {}) {
    const deferred = !String(assetId).startsWith('local:') && !options.userInitiated &&
      !(await this.shouldAutoLoad(assetId));
    if (deferred) options.onDeferred?.(assetId);
    if(this.lifecycle && String(assetId).startsWith('local:'))
      return bindMediaPlayer(element,assetId,{fallback:id=>this.lifecycle.localUrl(id),...options});
    return bindMediaPlayer(element, assetId, {session:this.mediaSession,
      fallback:id => this.cachedPlaybackUrl(id), deferDownload:deferred, ...options});
  }
  async cachedPlaybackUrl(id, {automatic = false} = {}) {
    if(this.lifecycle && String(id).startsWith('local:')) return this.lifecycle.localUrl(id);
    if (automatic && !await this.shouldAutoLoad(id)) return null;
    if (this.mediaUrls.has(id)) {
      await this.authorizeMedia(id);
      return this.mediaUrls.get(id);
    }
    if (!this.mediaDownloads.has(id)) {
      const pending = (async () => {
        const ownerId = this.user?.id;
        const session = this.mediaSession;
        await session?.ready;
        if (session === this.mediaSession && session?.playbackManager) {
          // The handoff, correction and overlay players now share exactly
          // the same download/cache and URL leases as the Preview popup.
          const lease = await session.acquireUrl(id);
          if (session !== this.mediaSession || ownerId !== this.user?.id || this.revokedMedia.has(id)) {
            lease.release?.();
            throw new Error('This video is no longer available to this account.');
          }
          this.mediaLeases.set(id, lease);
          this.mediaUrls.set(id, lease.url);
          return lease.url;
        }
        // Older browser configurations still share their existing cache.
        const blob = await this.videoBlob(id);
        if (ownerId !== this.user?.id || session !== this.mediaSession) throw new Error('The active account changed during download.');
        return this.cacheUploadedMedia(id, blob);
      })();
      this.mediaDownloads.set(id, pending);
      void pending.finally(() => {
        if (this.mediaDownloads.get(id) === pending) this.mediaDownloads.delete(id);
      }).catch(() => {});
    }
    return this.mediaDownloads.get(id);
  }
  async cacheMediaOnDemand(id, {automatic = false, signal} = {}) {
    if (automatic && !this.isAutomaticMediaAllowed(id)) return false;
    // Pending feedback and Library entries both point at the same IndexedDB
    // media ID. Use its local URL; never ask the remote playback manager to
    // authorize/download a local: identifier or enqueue a second upload.
    if (String(id).startsWith('local:')) {
      if (!this.lifecycle) throw new Error('Local video storage is unavailable.');
      await this.lifecycle.localUrl(id);
      return;
    }
    // An Attach click is another explicit cache trigger, just like Preview.
    // Existing local blob URLs may already come from prior previews/uploads;
    // do not force an additional download just to populate another cache.
    if (this.mediaUrls.has(id)) {
      // Even already-open URLs need a signed permission grant for offline use.
      const session = this.mediaSession;
      await session?.ready;
      if (session === this.mediaSession && session?.playbackManager) {
        const lease = await session.acquireUrl(id);
        lease.release?.();
      } else await this.authorizeMedia(id);
      return;
    }
    const session = this.mediaSession;
    await session?.ready;
    if (automatic && !this.isAutomaticMediaAllowed(id)) return false;
    if (session === this.mediaSession && session?.playbackManager) {
      const lease = await session.acquireUrl(id, {signal});
      lease.release?.();
      return true;
    }
    await this.cachedPlaybackUrl(id, {automatic});
    return true;
  }
  dispose() {
    this.attachmentUploads.stop();
    for (const lease of this.mediaLeases.values()) lease.release?.();
    this.mediaLeases.clear();
    super.dispose();
  }
  async cacheTeacherMedia(ids, onCached = () => {}, {automatic = true} = {}) {
    const pending = [...new Set(ids.filter(Boolean))];
    let cursor = 0;
    const worker = async () => {
      while (cursor < pending.length) {
        const id = pending[cursor++];
        try {
          if (automatic && !await this.shouldAutoLoad(id)) continue;
          onCached(id, await this.cachedPlaybackUrl(id,{automatic}));
        } catch (error) {console.warn(error.message);}
      }
    };
    await Promise.all([worker(), worker()]);
  }
  async ensureThumbnail(id) {
    // Keep already-cached tile thumbnails visible without authorization requests
    // while the authenticated Studio page is offline.
    if (studioConnectivity.isOffline()) return this.records?.has(id) ? this.thumbnailUrl(id) : '';
    if (!String(id).startsWith('local:')) await this.authorizeMedia(id);
    return super.ensureThumbnail(id);
  }
  async saveAsset(file, kind) {
    if(this.lifecycle && kind!=='reference') return this.lifecycle.stageFeedback(file);
    const result = await this.uploadVideo(file, {kind: kind === 'reference' ? 'reference' : 'correction',
      filename: file.name || `recording.${file.type.includes('mp4') ? 'mp4' : 'webm'}`});
    return result.asset;
  }
  async trimAsset(id, start, end) {
    const original = this.records.get(id);
    if (!original || end > original.duration + .1) throw new Error('Invalid trim range.');
    const trimmed = await trimVideo(await this.videoBlob(id), start, end);
    return (await this.uploadVideo(trimmed, {kind: original.kind === 'reference' ? 'reference' : 'correction',
      filename: (original.filename || 'recording').replace(/\.[^.]+$/, '') + '-trimmed.mp4'})).asset;
  }
  async fingerprint(submission, library) {return reviewFingerprint(submission, this.records, library);}
  async publishReview(submission) {
    return this.lifecycle.publish(submission);
  }
  async resolveExportMedia(ids) {
    const result = new Map();
    for (const id of ids) result.set(id, {file: await this.videoBlob(id)});
    return result;
  }
}
