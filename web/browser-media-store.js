// Durable, account-scoped browser media and upload journal. No network or UI dependencies.
// PR4 owns wiring this module into the current page/storage facades.
const DATABASE_VERSION = 1;
const DB_NAME = 'clipresponse-media-content-addressed';
import {DIGEST_ALG, CHUNK_BYTES, hashChunk, computeContentFingerprint} from '../shared/media-fingerprint.js';
const sameKey = (a,b) => Array.isArray(a) && Array.isArray(b) && a.length===b.length && a.every((v,i)=>v===b[i]);
const pendingJob = job => !['synced','discarded'].includes(job.status) ||
  (job.status!=='discarded' && job.commentPublication && job.commentPublication.state!=='synced');
const asPromise = request => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error || new Error('IndexedDB request failed'));
});
export const DOMAIN_MEDIA_PIN_PREFIX = 'domain-pending:';
export const isProtectedDomainPin = pin =>
  typeof pin === 'string' &&
  (pin.startsWith(DOMAIN_MEDIA_PIN_PREFIX) || pin.startsWith('student-submission:'));

const makeKey = (owner, id) => String(owner) + ':' + String(id);
const uuid = () => globalThis.crypto?.randomUUID?.() || Math.random().toString(36).slice(2) + Date.now().toString(36);

export function createBrowserMediaStore({ indexedDB = globalThis.indexedDB, dbName = DB_NAME, accountId = 'local', now = Date.now } = {}) {
  if (!indexedDB) throw new Error('Persistent browser storage (IndexedDB) is not available.');
  let dbPromise;
  const open = () => dbPromise ||= new Promise((resolve, reject) => {
    const request = indexedDB.open(dbName, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('media')) {
        const media = db.createObjectStore('media', { keyPath: 'key' });
        media.createIndex('blobKey', 'blobKey');
      }
      if (!db.objectStoreNames.contains('local_blobs')) db.createObjectStore('local_blobs', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('jobs')) db.createObjectStore('jobs', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('leases')) db.createObjectStore('leases', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('drafts')) db.createObjectStore('drafts', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('assetAliases')) db.createObjectStore('assetAliases', { keyPath: 'key' });
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => reject(request.error || new Error('Could not open persistent media store'));
    request.onblocked = () => reject(new Error('Close other tabs using the old media database, then retry.'));
  });

  async function transact(stores, mode, schedule) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(stores, mode);
      let value;
      let failed = false, failure = null;
      const set = result => { value = result; };
      const fail = error => { failure = error; transaction.abort(); };
      transaction.oncomplete = () => resolve(value);
      transaction.onabort = () => { failed = true; reject(failure || transaction.error || new Error('Media transaction aborted')); };
      transaction.onerror = () => { /* onabort rejects the entire transaction */ };
      try { schedule(transaction, set, fail); }
      catch (error) {
        if (!failed) { try { transaction.abort(); } catch {} reject(error); }
      }
    });
  }

  const ownerOf = owner => String(owner ?? accountId);
  const get = async (store, key) => {
    const db = await open();
    return asPromise(db.transaction(store, 'readonly').objectStore(store).get(key));
  };
  const all = async store => {
    const db = await open();
    return asPromise(db.transaction(store, 'readonly').objectStore(store).getAll());
  };

  async function saveLocal({ id = uuid(), blob, owner, kind = 'upload', pins = [], job = null, disposable = false, metadata = {},
    attemptMetadata = null, recordingSource = null, submitIntent = null } = {}) {
    if (!(blob instanceof Blob) || !blob.size) throw new TypeError('A nonempty Blob is required for a durable media save.');
    const account = ownerOf(owner);
    const key = makeKey(account, id);
    const jobKey = job ? makeKey(account, job.id) : null;
    return transact(['media', 'jobs', 'local_blobs'], 'readwrite', (tx, set, fail) => {
      const media = tx.objectStore('media');
      const lookup = media.get(key);
      lookup.onsuccess = () => {
        const previous = lookup.result;
        // An ID identifies immutable bytes. A retry must use getMedia()/acceptMedia(),
        // never overwrite (or quietly reuse) an existing Blob under the same ID.
        if (previous) { fail(new Error('MEDIA_ID_REUSED: choose a new immutable media ID')); return; }
        const record = { key, id, owner: account, createdAt: now() };
        const blobKey = [account, 'pending', String(id)];
        tx.objectStore('local_blobs').add({key:blobKey,owner:account,size:blob.size,blob,createdAt:now()});
        Object.assign(record, { blobKey, size: blob.size, mime:blob.type, kind, metadata, updatedAt: now(),
          status: previous?.status || (kind === 'download' ? 'downloaded' : 'local'),
          disposable: previous?.disposable || disposable });
        record.pins = [...new Set([...(previous?.pins || []), ...pins,
          ...(jobKey ? ['upload:' + jobKey] : []),
          ...(submitIntent ? ['final-submission:' + jobKey] : [])])];
        media.put(record);
        if (job) {
          const entry = { ...job, key: jobKey, id: job.id, owner: account, mediaId: id,
            createdAt: job.createdAt || now(), updatedAt: now(),
            attemptMetadata: attemptMetadata ?? job.attemptMetadata ?? null,
            recordingSource: recordingSource ?? job.recordingSource ?? job.destination?.recording_source ?? null,
            submitIntent: submitIntent ?? job.submitIntent ?? null,
            stage: job.stage || 'local_persisted', manifest: job.manifest || null,
            acknowledgedParts: job.acknowledgedParts || [] };
          // add() deliberately rejects duplicate job IDs and rolls back the blob write.
          tx.objectStore('jobs').add(entry);
          set({ media: record, job: entry });
        } else set({ media: record });
      };
    });
  }

  // Locked-response recovery is not an upload job. Keep exactly the current
  // recovery take per assignment in the same durable physical media store.
  // Save/delete and draft pointer replacement are one transaction.
  function replaceRecoveryRecording(assignmentId,blob,metadata={},owner){
    if(!assignmentId || !(blob instanceof Blob) || !blob.size)
      throw new TypeError('A recovery recording and assignment are required.');
    const account=ownerOf(owner),id=uuid(),key=makeKey(account,id),blobKey=[account,'pending',id];
    const pointer=draftKey({kind:'recovery-recording',id:assignmentId},account);
    return transact(['media','jobs','local_blobs','drafts'],'readwrite',(tx,set,fail)=>{
      const media=tx.objectStore('media'),drafts=tx.objectStore('drafts');
      const read=drafts.get(pointer);
      read.onsuccess=()=>{
        const prior=read.result;
        const record={key,id,owner:account,blobKey,size:blob.size,mime:blob.type,kind:'recovery-recording',
          metadata,createdAt:now(),updatedAt:now(),status:'local',disposable:false,pins:[]};
        tx.objectStore('local_blobs').add({key:blobKey,owner:account,size:blob.size,blob,createdAt:now()});
        media.add(record);
        drafts.put({key:pointer,owner:account,target:'recovery-recording:'+assignmentId,recoveryMediaId:id,updatedAt:now()});
        if(!prior?.recoveryMediaId){set(record);return;}
        removeRecoveryPointer(tx,account,prior.recoveryMediaId,()=>set(record),fail);
      };
    });
  }
  function removeRecoveryPointer(tx,account,id,set,fail){
    const media=tx.objectStore('media'),jobs=tx.objectStore('jobs'),key=makeKey(account,id);
    const read=media.get(key);
    read.onsuccess=()=>{
      const row=read.result;
      if(!row){set(false);return;}
      if(row.owner!==account || row.kind!=='recovery-recording' || row.pins?.length)
        return fail(new Error('Recovery recording is protected.'));
      const lookup=jobs.getAll();
      lookup.onsuccess=()=>{
        if(lookup.result.some(job=>job.owner===account&&job.mediaId===id&&pendingJob(job)))
          return fail(new Error('Recovery recording is in use.'));
        media.delete(key);releasePhysical(tx,row.blobKey,()=>set(true));
      };
    };
  }
  async function readRecoveryRecording(assignmentId,owner){
    const account=ownerOf(owner),pointer=await getDraft({kind:'recovery-recording',id:assignmentId},account);
    if(!pointer?.recoveryMediaId)return null;
    const media=await getMedia(pointer.recoveryMediaId,account);
    if(!media || media.kind!=='recovery-recording')return null;
    const blob=await readBlob(media.id,account);
    return blob?{blob,metadata:media.metadata}:null;
  }
  function clearRecoveryRecording(assignmentId,owner){
    const account=ownerOf(owner),pointer=draftKey({kind:'recovery-recording',id:assignmentId},account);
    return transact(['media','jobs','local_blobs','drafts'],'readwrite',(tx,set,fail)=>{
      const drafts=tx.objectStore('drafts'),read=drafts.get(pointer);
      read.onsuccess=()=>{
        if(!read.result?.recoveryMediaId){set(false);return;}
        drafts.delete(pointer);
        removeRecoveryPointer(tx,account,read.result.recoveryMediaId,set,fail);
      };
    });
  }

  // Complete an immutable generic-file upload without duplicating its bytes.
  function markAttachmentSynced(id,owner){
    return transact(['media'],'readwrite',(tx,set,fail)=>{
      const store=tx.objectStore('media'),request=store.get(makeKey(ownerOf(owner),id));
      request.onsuccess=()=>{
        const record=request.result;
        if(!record||!record.metadata?.attachment){fail(new Error('Attachment cache record missing.'));return;}
        delete record.metadata.attachmentFailure;
        record.status='synced';record.kind='download';record.disposable=true;record.updatedAt=now();
        store.put(record);set(record);
      };
    });
  }
  function markAttachmentFailed(id,owner,failure){
    return transact(['media'],'readwrite',(tx,set,fail)=>{
      const store=tx.objectStore('media'),request=store.get(makeKey(ownerOf(owner),id));
      request.onsuccess=()=>{
        const record=request.result;
        if(!record){fail(new Error('Attachment cache record missing.'));return;}
        if(record.kind==='attachment-upload'&&record.status!=='synced'){
          record.metadata={...record.metadata,attachmentFailure:failure};
          record.updatedAt=now();store.put(record);
        }
        set(record);
      };
    });
  }
  // Remove an attachment staged by a save that was cancelled after the write
  // committed, so no document can reference it. Synced or other records are
  // kept; bytes are released only when no other logical record points at them.
  function discardUnclaimedAttachment(id,owner){
    return transact(['media','local_blobs'],'readwrite',(tx,set)=>{
      const media=tx.objectStore('media'),key=makeKey(ownerOf(owner),id),request=media.get(key);
      request.onsuccess=()=>{
        const record=request.result;
        if(record?.kind!=='attachment-upload'||record.status==='synced'){set(false);return;}
        media.delete(key);
        releasePhysical(tx,record.blobKey,()=>set(true));
      };
    });
  }
  function readBlob(id, owner) {
    const account=ownerOf(owner);
    return transact(['media','local_blobs'],'readonly',(tx,set)=>{
      const read=tx.objectStore('media').get(makeKey(account,id));
      read.onsuccess=()=>{
        const media=read.result;
        if(!media || media.owner!==account || media.blobKey?.[0]!==account){set(null);return;}
        const bytes=tx.objectStore('local_blobs').get(media.blobKey);
        bytes.onsuccess=()=>{
          const physical=bytes.result;
          if(!physical || physical.owner!==account || physical.size!==media.size){set(null);return;}
          // Byte identity is independent of the logical MIME type.
          set(physical.blob.type===media.mime ? physical.blob : physical.blob.slice(0,physical.size,media.mime||''));
        };
      };
    });
  }

  // All active jobs retain their logical record. A physical object may be removed
  // only after the last logical pointer is removed in this same transaction.
  function releasePhysical(tx,key,set){
    const media=tx.objectStore('media'), blobs=tx.objectStore('local_blobs');
    const count=media.index('blobKey').count(key);
    count.onsuccess=()=>{
      if(count.result){set(0);return;}
      const read=blobs.get(key);
      read.onsuccess=()=>{
        const bytes=read.result;
        if(!bytes){set(0);return;}
        blobs.delete(key);set(bytes.size);
      };
    };
  }

  // Called only with a fingerprint computed from this immutable local file.
  // Do not run crypto or network work inside this transaction.
  function promoteFingerprint(id,{digestAlg,digest,size},owner,lease){
    if(digestAlg!==DIGEST_ALG || typeof digest!=='string' || !/^[0-9a-f]{64}$/.test(digest) ||
      !Number.isSafeInteger(size) || size<=0)throw new TypeError('Invalid local media fingerprint.');
    const account=ownerOf(owner),key=[account,digestAlg,digest];
    const stores=['media','jobs','local_blobs',...(lease?['leases']:[])];
    return transact(stores,'readwrite',(tx,set,fail)=>withLease(tx,account,lease,()=>{
      const media=tx.objectStore('media'),blobs=tx.objectStore('local_blobs');
      const read=media.get(makeKey(account,id));
      read.onsuccess=()=>{
        const record=read.result;
        if(!record || record.owner!==account || record.size!==size || record.blobKey?.[0]!==account)
          return fail(new Error('Local media fingerprint does not match a durable record.'));
        if(record.digest && !sameKey(record.blobKey,key))
          return fail(new Error('An immutable media fingerprint cannot change.'));
        const source=blobs.get(record.blobKey);
        source.onsuccess=()=>{
          if(!source.result || source.result.size!==size || source.result.owner!==account)
            return fail(new Error('Physical media is missing or inconsistent.'));
          const existing=blobs.get(key);
          existing.onsuccess=()=>{
            if(existing.result && (existing.result.size!==size || existing.result.owner!==account))
              return fail(new Error('Physical media fingerprint collision.'));
            if(!existing.result)blobs.add({...source.result,key,digestAlg,digest});
            const old=record.blobKey;
            Object.assign(record,{blobKey:key,digestAlg,digest,updatedAt:now()});
            media.put(record);
            if(sameKey(old,key))set(record);
            else releasePhysical(tx,old,()=>set(record));
          };
        };
      };
    }));
  }
  // Only call after the logical asset has been independently authorized and
  // its exact fingerprint was obtained from trusted server metadata.
  // Recheck the physical record and attach the new logical pointer atomically.
  function attachCachedFingerprint({id,owner,digestAlg,digest,size,mime='',metadata={}}){
    if(!id || digestAlg!==DIGEST_ALG || typeof digest!=='string' || !/^[0-9a-f]{64}$/.test(digest) ||
      !Number.isSafeInteger(size) || size<=0)throw new TypeError('Invalid cached media fingerprint.');
    const account=ownerOf(owner),blobKey=[account,digestAlg,digest];
    return transact(['media','jobs','local_blobs'],'readwrite',(tx,set,fail)=>{
      const media=tx.objectStore('media'),blobs=tx.objectStore('local_blobs');
      const bytes=blobs.get(blobKey);
      bytes.onsuccess=()=>{
        const physical=bytes.result;
        if(!physical || physical.owner!==account || physical.size!==size){set(null);return;}
        const key=makeKey(account,id),read=media.get(key);
        read.onsuccess=()=>{
          const prior=read.result;
          if(prior){
            if(!sameKey(prior.blobKey,blobKey)||prior.size!==size)
              return fail(new Error('MEDIA_ID_REUSED: existing media has a different fingerprint.'));
            set(prior);return;
          }
          const record={key,id,owner:account,blobKey,digestAlg,digest,size,mime,
            kind:'download',status:'downloaded',disposable:true,pins:[],metadata,createdAt:now(),updatedAt:now()};
          media.add(record);set(record);
        };
      };
    });
  }

  // Standalone files (attachments and downloads) have no upload manifest.
  // Hash only after the durable save; a retry can resume from the immutable
  // record. Video uploads pass their already computed chunk hashes instead.
  async function fingerprintMedia(id,owner,{partHashes,lease}={}){
    const account=ownerOf(owner),record=await getMedia(id,account);
    if(!record)throw new Error('Local media is missing.');
    if(record.digest && !partHashes)return record;
    let hashes=partHashes;
    if(!hashes){
      const blob=await readBlob(id,account);
      if(!blob)throw new Error('Local media bytes are missing.');
      hashes=[];
      for(let offset=0;offset<blob.size;offset+=CHUNK_BYTES)
        hashes.push(await hashChunk(await blob.slice(offset,offset+CHUNK_BYTES).arrayBuffer()));
    }
    const digest=await computeContentFingerprint({totalBytes:record.size,partHashes:hashes});
    return promoteFingerprint(id,{digestAlg:DIGEST_ALG,digest,size:record.size},account,lease);
  }
  const getMedia = (id, owner) => get('media', makeKey(ownerOf(owner), id));
  const getJob = (id, owner) => get('jobs', makeKey(ownerOf(owner), id));
  const listJobs = async owner => (await all('jobs')).filter(job => job.owner === ownerOf(owner));
  const listMedia = async owner => (await all('media')).filter(media => media.owner === ownerOf(owner));
  const listAssetAliases = async owner => (await all('assetAliases')).filter(alias => alias.owner === ownerOf(owner));


  // A draft record owns local attachment and final-action intents. The account
  // scope is always part of the physical key, even for identical assignment IDs.
  const targetName = target => {
    if (typeof target === 'string' && target.trim()) return target;
    if (!target || typeof target !== 'object') throw new TypeError('A durable draft target is required.');
    const category = target.kind || target.type ||
      (target.reviewId ? 'review' : target.assignmentId ? 'assignment' : 'editor');
    const id = target.id || target.reviewId || target.assignmentId || target.targetId;
    if (!id) throw new TypeError('Draft target needs a stable entity ID.');
    return String(category) + ':' + String(id) +
      (category === 'assignment' && target.contentRevisionId ? ':revision:' + target.contentRevisionId : '');
  };
  const draftKey = (target, owner) => makeKey(ownerOf(owner ?? target?.accountId), 'draft:' + targetName(target));
  const canonical = value => JSON.stringify((function sort(item) {
    if (Array.isArray(item)) return item.map(sort);
    if (item && typeof item === 'object') return Object.fromEntries(
      Object.keys(item).sort().filter(key => item[key] !== undefined).map(key => [key, sort(item[key])]));
    return item;
  })(value));
  const getDraft = (target, owner) => get('drafts', draftKey(target, owner));
  const listDrafts = async owner => (await all('drafts')).filter(x => x.owner === ownerOf(owner));
  const getAssetAlias = (assetId, owner) => get('assetAliases', makeKey(ownerOf(owner), assetId));

  // Use an existing immutable media record without copying or rewriting its Blob.
  // Job, target attachment, and pins become visible in ONE committed transaction.
  const domainPinForAttachment = (target, targetKey, attachment, mutation) => {
    if (target?.kind === 'student-submission') {
      return 'student-submission:' + targetKey + ':' + attachment;
    }
    if (mutation?.domainPin || mutation?.studioIntent) {
      return DOMAIN_MEDIA_PIN_PREFIX + targetKey + ':' + attachment;
    }
    return 'attachment:' + targetKey + ':' + attachment;
  };
  const attachmentEntry = (mediaId, jobId, destination, mutation, pin = null) => ({
    mediaId, jobId, destination,
    ...(pin ? {pin} : {}),
    ...(mutation.studioIntent ? {studioIntent: structuredClone(mutation.studioIntent)} : {})
  });
  function acceptMedia({mediaId, destination, target, mutation, owner} = {}) {
    if (!mediaId || !destination || !target || !mutation) throw new TypeError('Media acceptance requires media, destination, target and mutation.');
    const account = ownerOf(owner ?? target.accountId);
    const requestId = mutation.client_request_id || mutation.clientRequestId || mutation.requestId;
    if (!requestId) throw new TypeError('Media acceptance needs a stable client request ID.');
    const key = makeKey(account, String(requestId)), mediaKey = makeKey(account, mediaId);
    const targetKey = draftKey(target, account);
    const fingerprint = canonical({mediaId,destination,target:targetName(target),mutation});
    return transact(['media','jobs','drafts'], 'readwrite', (tx,set,fail) => {
      const jobs = tx.objectStore('jobs'), media = tx.objectStore('media'), drafts = tx.objectStore('drafts');
      const request = jobs.get(key);
      request.onsuccess = () => {
        if (request.result) {
          if (request.result.acceptanceFingerprint !== fingerprint) return fail(new Error('IDEMPOTENCY_KEY_REUSED'));
          const attachment = mutation.attachment_token || destination.attachment_token || 'media';
          const pin = domainPinForAttachment(target, targetKey, attachment, mutation);
          set({mediaId,jobId:String(requestId),localRevision:request.result.localRevision,pin});
          return;
        }
        const check = media.get(mediaKey);
        check.onsuccess = () => {
          const saved = check.result;
          if (!saved) return fail(new Error('Local media must be durably saved before acceptance.'));
          const lookup = drafts.get(targetKey);
          lookup.onsuccess = () => {
            const previous = lookup.result;
            if (previous?.frozenPublish || (previous?.finalIntent &&
                (destination.kind !== 'submission' || !!destination.evaluation_attempt_id)))
              return fail(new Error('The target is locked for publication or timed final submission.'));
            const localRevision = (previous?.localRevision || 0) + 1;
            const attachment = mutation.attachment_token || destination.attachment_token || 'media';
            const pin = domainPinForAttachment(target, targetKey, attachment, mutation);
            saved.pins = [...new Set([...(saved.pins || []),'upload:' + key,pin])];
            saved.updatedAt = now();
            const record = previous || {key:targetKey,owner:account,target:targetName(target),createdAt:now()};
            record.localRevision = localRevision;
            record.attachments = {...(record.attachments || {}),[attachment]:attachmentEntry(mediaId,String(requestId),destination,mutation,pin)};
            record.updatedAt = now();
            const job = {key,id:String(requestId),clientRequestId:String(requestId),owner:account,
              mediaId,destination,filename:mutation.filename || destination.filename || null,
              protocolVersion:mutation.protocolVersion ?? 1,
              metadata:mutation.metadata || {},recordingSource:mutation.recordingSource || null,
              attemptMetadata:mutation.attemptMetadata || null,commitWorkflow:mutation.commitWorkflow !== false,
              stage:'local_persisted',status:'queued',attempts:0,nextAttemptAt:0,acknowledgedParts:[],
              acceptanceFingerprint:fingerprint,localRevision,createdAt:now(),updatedAt:now()};
            media.put(saved); jobs.add(job); drafts.put(record);
            set({mediaId,jobId:job.id,localRevision,pin});
          };
        };
      };
    });
  }

  function releaseDraftAttachment({target, attachmentToken, mediaId = null, owner} = {}) {
    if (!target || !attachmentToken) throw new TypeError('Releasing a draft attachment requires target and attachmentToken.');
    const account = ownerOf(owner ?? target.accountId);
    const targetKey = draftKey(target, account);
    const pinsToDrop = new Set([
      'attachment:' + targetKey + ':' + attachmentToken,
      DOMAIN_MEDIA_PIN_PREFIX + targetKey + ':' + attachmentToken,
      'student-submission:' + targetKey + ':' + attachmentToken
    ]);
    return transact(['media', 'drafts'], 'readwrite', (tx, set) => {
      const drafts = tx.objectStore('drafts');
      const mediaStore = tx.objectStore('media');
      const req = drafts.get(targetKey);
      req.onsuccess = () => {
        const record = req.result;
        const entry = record?.attachments?.[attachmentToken] || null;
        if (entry?.pin) pinsToDrop.add(entry.pin);
        const resolvedMediaId = mediaId || entry?.mediaId || null;
        if (record?.attachments && Object.prototype.hasOwnProperty.call(record.attachments, attachmentToken)) {
          const nextAttachments = {...record.attachments};
          delete nextAttachments[attachmentToken];
          record.attachments = nextAttachments;
          record.updatedAt = now();
          drafts.put(record);
        }
        if (!resolvedMediaId) {
          set(Boolean(entry));
          return;
        }
        const mReq = mediaStore.get(makeKey(account, resolvedMediaId));
        mReq.onsuccess = () => {
          const media = mReq.result;
          if (media && Array.isArray(media.pins) && media.pins.some(p => pinsToDrop.has(p))) {
            media.pins = media.pins.filter(p => !pinsToDrop.has(p));
            media.updatedAt = now();
            mediaStore.put(media);
          }
          set(true);
        };
      };
    });
  }

  function saveDraft(identity, value) {
    const owner = ownerOf(identity?.accountId), key = draftKey(identity,owner);
    return transact(['drafts'], 'readwrite', (tx,set,fail) => {
      const store = tx.objectStore('drafts'), request = store.get(key);
      request.onsuccess = () => {
        const prior = request.result;
        if (prior?.frozenPublish || (prior?.finalIntent && value?.attemptId))
          return fail(new Error('Timed submission is finalized or review is frozen.'));
        const record = prior || {key,owner,target:targetName(identity),createdAt:now()};
        record.studentDraft = structuredClone(value); record.localRevision = (record.localRevision || 0)+1;
        record.updatedAt = now(); store.put(record); set(value);
      };
    });
  }
  const readDraft = async identity => (await getDraft(identity,identity?.accountId))?.studentDraft || null;

  // Student Submit must be pinned in the SAME write as the selected job.
  function stageFinalIntent(selected) {
    if (!selected?.accountId || !selected?.assignmentId || !selected?.requestId ||
        (!selected?.ordinary && (!selected?.jobId || !selected?.mediaId || !selected?.takeId)))
      throw new TypeError('Final Submit needs an exact account, assignment, take, job, media and request ID.');
    const owner = ownerOf(selected.accountId), target = {accountId:owner,assignmentId:selected.assignmentId,
      ...(selected.ordinary?{contentRevisionId:selected.contentRevisionId}: {})};
    const key = draftKey(target,owner), jobKey = makeKey(owner,selected.jobId);
    const fingerprint = canonical(selected);
    return transact(['media','jobs','drafts'],'readwrite',(tx,set,fail)=>{
      const drafts = tx.objectStore('drafts'), jobs=tx.objectStore('jobs'), media=tx.objectStore('media');
      const read = drafts.get(key);
      read.onsuccess = () => {
        const prior = read.result || {key,owner,target:targetName(target),createdAt:now()};
        if (prior.finalIntent && prior.finalFingerprint === fingerprint) {
          set(prior.finalIntent); return;
        }
        // Regular submissions may be replaced before the teacher's first Done.
        // The server is authoritative about review locks when registering this take.
        if (!selected.ordinary && prior.finalIntent && prior.finalIntent.takeId === selected.takeId)
          return fail(new Error('SUBMISSION_FINALIZED: this take was already submitted.'));
        if (prior.finalIntent && selected.attemptId)
          return fail(new Error('Timed submission is already final.'));
        if (selected.attemptId && prior.studentDraft && (prior.studentDraft.takeId !== selected.takeId ||
            prior.studentDraft.mediaId !== selected.mediaId || prior.studentDraft.jobId !== selected.jobId))
          return fail(new Error('Timed take does not match the durable candidate.'));
        if(selected.ordinary && prior.finalIntent && !prior.finalIntent.acknowledged && !prior.finalIntent.rejected)
          return fail(new Error('Resolve the pending assignment command before submitting again.'));
        if(selected.ordinary && prior.finalIntent){
          prior.submissionHistory={...(prior.submissionHistory||{}),[prior.finalIntent.requestId]:structuredClone(prior.finalIntent)};
        }
        if(selected.ordinary && !selected.jobId){
          prior.finalIntent=structuredClone(selected);prior.finalFingerprint=fingerprint;
          prior.updatedAt=now();drafts.put(prior);set(prior.finalIntent);return;
        }
        const jobRead=jobs.get(jobKey);
        jobRead.onsuccess=()=>{
          const job=jobRead.result;
          if(!job || job.mediaId !== selected.mediaId || job.owner !== owner)
            return fail(new Error('Selected submission upload job is missing or changed.'));
          const blobRead=media.get(makeKey(owner,selected.mediaId));
          blobRead.onsuccess=()=>{
            const saved=blobRead.result;
            if(!saved) return fail(new Error('The selected submission has no durable Blob.'));
            const pinned={...selected,accepted:false,acknowledged:false};
            prior.finalIntent=pinned;prior.finalFingerprint=fingerprint;
            delete prior.studentDraft; // Finalized take replaces private timed/legacy candidate.
            prior.localRevision=(prior.localRevision||0)+1;prior.updatedAt=now();
            saved.pins=[...new Set([...(saved.pins||[]),'final-submission:'+key+(selected.ordinary?':'+selected.requestId:'')])];
            saved.updatedAt=now();
            job.submitIntent={...pinned,accepted:true};job.updatedAt=now();
            drafts.put(prior);jobs.put(job);media.put(saved);set(pinned);
          };
        };
      };
    });
  }
  function updateOrdinaryIntent(identity,requestId,update){
    const owner=ownerOf(identity.accountId),key=draftKey(identity,owner);
    return transact(['drafts'],'readwrite',(tx,set,fail)=>{
      const store=tx.objectStore('drafts'),read=store.get(key);
      read.onsuccess=()=>{
        const row=read.result,intent=row?.finalIntent;
        if(!intent?.ordinary||intent.requestId!==requestId)return fail(new Error('Assignment command changed.'));
        try{set(update(intent));row.updatedAt=now();store.put(row);}catch(error){fail(error);}
      };
    });
  }
  const pinOrdinaryPayload=(identity,requestId,payload)=>updateOrdinaryIntent(identity,requestId,intent=>{
    if(intent.dispatchPayload&&canonical(intent.dispatchPayload)!==canonical(payload))throw new Error('Pinned assignment payload changed.');
    intent.dispatchPayload=structuredClone(payload);return intent.dispatchPayload;
  });
  const markOrdinaryRejected=(identity,requestId,code)=>updateOrdinaryIntent(identity,requestId,intent=>{intent.rejected=code;return true;});
  const readFinalIntent = async identity => (await getDraft(identity,identity?.accountId))?.finalIntent || null;
  function clearResetFinalIntent(identity,requestId) {
    const owner=ownerOf(identity.accountId),key=draftKey(identity,owner);
    return transact(['drafts'],'readwrite',(tx,set)=>{
      const drafts=tx.objectStore('drafts'),read=drafts.get(key);
      read.onsuccess=()=>{
        const record=read.result;
        if(record?.finalIntent?.requestId!==requestId){set(false);return;}
        delete record.finalIntent;delete record.finalFingerprint;delete record.studentDraft;
        record.updatedAt=now();drafts.put(record);set(true);
      };
    });
  }
  function markFinalAcknowledged(identity, confirmed) {
    const owner=ownerOf(identity?.accountId),key=draftKey(identity,owner);
    return transact(['drafts'],'readwrite',(tx,set,fail)=>{
      const drafts=tx.objectStore('drafts'),request=drafts.get(key);
      request.onsuccess=()=>{
        const draft=request.result,original=draft?.finalIntent;
        if(!original || original.requestId!==confirmed?.requestId ||
           original.takeId!==confirmed.takeId || original.jobId!==confirmed.jobId ||
           original.mediaId!==confirmed.mediaId)
          return fail(new Error('Final Submit acknowledgement does not match its local intent.'));
        draft.finalIntent={...original,...confirmed,acknowledged:true};
        draft.updatedAt=now();drafts.put(draft);set(draft.finalIntent);
      };
    });
  }

  // Persist immutable final action requests before any network call. Callers
  // can replay pendingActions after reload and separate local from remote success.
  function requestAction(action,target) {
    const payload=target?.payload || target?.request || target;
    const requestId=payload?.client_request_id || payload?.requestId;
    if(!requestId) throw new TypeError('An immutable local action requires a stable request ID.');
    const owner=ownerOf(target?.accountId),key=draftKey(target,owner);
    const fingerprint=canonical(payload);
    return transact(['drafts'],'readwrite',(tx,set,fail)=>{
      const drafts=tx.objectStore('drafts'),read=drafts.get(key);
      read.onsuccess=()=>{
        const record=read.result || {key,owner,target:targetName(target),createdAt:now()};
        const old=['server_acknowledged','server_rejected'].includes(record.pendingActions?.[action]?.status)?null:record.pendingActions?.[action];
        if(old && (old.requestId!==requestId || old.fingerprint!==fingerprint))
          return fail(new Error('An immutable '+action+' request is already pending.'));
        if(action==='publish' && record.frozenPublish && !old && record.pendingActions?.publish?.receipt?.status!=='cancelled')
          return fail(new Error('Publication is already frozen.'));
        record.pendingActions={...(record.pendingActions||{}),[action]:old||
          {requestId,payload:structuredClone(payload),fingerprint,createdAt:now(),status:'local_pending'}};
        if(action==='publish')record.frozenPublish=true;
        record.localRevision=(record.localRevision||0)+(old?0:1);
        record.updatedAt=now();drafts.put(record);
        set({requestId,localRevision:record.localRevision,state:'local_pending',action});
      };
    });
  }
  const requestDone=target=>requestAction('done',target);
  const requestSubmit=target=>requestAction('submit',target);
  const requestPublish=target=>requestAction('publish',target);
  function acknowledgeAction(action,target,requestId,receipt) {
    const owner=ownerOf(target?.accountId),key=draftKey(target,owner);
    return transact(['drafts'],'readwrite',(tx,set,fail)=>{
      const drafts=tx.objectStore('drafts'),read=drafts.get(key);
      read.onsuccess=()=>{
        const record=read.result, pending=record?.pendingActions?.[action];
        if(!pending || pending.requestId!==requestId)
          return fail(new Error('Action acknowledgement does not match the local request.'));
        record.pendingActions[action]={...pending,status:receipt?.rejected?'server_rejected':'server_acknowledged',receipt};
        if(action==='publish' && (receipt?.status==='cancelled'||receipt?.rejected))record.frozenPublish=false;
        record.updatedAt=now();drafts.put(record);set(record.pendingActions[action]);
      };
    });
  }

  function changePins(id, pin, add, owner) {
    if (!pin) throw new TypeError('A nonempty pin reason is required.');
    const key = makeKey(ownerOf(owner), id);
    return transact(['media','jobs','local_blobs'], 'readwrite', (tx, set) => {
      const store = tx.objectStore('media');
      const request = store.get(key);
      request.onsuccess = () => {
        const media = request.result;
        if (!media) { tx.abort(); return; }
        const pins = new Set(media.pins || []);
        if (add) pins.add(pin); else pins.delete(pin);
        media.pins = [...pins]; media.updatedAt = now();
        store.put(media); set(media);
      };
    });
  }
  const addPin = (id, pin, owner) => changePins(id, pin, true, owner);
  const removePin = (id, pin, owner) => changePins(id, pin, false, owner);

  // Fence every scheduler mutation inside the same IndexedDB transaction as the job.
  // A former tab cannot acknowledge bytes or mark a job committed after losing its lease.
  function withLease(tx, owner, lease, proceed) {
    if (!lease) return proceed();
    const check = tx.objectStore('leases').get(makeKey(owner, 'upload-queue'));
    check.onsuccess = () => {
      const current = check.result;
      if (!current || current.holder !== lease.holder || current.token !== lease.token ||
          current.expiresAt <= now()) { tx.abort(); return; }
      proceed();
    };
  }

  function updateJob(id, patch, owner, lease) {
    const account = ownerOf(owner), key = makeKey(account, id);
    return transact(lease ? ['jobs', 'leases'] : ['jobs'], 'readwrite', (tx, set) => {
      withLease(tx, account, lease, () => {
        const store = tx.objectStore('jobs');
        const request = store.get(key);
        request.onsuccess = () => {
          if (!request.result) { tx.abort(); return; }
          const next = { ...request.result, ...patch, key, owner: account, updatedAt: now() };
          store.put(next); set(next);
        };
      });
    });
  }

  function completeJob(id, outcome, owner, lease) {
    const account = ownerOf(owner), key = makeKey(account, id);
    return transact(lease ? ['jobs', 'media', 'assetAliases', 'local_blobs', 'leases'] : ['jobs', 'media', 'assetAliases', 'local_blobs'], 'readwrite', (tx, set, fail) => {
      withLease(tx, account, lease, () => {
        const jobs = tx.objectStore('jobs');
        const request = jobs.get(key);
        request.onsuccess = () => {
          const job = request.result;
          if (!job) { tx.abort(); return; }
          const mediaStore = tx.objectStore('media');
          const mediaRequest = mediaStore.get(makeKey(job.owner, job.mediaId));
          mediaRequest.onsuccess = () => {
            const media = mediaRequest.result;
            if (!media) { tx.abort(); return; }
            job.status = 'synced'; job.stage = 'media_committed'; job.outcome = outcome;
            if(media.digest){
              job.digestAlg=media.digestAlg;job.digest=media.digest;job.size=media.size;
              job.manifest=null;job.acknowledgedParts=[];job.manifestFrozen=false;
            }
            job.nextAttemptAt = null; job.updatedAt = now();
            media.status = 'synced'; media.disposable = media.kind !== 'recording'; media.updatedAt = now();
            media.pins = (media.pins || []).filter(pin => pin !== 'upload:' + key);
            // The alias and completed job are one transaction. A partial
            // success cannot make playback resolve to a different media ID.
            const assetId=outcome?.committed_receipt?.asset_id || outcome?.committedReceipt?.asset_id ||
              outcome?.canonical_receipt?.asset_id || outcome?.asset_id || outcome?.assetId;
            const persist=()=>{
              jobs.put(job);mediaStore.put(media);set(job);
            };
            if (assetId) {
              const aliases=tx.objectStore('assetAliases'), aliasKey=makeKey(job.owner,String(assetId));
              const existing=aliases.get(aliasKey);
              existing.onsuccess=()=>{
                if(existing.result && existing.result.mediaId!==job.mediaId)
                  return fail(new Error('Committed asset alias conflicts with another local media ID.'));
                aliases.put({key:aliasKey,owner:job.owner,assetId:String(assetId),mediaId:job.mediaId,
                  workflowId:job.workflowId||null,receipt:outcome,updatedAt:now()});
                persist();
              };
            } else persist();
          };
        };
      });
    });
  }

  // Acknowledgements are session-scoped; a replacement upload ID invalidates all of them.
  function acknowledgePart(id, uploadId, part, owner, lease) {
    const account = ownerOf(owner), key = makeKey(account, id);
    return transact(lease ? ['jobs', 'leases'] : ['jobs'], 'readwrite', (tx, set) => {
      withLease(tx, account, lease, () => {
        const jobs = tx.objectStore('jobs'), request = jobs.get(key);
        request.onsuccess = () => {
          const job = request.result;
          if (!job || job.uploadId !== uploadId) { tx.abort(); return; }
          const acknowledgements = new Map((job.acknowledgedParts || []).map(x => [x.number, x]));
          acknowledgements.set(part.number, part);
          job.acknowledgedParts = [...acknowledgements.values()].sort((a, b) => a.number - b.number);
          job.bytesSent = job.acknowledgedParts.reduce((n, x) => n + x.size, 0);
          job.updatedAt = now();
          jobs.put(job); set(job);
        };
      });
    });
  }

  function discardJob(id, owner) {
    const key = makeKey(ownerOf(owner), id);
    return transact(['jobs', 'media','local_blobs'], 'readwrite', (tx, set) => {
      const jobs = tx.objectStore('jobs');
      const request = jobs.get(key);
      request.onsuccess = () => {
        const job = request.result;
        if (!job) { set(false); return; }
        if (job.submitIntent?.accepted) { tx.abort(); return; }
        const mediaStore = tx.objectStore('media');
        const mediaKey = makeKey(job.owner, job.mediaId);
        const mediaRequest = mediaStore.get(mediaKey);
        mediaRequest.onsuccess = () => {
          const media = mediaRequest.result;
          jobs.delete(key);
          if (media) {
            media.pins = (media.pins || []).filter(pin => pin !== 'upload:' + key && pin !== 'comment:' + job.id);
            // A second job can own the same logical recording.
            const others=jobs.getAll();
            others.onsuccess=()=>{
              if(media.pins.length || others.result.some(j=>j.owner===job.owner && j.mediaId===job.mediaId && pendingJob(j))){
                mediaStore.put(media);set(true);return;
              }
              mediaStore.delete(mediaKey);
              releasePhysical(tx,media.blobKey,()=>set(true));
            };
          } else set(true);
        };
      };
    });
  }

  // A lease is account-scoped. The random token changes on every takeover and is
  // checked in the same transaction as each scheduler write.
  function claimQueueLease(ownerId, holder, ttlMs = 30000) {
    const key = makeKey(ownerOf(ownerId), 'upload-queue');
    return transact(['leases'], 'readwrite', (tx, set) => {
      const leases = tx.objectStore('leases'), request = leases.get(key);
      request.onsuccess = () => {
        const prior = request.result;
        if (prior && prior.expiresAt > now() && prior.holder !== holder) { set(null); return; }
        const token = prior?.holder === holder && prior.expiresAt > now() ? prior.token : uuid();
        const lease = { key, holder, token, expiresAt: now() + ttlMs };
        leases.put(lease); set({ holder, token, expiresAt: lease.expiresAt });
      };
    });
  }
  async function acquireQueueLease(ownerId, holder, ttlMs = 30000) {
    return !!(await claimQueueLease(ownerId, holder, ttlMs));
  }
  function renewQueueLease(ownerId, holder, token, ttlMs = 30000) {
    const key = makeKey(ownerOf(ownerId), 'upload-queue');
    return transact(['leases'], 'readwrite', (tx, set) => {
      const leases = tx.objectStore('leases'), request = leases.get(key);
      request.onsuccess = () => {
        const prior = request.result;
        if (!prior || prior.holder !== holder || prior.token !== token || prior.expiresAt <= now()) {
          set(false); return;
        }
        leases.put({ ...prior, expiresAt: now() + ttlMs }); set(true);
      };
    });
  }
  function releaseQueueLease(ownerId, holder, token) {
    const key = makeKey(ownerOf(ownerId), 'upload-queue');
    return transact(['leases'], 'readwrite', (tx, set) => {
      const leases = tx.objectStore('leases'), request = leases.get(key);
      request.onsuccess = () => {
        if (request.result?.holder === holder &&
            (!token || request.result.token === token)) { leases.delete(key); set(true); }
        else set(false);
      };
    });
  }

  async function evictDisposableMedia({ owner, targetBytes = Infinity, olderThan = 0, ids = null,
    allowCompleted = false } = {}) {
    const selected = ids == null ? null : new Set(ids);
    // allowCompleted is deliberately opt-in. User-initiated and retention
    // cleanup may remove ALL completed local videos (including synced
    // recordings with stale attachment pins); the general quota evictor keeps
    // its existing conservative behavior.
    const hasProtectedDomainPin = media => (media.pins || []).some(isProtectedDomainPin);
    const eligible = media => ['downloaded','synced'].includes(media.status) &&
      !hasProtectedDomainPin(media) &&
      (allowCompleted || (media.disposable && !(media.pins || []).length));
    const account = ownerOf(owner);
    const [media, jobs] = await Promise.all([listMedia(account), listJobs(account)]);
    const busy = new Set(jobs.filter(pendingJob).map(job => job.mediaId));
    const candidates = media.filter(item => (selected == null || selected.has(item.id)) &&
      eligible(item) && !busy.has(item.id) && now() - item.updatedAt >= olderThan)
      .sort((a, b) => a.updatedAt - b.updatedAt);
    let bytes = 0;
    for (const item of candidates) {
      if (bytes >= targetBytes) break;
      // Recheck inside the write transaction; another tab may have pinned it.
      await transact(['media', 'jobs','local_blobs'], 'readwrite', (tx, set) => {
        const store = tx.objectStore('media');
        const request = store.get(item.key);
        request.onsuccess = () => {
          const current = request.result;
          if (!current || (selected && !selected.has(current.id)) || current.owner !== account ||
              !eligible(current) || now() - current.updatedAt < olderThan) { set(0); return; }
          const lookup = tx.objectStore('jobs').getAll();
          lookup.onsuccess = () => {
            if (lookup.result.some(job => job.owner === account && job.mediaId === current.id &&
              pendingJob(job))) { set(0); return; }
            store.delete(current.key); releasePhysical(tx,current.blobKey,set);
          };
        };
      }).then(deleted => { bytes += deleted || 0; });
    }
    return bytes;
  }

  return { open, saveLocal, replaceRecoveryRecording, readRecoveryRecording, clearRecoveryRecording, markAttachmentSynced, markAttachmentFailed, discardUnclaimedAttachment, acceptMedia, releaseDraftAttachment, saveDraft, readDraft, getDraft, listDrafts,
    requestDone, requestSubmit, requestPublish, acknowledgeAction,clearResetFinalIntent,
    stageFinalIntent, readFinalIntent, markFinalAcknowledged, pinOrdinaryPayload, markOrdinaryRejected, getAssetAlias,
    readBlob, fingerprintMedia, promoteFingerprint, attachCachedFingerprint, getMedia, getJob, listJobs, listMedia, listAssetAliases, addPin, removePin,
    updateJob, completeJob, acknowledgePart, discardJob, acquireQueueLease, claimQueueLease,
    renewQueueLease, releaseQueueLease,
    evictDisposableMedia, close: async () => (await open()).close() };
}
