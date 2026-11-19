import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {canonicalManifest, createMediaRecoveryService, isRetentionProtected,
  assertFinalIntentAllows, legacyFinalizationDecision} from '../cloudflare/media-recovery.js';

const sha = data => createHash('sha256').update(data).digest('hex');
const partA = new Uint8Array([1,2,3,4]);
const partB = new Uint8Array([5,6,7]);
const manifest = {size: 7, parts: [
  {number: 1, size: 4, sha256: sha(partA)},
  {number: 2, size: 3, sha256: sha(partB)},
]};
const DAY = 86_400_000;

function harness({references = [], elapsed = 0, finalIntent = null} = {}) {
  let time = 1_750_000_000_000 + elapsed;
  const at = () => time;
  const advance = ms => {time += ms;};
  let sequence = 0;
  const id = () => 'generated-' + (++sequence);
  const workflow = {id:'workflow-1', destinationKey:'submission:assignment:student', generation:4,
    status:'uploading', expiresAt:time + 30 * DAY, manifest: structuredClone(manifest),
    currentSessionId:'upload-1', assetId:null, finalIntent};
  const first = {id:'upload-1', workflowId:workflow.id, fence:'fence-1', expiresAt:time+DAY,
    objectKey:'classes/assignment/submissions/immutable.mp4', r2UploadId:'r2-1',
    assetId:'asset-1', mime:'video/mp4', completed:false};
  const sessions = new Map([[first.id,first]]);
  const parts = new Map([[first.id,[]]]);
  const r2 = new Map([[first.r2UploadId, {key:first.objectKey, parts:new Map(), aborted:false}]]);
  const objects = new Map();
  const stats = {uploaded:0, completed:0, created:0, aborted:0, deleted:[],
    renewalClaims:0, finalSubmissions: finalIntent ? 1 : 0, attempts: finalIntent ? 1 : 0};
  let onUpload = null;
  const storage = {
    resumeMultipartUpload(key,r2Id) {
      const remote = r2.get(r2Id);
      if (!remote || remote.key !== key) throw Error('Invalid R2 multipart handle');
      return {
        async uploadPart(number, bytes) {
          if (remote.aborted) throw Error('R2 session aborted');
          stats.uploaded++;
          const etag = 'etag-' + number + '-' + sha(bytes);
          remote.parts.set(number,{bytes:Uint8Array.from(bytes),etag});
          if (onUpload) await onUpload();
          return {partNumber:number,etag};
        },
        async complete(verified) {
          if (remote.aborted) throw Error('R2 session aborted');
          stats.completed++;
          const all = verified.map(({partNumber,etag})=>{
            const part = remote.parts.get(partNumber);
            if (!part || part.etag !== etag) throw Error('Wrong R2 ETag');
            return part.bytes;
          });
          const data = Uint8Array.from(all.flatMap(x=>Array.from(x)));
          const object = {size:data.length,bytes:data};
          objects.set(key,object);
          return object;
        },
        async abort() {remote.aborted=true;stats.aborted++;},
      };
    },
    async createMultipartUpload(key,{httpMetadata}) {
      assert.equal(httpMetadata.contentType,'video/mp4');
      stats.created++;
      const uploadId = 'r2-renewal-' + stats.created;
      const remote = {key,parts:new Map(),aborted:false};
      r2.set(uploadId,remote);
      return {uploadId,abort: async ()=>{remote.aborted=true;stats.aborted++;}};
    },
    async head(key) {return objects.get(key) ?? null;},
    async delete(key) {stats.deleted.push(key);objects.delete(key);},
  };
  let activeReferences = references;
  let renewalClaim = null;
  const deletedResources = [];
  const repository = {
    async getWorkflow(wfId) {return wfId===workflow.id ? workflow : null;},
    async getSession(sid) {return sessions.get(sid) || null;},
    async isCurrentSession({workflowId,sessionId,fence}) {
      return workflow.id===workflowId && workflow.currentSessionId===sessionId &&
        sessions.get(sessionId)?.fence===fence;
    },
    async getVerifiedParts(sid) {return parts.get(sid)?.map(p=>({...p})) || [];},
    async acknowledgePart({workflowId,sessionId,fence,number,size,sha256,etag}) {
      if (!await this.isCurrentSession({workflowId,sessionId,fence}) ||
        sessions.get(sessionId).expiresAt<=at()) return false;
      const rows = parts.get(sessionId);
      const old = rows.find(p=>p.number===number);
      if (old) return old.size===size && old.sha256===sha256 && old.etag===etag;
      rows.push({number,size,sha256,etag});
      return true;
    },
    async acknowledgeCompletion({workflowId,sessionId,fence,assetId}) {
      if (!await this.isCurrentSession({workflowId,sessionId,fence}) ||
        sessions.get(sessionId).expiresAt<=at()) return false;
      workflow.status='ready';workflow.assetId=assetId;sessions.get(sessionId).completed=true;
      return true;
    },
    async claimRenewal({workflowId,sessionId,fence,claimId}) {
      if (renewalClaim || !await this.isCurrentSession({workflowId,sessionId,fence}) ||
        sessions.get(sessionId).expiresAt>at()) return false;
      renewalClaim=claimId;stats.renewalClaims++;return true;
    },
    async installRenewal({workflowId,sessionId,fence,claimId,newSession,resetProgress}) {
      if (renewalClaim!==claimId || !resetProgress ||
        !await this.isCurrentSession({workflowId,sessionId,fence})) return false;
      assert.equal(newSession.destinationKey,workflow.destinationKey);
      assert.equal(newSession.generation,workflow.generation);
      assert.deepEqual(newSession.manifest,canonicalManifest(workflow.manifest));
      sessions.set(newSession.id,newSession);
      parts.set(newSession.id,[]);
      workflow.currentSessionId=newSession.id;
      workflow.status='uploading';
      workflow.assetId=null;
      return true;
    },
    async releaseRenewal({claimId}) {if (renewalClaim===claimId) renewalClaim=null;},
    async getReferences() {return activeReferences;},
    async expireIfUnreferenced({workflowId,now}) {
      if (workflowId!==workflow.id || now<workflow.expiresAt || isRetentionProtected(activeReferences)) return false;
      workflow.status='expired';return true;
    },
    async claimCleanupIfUnreferenced({kind,id,preserveCompletedLegacy}) {
      if (isRetentionProtected(activeReferences) ||
        (preserveCompletedLegacy && id==='legacy-ready') || id==='live-asset') return false;
      deletedResources.push({kind,id});return true;
    },
  };
  const service = createMediaRecoveryService({repository,storage,now:at,hash:async d=>sha(d),newId:id});
  return {service,workflow,first,sessions,parts,repository,storage,stats,
    deletedResources,advance,setReferences:r=>{activeReferences=r;},setUploadHook:f=>{onUpload=f;}};
}

async function put(h, number, bytes, sessionId='upload-1') {
  return h.service.verifyAndUploadPart({workflowId:h.workflow.id,sessionId,number,bytes});
}
async function complete(h, sessionId='upload-1') {
  return h.service.completeVerifiedBytes({workflowId:h.workflow.id,sessionId});
}
function errorCode(code) {return e=>e?.code===code;}

test('rejects equal-size changed bytes using SHA-256 before contacting R2', async () => {
  const h=harness();
  await assert.rejects(put(h,1,new Uint8Array([1,2,3,9])),errorCode('PART_HASH_MISMATCH'));
  assert.equal(h.stats.uploaded,0);
  assert.deepEqual(h.parts.get('upload-1'),[]);
  await assert.rejects(put(h,1,new Uint8Array([1,2,3])),errorCode('PART_SIZE_MISMATCH'));
  assert.equal(h.stats.uploaded,0);
});

test('rejects missing, duplicate, unverified and misnumbered completion parts', async () => {
  const h=harness();
  await put(h,1,partA);
  await assert.rejects(complete(h),errorCode('PART_SET_INCOMPLETE'));
  h.parts.get('upload-1').push({...h.parts.get('upload-1')[0]});
  await assert.rejects(complete(h),errorCode('PART_SET_INVALID'));
  h.parts.get('upload-1').pop();
  h.parts.get('upload-1').push({number:2,size:3,sha256:'0'.repeat(64),etag:'invented'});
  await assert.rejects(complete(h),errorCode('PART_SET_INVALID'));
  h.parts.get('upload-1').pop();
  const progress=await put(h,2,partB);
  assert.equal(progress.bytes_complete,false);
  assert.deepEqual(progress.verified_parts.map(p=>p.number),[1,2]);
  assert.equal((await complete(h)).bytes_complete,true);
  assert.equal((await complete(h)).asset_id,'asset-1');
  assert.equal(h.stats.completed,1);
});

test('a resumable R2 handle or asset ID never means byte completion', async () => {
  const h=harness();
  const remote=h.storage.resumeMultipartUpload(h.first.objectKey,h.first.r2UploadId);
  assert.ok(remote);
  h.workflow.assetId='asset-1';
  assert.equal((await h.service.getResumeState({workflowId:h.workflow.id,sessionId:'upload-1'})).bytes_complete,false);
  h.workflow.status='ready';
  assert.equal((await h.service.getResumeState({workflowId:h.workflow.id,sessionId:'upload-1'})).bytes_complete,false);
  await assert.rejects(complete(h),errorCode('BYTE_COMPLETION_NOT_ACKNOWLEDGED'));
});

test('day-old session renews same destination and generation; progress resets and old fence cannot commit', async () => {
  const h=harness();
  await put(h,1,partA);
  h.advance(DAY+1);
  await assert.rejects(put(h,2,partB),errorCode('UPLOAD_EXPIRED'));
  const next=await h.service.renewExpiredSession({workflowId:h.workflow.id,sessionId:'upload-1'});
  assert.notEqual(next.upload_id,'upload-1');
  assert.equal(next.workflow_id,'workflow-1');
  assert.equal(next.bytes_complete,false);
  assert.deepEqual(next.verified_parts,[]);
  assert.equal(next.next_part,1);
  assert.equal(h.workflow.generation,4);
  assert.equal(h.workflow.destinationKey,'submission:assignment:student');
  assert.equal(h.stats.attempts,0);
  assert.equal(h.stats.finalSubmissions,0);
  assert.equal(h.stats.aborted,1);
  await assert.rejects(put(h,2,partB),errorCode('UPLOAD_EXPIRED'));
  await assert.rejects(complete(h),errorCode('UPLOAD_EXPIRED'));
  await put(h,1,partA,next.upload_id);
  await put(h,2,partB,next.upload_id);
  const done=await complete(h,next.upload_id);
  assert.equal(done.bytes_complete,true);
  assert.ok(done.asset_id);
});

test('in-flight old R2 write cannot acknowledge after renewal changes the DB fence', async () => {
  const h=harness();
  let renewed;
  h.setUploadHook(async()=>{
    h.setUploadHook(null);
    h.advance(DAY+10);
    renewed=await h.service.renewExpiredSession({workflowId:h.workflow.id,sessionId:'upload-1'});
  });
  await assert.rejects(put(h,1,partA),errorCode('UPLOAD_EXPIRED'));
  assert.deepEqual(h.parts.get('upload-1'),[]);
  assert.deepEqual(h.parts.get(renewed.upload_id),[]);
});

test('referenced final intent survives 30 days and renews even after logical draft expiry', async () => {
  const selected={status:'accepted',workflowId:'workflow-1',generation:4};
  const h=harness({references:[{kind:'final_submission',state:'pending_media'}],finalIntent:selected});
  h.advance(31*DAY);
  assert.deepEqual(await h.service.expireUnreferencedWorkflow('workflow-1'),{expired:false,reason:'referenced'});
  const next=await h.service.renewExpiredSession({workflowId:'workflow-1',sessionId:'upload-1'});
  assert.equal(next.status,'uploading');
  assert.equal(h.stats.finalSubmissions,1);
  assert.equal(h.stats.attempts,1);
  await put(h,1,partA,next.upload_id);
  await put(h,2,partB,next.upload_id);
  assert.equal((await complete(h,next.upload_id)).bytes_complete,true);
});

test('all cleanup classes protect referenced media; unreferenced cleanup and local recovery work', async () => {
  const h=harness({references:[{kind:'saved_feedback',state:'awaiting_upload'}]});
  h.advance(31*DAY);
  for(const kind of ['workflow','multipart','asset','grant','receipt','object']) {
    const result=await h.service.cleanupCandidate({kind,id:'target-'+kind,
      workflowId:'workflow-1',assetId:'asset-1',objectKey:'object.mp4'});
    assert.deepEqual(result,{deleted:false,reason:'referenced'});
  }
  assert.equal(h.stats.deleted.length,0);
  h.setReferences([{kind:'saved_feedback',state:'resolved'}]);
  const expired=await h.service.expireUnreferencedWorkflow('workflow-1');
  assert.equal(expired.expired,true);
  assert.deepEqual(expired.recovery,{action:'create-new-manifested-workflow',requires_local_blob:true});
  const recovery=await h.service.getResumeState({workflowId:'workflow-1',sessionId:'upload-1'});
  assert.equal(recovery.status,'local-recovery-required');
  assert.equal(recovery.recovery.requires_local_blob,true);
  for(const kind of ['workflow','multipart','asset','grant','receipt','object']) {
    assert.equal((await h.service.cleanupCandidate({kind,id:'target-'+kind,workflowId:'workflow-1',
      assetId:'asset-1',objectKey:'object.mp4'})).deleted,true);
  }
  assert.equal(h.stats.deleted.length,1);
  assert.equal((await h.service.cleanupCandidate({kind:'asset',id:'legacy-ready'})).deleted,false);
  assert.equal((await h.service.cleanupCandidate({kind:'object',id:'live-asset',objectKey:'live.mp4'})).deleted,false);
});

test('queued publication is protected; resolved and removed references allow cleanup', () => {
  assert.equal(isRetentionProtected([{kind:'queued_publication',state:'queued'}]),true);
  assert.equal(isRetentionProtected([{kind:'final_submission',state:'accepted'}]),true);
  assert.equal(isRetentionProtected([{kind:'queued_publication',state:'resolved'}]),false);
  assert.equal(isRetentionProtected([{kind:'saved_feedback',state:'removed'}]),false);
  assert.throws(()=>isRetentionProtected(null),errorCode('REFERENCE_CHECK_UNAVAILABLE'));
});

test('final intent allows only exact selected recording continuation, not new/discard/retake', () => {
  const finalIntent={status:'accepted',workflowId:'workflow-1',generation:4};
  const selected={id:'workflow-1',generation:4,finalIntent};
  for(const action of ['upload-part','complete','renew','resume'])
    assert.doesNotThrow(()=>assertFinalIntentAllows(selected,action));
  for(const action of ['new-recording','supersede','discard','new-timed-attempt'])
    assert.throws(()=>assertFinalIntentAllows(selected,action),errorCode('FINAL_INTENT_LOCKED'));
  assert.throws(()=>assertFinalIntentAllows({...selected,id:'other-recording'},'renew'),errorCode('FINAL_INTENT_LOCKED'));
  assert.throws(()=>assertFinalIntentAllows({...selected,generation:5},'upload-part'),errorCode('FINAL_INTENT_LOCKED'));
});

test('legacy unverified pending assets cannot finalize before bytes are ready', () => {
  assert.deepEqual(legacyFinalizationDecision({immutableAssetReady:true}),{action:'adopt-ready',bytes_complete:true});
  assert.deepEqual(legacyFinalizationDecision({localBlobAvailable:true}),
    {action:'new-manifested-workflow',requires_local_blob:true});
  assert.throws(()=>legacyFinalizationDecision(),errorCode('LEGACY_LOCAL_RECOVERY_REQUIRED'));
});

test('manifest validation requires unique contiguous size-bound hashed parts', () => {
  assert.deepEqual(canonicalManifest(manifest).size,7);
  assert.throws(()=>canonicalManifest({...manifest,parts:[manifest.parts[0],manifest.parts[0]]}),errorCode('MANIFEST_INVALID'));
  assert.throws(()=>canonicalManifest({...manifest,parts:[{...manifest.parts[0],number:2},manifest.parts[1]]}),errorCode('MANIFEST_INVALID'));
  assert.throws(()=>canonicalManifest({...manifest,size:8}),errorCode('MANIFEST_INVALID'));
  assert.throws(()=>canonicalManifest({...manifest,parts:[{...manifest.parts[0],sha256:'abc'},manifest.parts[1]]}),errorCode('MANIFEST_INVALID'));
});
