import {validAttachmentNode,isAttachmentId} from './rich-text-attachment.js';
import {createAttachmentUploadAdapter} from './attachment-upload-adapter.js';
import {trimVideo} from './video-trimmer.js';
import {CloudCacheStorage} from './cloud-cache-storage.js';
import {reviewFingerprint} from './review-version.js';
import {forgetLocalThumbnail} from './local-thumbnails.js';
import {inspectVideoBlob} from './media-inspection.js';
import {createLifecycleClient} from './lifecycle-client.js?v=20261122-local-library';
import {createMediaSession, bindMediaPlayer, clearMediaPlayer} from './media-session.js';
import {createRecovery} from './studio-startup.js';
import {studioConnectivity,workspaceFetch} from './studio-connectivity.js';
import {createOfflineMediaGrantStore} from './offline-media-grants.js';
import {localThumbnailUrl} from './local-thumbnails.js';
import {eligibleForAutomaticDownload, eligibleForLocalCleanup, readLocalVideoRetention, saveLocalVideoRetention, readNoAutoDownload, saveNoAutoDownload} from './local-video-retention.js';
import {createCommentController} from './classes-data/comment-controller.js';
import {createTeacherFeedbackStore} from './teacher-feedback-controller.js';
import {createStudentStudioStore} from './classes-data/student-studio-store.js';
import {createStudentResponseStore} from './classes-data/student-response-store.js';
import {createTeacherStudioStore} from './classes-data/teacher-studio-store.js';
import {projectStudentStudioData,projectTeacherStudioData,findTeacherStudioDraftTarget} from './classes-data/student-studio-projection.js';
import {isAuthoringLocked} from './studio-authoring-lock.js';
import {MEDIA_SYNC_EVENTS, isLocalMediaId, toLocalMediaRef, readLocalMediaBlob, dispatchMediaSyncEvent} from './local-media.js';
import {readParticipation} from './classes-data/preview-transport.js';

export async function probeVideo(blob) {
  // MediaRecorder WebM files can report Infinity in an HTMLVideoElement.
  // Read the container timestamps with the same library used by the renderer.
  return inspectVideoBlob(blob, async ({input, track}) => {
    if (!track) throw new Error('Choose a file containing a video track.');
    return {duration: await input.computeDuration(), width: await track.getDisplayWidth(), height: await track.getDisplayHeight()};
  });
}

function workspaceDefaults(){
  return {
    r2_hierarchy: true,
    source_folder: '',
    output_folder: 'Chrome local storage',
    categories: ['General feedback', 'Handshape', 'Orientation', 'Location', 'Movement', 'Facial marker', 'Grammar', 'Use of space', 'Sentence meaning', 'Fluency'],
    purposes: ['Correction', 'Practice suggestion', 'Question', 'Strength'],
    not_submitted: []
  };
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
    this.teacherFeedbackStore = null;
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
    const requester=typeof request==='function'
      ? request
      : (path,options={})=>this.request(path,{cache:'no-store',...options,headers:{'Content-Type':'application/json',...(options.headers||{})}});
    if(!this.commentControllers.has(role)){
      const controller=createCommentController({
        accountId:this.user.id,
        isTeacher:role,
        request:requester,
        mediaStorage:this,
        mediaSession:this.mediaSession,
        online:()=>!studioConnectivity.isOffline()
      });
      this.commentControllers.set(role,controller);

    }
    return this.commentControllers.get(role);
  }
  getTeacherFeedbackStore(request){
    if(!this.user?.id)throw Error('Sign in to access teacher feedback.');
    const requester=typeof request==='function'
      ? request
      : (path,options={})=>this.request(path,{cache:'no-store',...options,headers:{'Content-Type':'application/json',...(options.headers||{})}});
    if(!this.teacherFeedbackStore){
      const store=createTeacherFeedbackStore({
        accountId:this.user.id,
        request:requester,
        mediaStorage:this,
        mediaSession:this.mediaSession,
        online:()=>!studioConnectivity.isOffline()
      });
      this.teacherFeedbackStore=store;

    }
    return this.teacherFeedbackStore;
  }
  resetUserSession() {
    this.stopRecovery?.();
    this.stopRecovery=null;
    for(const controller of this.commentControllers.values())controller.close();
    this.commentControllers.clear();
    this.teacherFeedbackStore?.close(); this.teacherFeedbackStore = null;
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
    this.dispose();
    // A pending download must never be reused under a different account.
    this.mediaDownloads.clear();
    this.records.clear();
    this.revokedMedia.clear();
  }
  initStudioStores(user) {
    this.lifecycle=createLifecycleClient(this);
    this.studentClassStore = createStudentStudioStore({
      accountId:user.id,
      onRemovedAssets: async ids => {
        for (const id of ids)if(user===this.user)await this.evictMedia(id);
      }
    });
    this.studentClassStore.subscribe(detail=>{
      if(user!==this.user)return;
      this.lastStudentSyncAt=Math.max(this.lastStudentSyncAt,Number(detail.syncedAt||0));
      if(detail.changed){
        this.lastStudentProjection=null;
        /** @type {any} */ (this).onStudentClassUpdated?.(detail);
      }
    });
    this.studentResponseStore = createStudentResponseStore({
      accountId:user.id,
      mediaStorage:this,
      mediaSession:this.mediaSession,
      online:()=>!studioConnectivity.isOffline()
    });
    this.teacherClassStore = createTeacherStudioStore({
      accountId:user.id,
      onChange:detail=>{
        if(user!==this.user)return;
        if (Number(detail?.syncedAt || 0) > this.lastTeacherSyncAt) {
          this.lastTeacherSyncAt = Number(detail.syncedAt);
        }
        this.lastTeacherSnapshot = null;
        this.lastTeacherProjection = null;
        /** @type {any} */ (this).onTeacherClassUpdated?.(detail);
      }
    });
    this.attachmentUploads.start(this.mediaSession,user.id);
    // Queued uploads are recovered in the background; they do not interrupt
    // student or teacher workflows with global status banners or unload prompts.
    this.removePendingWarning = () => {};
  }
  setUser(user,{playbackOnly=false}={}) {
    if (this.user?.id === user?.id) return;
    this.resetUserSession();
    this.user = user;
    this.localVideoRetentionDays = readLocalVideoRetention(user?.id);
    this.noAutoVideoDownload = readNoAutoDownload(user?.id);
    this.lastLocalCleanupAt = 0;
    if (user?.id) {
      this.mediaSession = createMediaSession({userId:user.id, storage:this,
        enableOptionalModules:true, protocolVersion:2, playbackOnly});
      if(playbackOnly)return;
      this.initStudioStores(user);
    }
  }
  // Only the Studio lock holder starts response and discussion recovery.
  startStudioRecovery(connectivity=studioConnectivity){
    if(this.stopRecovery||!this.user?.id)return;
    const owner=this.user;
    const stores=[this.studentResponseStore,this.getCommentController(false),
      this.getCommentController(true),this.getTeacherFeedbackStore()];
    const runs=stores.map(store=>createRecovery(async()=>{
      if(owner===this.user)await store.recover();
    }));
    let initial=true;
    this.stopRecovery=connectivity.subscribe(offline=>{
      if(!initial&&offline)return;
      initial=false;
      for(const run of runs)void run().catch(error=>console.warn('Recovery deferred:',error.message));
    });
  }
  async handleSpecialRequest(path, options) {
    if(/\/api\/assignments\/[^/]+\/evaluation-attempts$/.test(path) && options.method==='POST') {
      const assignmentId=path.split('/')[3], body=JSON.parse(options.body);
      const attempt=await this.lifecycle.json(`/api/student/assignments/${assignmentId}/attempts`,
        {protocol_version:2,client_request_id:body.request_id});
      return {handled:true, result:{attempt}};
    }
    if (path === '/api/student/submit' && options.body instanceof Blob) {
      await this.waitForMediaQueue();
      const headers = new Headers(options.headers);
      const manifestHeader = headers.get('X-Evaluation-Manifest');
      const result = await this.lifecycle.stageStudent(options.body,{
        assignment_id:headers.get('X-Assignment-Id'),filename:decodeURIComponent(headers.get('X-Filename')||'recording.webm'),
        recording_source:headers.get('X-Recording-Source')||'uploaded',
        evaluation_attempt_id:headers.get('X-Evaluation-Attempt-Id')||undefined,
        timed_take_id:options.body.timedTakeId||undefined,
        evaluation_manifest:manifestHeader?JSON.parse(decodeURIComponent(manifestHeader)):undefined});
      return {handled:true, result};
    }
    return {handled:false};
  }
  async parseCloudflareJsonResponse(response, owner) {
    if(this.user!==owner)throw new DOMException('Account changed','AbortError');
    let result;
    try {result = await response.json();} catch {throw new Error(`The Cloudflare request failed (${response.status}).`);}
    if(this.user!==owner)throw new DOMException('Account changed','AbortError');
    if (!response.ok) {
      const errObj = typeof result.error === 'object' && result.error ? result.error : null;
      /** @type {any} */
      const error = new Error(errObj?.message || result.error || `The Cloudflare request failed (${response.status}).`);
      error.code = errObj?.code || result.code;
      error.conflicting_ids = errObj?.conflicting_ids || result.conflicting_ids || [];
      error.status = response.status; throw error;
    }
    return result;
  }
  async request(path, options = {}) {
    if(studioConnectivity.isOffline()&&!(path==='/api/student/submit'&&options.body instanceof Blob)){
      throw Object.assign(new Error('Offline: cloud operation deferred until connectivity returns.'),{code:'OFFLINE'});
    }
    const special = await this.handleSpecialRequest(path, options);
    if (special.handled) return special.result;
    const owner=this.user;
    const response=await workspaceFetch(path,{credentials:'same-origin',...options});
    return this.parseCloudflareJsonResponse(response, owner);
  }
  async recoveryStore(){
    const session=this.mediaSession,owner=this.user?.id;
    await session?.ready;
    if(!owner||session!==this.mediaSession||!session?.store)throw new Error('Local recording storage is unavailable.');
    return {store:session.store,owner,session};
  }
  async pendingSubmission(assignmentId){
    const {store,owner,session}=await this.recoveryStore();
    const saved=await store.readRecoveryRecording(assignmentId,owner);
    if(owner!==this.user?.id||session!==this.mediaSession)throw new Error('Account changed.');
    if(!saved)return null;
    const {blob,metadata}=saved;
    const file=new File([blob],metadata.filename||'submission.mp4',{type:blob.type});
    file.evaluationAttemptId=metadata.evaluationAttemptId||null;
    file.timedTakeId=metadata.timedTakeId||null;
    file.recordingSource=metadata.recordingSource||'uploaded';
    file.evaluationManifest=metadata.evaluationManifest||{};
    return file;
  }
  async savePendingEvaluation(assignmentId,file){
    const {store,owner}=await this.recoveryStore();
    const row=await store.replaceRecoveryRecording(assignmentId,file,{
      filename:file.name,evaluationAttemptId:file.evaluationAttemptId,timedTakeId:file.timedTakeId,
      evaluationManifest:file.evaluationManifest,recordingSource:file.recordingSource||'recorded'
    },owner);
    // Recording is already durable; fingerprint consolidation is recoverable.
    await store.fingerprintMedia(row.id,owner).catch(error=>console.warn('Recovery recording fingerprint deferred:',error.message));
  }
  async clearPendingEvaluation(assignmentId){
    const {store,owner}=await this.recoveryStore();
    return store.clearRecoveryRecording(assignmentId,owner);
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
    const localId = toLocalMediaRef(receipt.job.mediaId);
    const ownerId = this.user?.id ?? null;
    this.queueThumbnailsForJob(receipt.job_id, blob);
    this.records.set(localId, {id:localId,job_id:receipt.job_id,kind:details.kind,
      filename:details.filename || blob.name || 'Video',mime:blob.type,size:blob.size});
    void this.mediaSession.awaitSynced(receipt.job_id).then(async result => {
      const assetId=result?.asset_id || result?.asset?.id;
      if (!assetId) return;
      const record=this.records.get(localId);
      if(record) this.records.set(assetId,{...record,...result.asset,id:assetId});
      dispatchMediaSyncEvent(MEDIA_SYNC_EVENTS.VIDEO_SAVED, {accountId:ownerId,localId,assetId,jobId:receipt.job_id,details});
    }).catch(() => {});
    return {id:localId,job_id:receipt.job_id,local:true};
  }
  async loadStudentClassBlobs({sync = true, maxAgeMs = 0, syncResponses = true} = {}) {
    const store=this.studentClassStore;
    if (!store) throw new Error('Sign in is required.');
    let snapshot;
    if (sync && !studioConnectivity.isOffline()) {
      try {
        snapshot = await store.sync({maxAgeMs});
        if(store!==this.studentClassStore)throw new DOMException('Account changed','AbortError');
        if (syncResponses) {
          void this.studentResponseStore?.sync().catch(error => console.warn('Student response sync deferred:', error.message));
        }
      } catch (error) {
        if (error?.name==='AbortError'||(error?.status && error.status < 500)) throw error;
        studioConnectivity.reportFailure(error);
        snapshot = await store.hydrate();
      }
    } else {
      snapshot = await store.hydrate();
    }
    if(store!==this.studentClassStore)throw new DOMException('Account changed','AbortError');
    this.lastStudentSyncAt=Math.max(this.lastStudentSyncAt,Number(snapshot.lastSyncedAt||0));
    const projected = projectStudentStudioData(snapshot.courses, snapshot.assets);
    this.lastStudentProjection = projected;
    return projected;
  }
  async loadTeacherClassBlobs({sync = true, activeOnly = false} = {}) {
    const store=this.teacherClassStore;
    if (!store) throw new Error('Sign in is required.');
    let snapshot;
    if (sync && !studioConnectivity.isOffline()) {
      try {
        snapshot = await store.sync({activeOnly, acceptedOnly: true});
      } catch (error) {
        if (error?.name==='AbortError'||(error?.status && error.status < 500)) throw error;
        studioConnectivity.reportFailure(error);
        snapshot = await store.hydrate({acceptedOnly: true});
      }
    } else {
      snapshot = await store.hydrate({acceptedOnly: true});
    }
    if(store!==this.teacherClassStore)throw new DOMException('Account changed','AbortError');
    if (Number(snapshot?.lastSyncedAt || 0) > this.lastTeacherSyncAt) {
      this.lastTeacherSyncAt = Number(snapshot.lastSyncedAt);
    }
    const projected = projectTeacherStudioData(snapshot.courses, snapshot.assets, Date.now(), {
      memberCounts: snapshot.memberCounts,
      activityByClass: snapshot.activityByClass
    });
    this.lastTeacherProjection = projected;
    return projected;
  }
  async findTeacherDraftTarget(target = {}, locks = globalThis.navigator?.locks) {
    if (!this.teacherClassStore) return null;
    const snapshot = await this.teacherClassStore.hydrate();
    const found = findTeacherStudioDraftTarget(snapshot.courses, snapshot.assets, target, Date.now(), {
      memberCounts: snapshot.memberCounts,
      activityByClass: snapshot.activityByClass
    });
    if (!found?.isDraft) return found;
    if (this.user?.id && found.course?.id && found.item?.id && await isAuthoringLocked({
      accountId: String(this.user.id),
      workspace: 'classes',
      documentId: String(found.course.id),
      nodeId: String(found.item.id)
    }, locks)) {
      return null;
    }
    return found;
  }
  async readTeacherEditContext(classId, itemId) {
    if (!this.teacherClassStore || !classId || !itemId) return null;
    const snapshot = await this.teacherClassStore.hydrate({acceptedOnly: true});
    const course = (snapshot.courses || []).find(c => c?.id === classId) || null;
    if (!course) return null;
    for (const unit of course.units || []) {
      const item = (unit.items || []).find(i => i?.id === itemId) || null;
      if (item) return {course, unit, item};
    }
    return null;
  }
  async readAssignmentParticipation(classId, assignmentId) {
    if (globalThis.navigator?.onLine === false) {
      throw new Error('Go online to verify student participation.');
    }
    if (!classId || !assignmentId) {
      throw new Error('Assignment context is unavailable.');
    }
    const states = await readParticipation(classId, [assignmentId]);
    const match = Array.isArray(states) ? states.find(s => s?.id === assignmentId) : null;
    if (!match) {
      throw new Error('Could not verify student participation for this assignment.');
    }
    return match;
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
  buildParticipatingWorkspaceData(projected) {
    const mergedAssets = new Map();
    for (const asset of projected.assets || []) if (asset?.id) mergedAssets.set(asset.id, asset);
    return {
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
      ...workspaceDefaults()
    };
  }
  async loadTeachingOperationalMetadata({skipOperational, localOnly}) {
    if (skipOperational) return null;
    if (localOnly || studioConnectivity.isOffline()) {
      return this.teacherClassStore?.readOperationalMetadata?.().catch(() => null);
    }
    try {
      if (this.pendingOperationalState?.view === 'teaching') {
        const pending = this.pendingOperationalState.promise;
        this.pendingOperationalState = null;
        return await pending;
      }
      return await this.readTeacherWorkspaceMetadata();
    } catch (error) {
      if (error?.status && error.status < 500) throw error;
      return null;
    }
  }
  mergeWorkspaceAssets(...assetLists) {
    const mergedAssets = new Map();
    for (const list of assetLists) {
      for (const asset of list || []) if (asset?.id) mergedAssets.set(asset.id, asset);
    }
    return [...mergedAssets.values()];
  }
  buildTeachingWorkspaceData(projected, operational) {
    const savedSession = operational?.state?.session || {};
    const validAssignmentId = projected.assignments.some(a => a.id === savedSession.assignment_id)
      ? savedSession.assignment_id : (projected.assignments[0]?.id || null);
    return {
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
      assets: this.mergeWorkspaceAssets(operational?.assets, projected.assets),
      capabilities: {
        cloudflare: true, r2: true, cleanup: false, delete_library: true,
        open_folder: false, ffmpeg: false, ffprobe: false
      },
      ...workspaceDefaults()
    };
  }
  async loadWorkspace({skipOperational = false,localOnly=false} = {}) {
    const owner=this.user;
    let data;
    if (this.view === 'participating') {
      const projected = this.lastStudentProjection || await this.loadStudentClassBlobs({sync: !localOnly&&!studioConnectivity.isOffline()});
      this.lastStudentProjection = null;
      data = this.buildParticipatingWorkspaceData(projected);
    } else {
      const projected = this.lastTeacherProjection || await this.loadTeacherClassBlobs({sync: !localOnly&&!studioConnectivity.isOffline()});
      this.lastTeacherProjection = null;
      const operational = await this.loadTeachingOperationalMetadata({skipOperational, localOnly});
      data = this.buildTeachingWorkspaceData(projected, operational);
    }
    if(owner!==this.user)throw new DOMException('Account changed','AbortError');
    this.records = new Map(data.assets.map(asset => [asset.id, asset]));
    if(this.lifecycle) await this.lifecycle.hydrate(data);
    if(owner!==this.user)throw new DOMException('Account changed','AbortError');
    this.records = new Map(data.assets.map(asset => [asset.id, asset]));
    if (this.localVideoRetentionDays != null &&
        Date.now() - this.lastLocalCleanupAt > 6 * 60 * 60 * 1000) {
      this.lastLocalCleanupAt = Date.now();
      void this.cleanupOldLocalVideos().catch(error => console.warn('Local video cleanup deferred:',error.message));
    }
    return data;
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
    const thumbnailKey=this.thumbnailKey(id);
    this.revokedMedia.add(id);
    this.mediaLeases.get(id)?.release?.();
    this.mediaLeases.delete(id);
    this.mediaSession?.invalidateAsset(id, {reason:'revoked'});
    const url = this.mediaUrls.get(id);
    if (url) URL.revokeObjectURL(url);
    this.mediaUrls.delete(id);
    const session=this.mediaSession,owner=this.user?.id;
    await session?.ready;
    if(owner && session===this.mediaSession && session?.store){
      const rows=await session.store.listMedia(owner);
      const ids=rows.filter(row=>row.kind==='download' &&
        (row.id===id||row.metadata?.assetId===id||row.id.startsWith('playback:'+id+':'))).map(row=>row.id);
      if(owner===this.user?.id&&session===this.mediaSession&&ids.length)
        await session.store.evictDisposableMedia({owner,ids,allowCompleted:true});
    }
    await forgetLocalThumbnail(thumbnailKey);
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('still-media-cache-changed'));
    if (broadcast && owner===this.user?.id) this.channel?.postMessage({userId: owner, assetId: id});
  }
  async authorizeMedia(id, {version = null} = {}) {
    // The authorization decision is D1-backed. R2 may have expired while
    // the user's previously downloaded bytes are still available locally.
    const query = version ? '?version=' + encodeURIComponent(version) : '';
    const path=isAttachmentId(id)?'/api/attachments/permission/'+encodeURIComponent(id):'/api/media/cached/'+encodeURIComponent(id)+'/permission';
    const owner=this.user;
    const response = await workspaceFetch(path+query, {
      method: 'GET', credentials: 'same-origin', cache: 'no-store'});
    if(owner!==this.user)throw new DOMException('Account changed','AbortError');
    if (!response.ok) {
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
    const account=this.user?.id,session=this.mediaSession;
    if (this.revokedMedia.has(id)) throw new Error('This video is no longer available to this account.');
    // Do not retain an older manager lease when replacing a legacy local URL.
    if (this.mediaLeases.has(id)) {
      this.mediaLeases.get(id)?.release?.();
      this.mediaLeases.delete(id);
      this.mediaUrls.delete(id);
    }
    const url = await super.cacheUploadedMedia(id, blob);
    if(account!==this.user?.id || session!==this.mediaSession)throw new Error('Account changed.');
    this.queueThumbnailsForAsset(id, blob);
    return url;
  }
  queueThumbnailsForAsset(id, blob) {
    if (typeof document === 'undefined' || !this.user?.id || !blob?.size) return;
    const account = this.user.id;
    void localThumbnailUrl(this.thumbnailKey(id), blob).then(() => {
      if (this.user?.id === account && typeof window !== 'undefined')
        window.dispatchEvent(new CustomEvent('still-library-thumbnail-ready', {detail:{assetId:id}}));
    }).catch(error => console.warn('Local thumbnail unavailable:', error.message));
  }
  queueThumbnailsForJob(jobId, blob) {
    if (!jobId || !blob?.size) return;
    const account = this.user?.id, session = this.mediaSession;
    void (async () => {
      const receipt = await session.awaitSynced(jobId);
      if (this.user?.id !== account || this.mediaSession !== session) return;
      const id = receipt?.asset_id || receipt?.asset?.id || receipt?.receipt?.asset_id || receipt?.receipt?.asset?.id;
      if (id) this.queueThumbnailsForAsset(id, blob);
    })().catch(error => console.warn('Local thumbnail unavailable:', error.message));
  }
  registerAttachment(node){
    if(!validAttachmentNode(node))return false;
    this.records.set(node.id,{id:node.id,filename:node.name,size:node.size,kind:'attachment',created_at:node.created_at,sourceKey:node.id});
    return true;
  }
  saveAttachment(file,options){return this.attachmentUploads.save(file,options);}
  async attachmentBlob(node){
    if(!this.registerAttachment(node))throw new Error('Invalid attachment.');
    const session=this.mediaSession,owner=this.user?.id;
    await session?.ready;
    if(!owner||!session||session!==this.mediaSession)throw new Error('Sign in to download this file.');
    // Playback-only viewers have no upload store. Resolve saved files through authorized playback.
    const local=await session.store?.getMedia(node.id,owner);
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
    if (isLocalMediaId(String(id))) {
      if (this.lifecycle) return this.lifecycle.localBlob(id);
      return readLocalMediaBlob(String(id), {
        session: this.mediaSession,
        owner: this.user?.id,
        expectedOwner: () => this.user?.id
      });
    }
    const session = this.mediaSession;
    await session?.ready;
    if (session === this.mediaSession && session?.playbackManager?.resolveBlob) {
      // Export, feedback handoff and Preview must read the same versioned
      // IndexedDB file, not start a separate CacheStorage download.
      return session.playbackManager.resolveBlob(session.describeAsset(id));
    }
    throw new Error('The local playback cache is unavailable. Reload and try again.');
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
    return {deletedBytes,eligible:allowed.length};
  }
  async bindPlayer(element, assetId, options = {}) {
    const localRef = isLocalMediaId(String(assetId));
    const deferred = !localRef && !options.userInitiated &&
      !(await this.shouldAutoLoad(assetId));
    if (deferred) options.onDeferred?.(assetId);
    if (this.lifecycle && localRef) {
      return bindMediaPlayer(element, assetId, {fallback: id => this.lifecycle.localUrl(id), ...options});
    }
    return bindMediaPlayer(element, assetId, {session:this.mediaSession,
      fallback:id => this.cachedPlaybackUrl(id), deferDownload:deferred, ...options});
  }
  async cachedPlaybackUrl(id, {automatic = false} = {}) {
    if (isLocalMediaId(String(id))) {
      if (this.lifecycle) return this.lifecycle.localUrl(id);
      if (this.mediaUrls.has(id)) return this.mediaUrls.get(id);
      const ownerId = this.user?.id;
      const session = this.mediaSession;
      if (!session?.acquireUrl) throw new Error('Local video storage is unavailable.');
      const lease = await session.acquireUrl(String(id));
      if (session !== this.mediaSession || ownerId !== this.user?.id) {
        lease.release?.();
        throw new Error('This video is no longer available to this account.');
      }
      this.mediaLeases.set(id, lease);
      this.mediaUrls.set(id, lease.url);
      return lease.url;
    }
    if (automatic && !await this.shouldAutoLoad(id)) return null;
    if (this.mediaUrls.has(id)) {
      if(this.mediaSession?.playbackManager){
        const lease=await this.mediaSession.acquireUrl(id);
        lease.release?.();
      }else await this.authorizeMedia(id);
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
        throw new Error('The local playback cache is unavailable. Reload and try again.');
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
    if (isLocalMediaId(String(id))) {
      await this.cachedPlaybackUrl(id);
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
