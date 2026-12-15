import test from 'node:test';
import assert from 'node:assert/strict';
import * as sharedContracts from '../shared/lifecycle-contracts.js';
import * as browserContracts from '../web/lifecycle-contracts.js';
import {LIFECYCLE_MEDIA_PART_SIZE,LIFECYCLE_PROTOCOL_VERSION,LIFECYCLE_ERRORS,
  validateLifecycleMutation,validateReviewEditRevision,validateContentManifest,
  validateSavedMediaReference,canonicalLifecycleJson,lifecycleRequestFingerprint,
  buildContentManifest,assertVerifiedPart,projectSubmissionIntent} from '../web/lifecycle-contracts.js';

test('mutations demand protocol 2, a stable key and an explicit edit revision',()=>{
  assert.equal(LIFECYCLE_PROTOCOL_VERSION,2);
  assert.equal(validateLifecycleMutation({protocol_version:2,client_request_id:'one'}).client_request_id,'one');
  assert.throws(()=>validateLifecycleMutation({protocol_version:1,client_request_id:'one'}),{code:LIFECYCLE_ERRORS.CLIENT_UPDATE_REQUIRED});
  assert.throws(()=>validateLifecycleMutation({protocol_version:2,client_request_id:''}),{code:LIFECYCLE_ERRORS.MEDIA_REFERENCE_INVALID});
  for (const code of [0, 31]) {
    assert.throws(() => validateLifecycleMutation({protocol_version:2,client_request_id:'id' + String.fromCharCode(code)}), {code:LIFECYCLE_ERRORS.MEDIA_REFERENCE_INVALID});
  }
  assert.equal(validateReviewEditRevision(0),0);
  assert.throws(()=>validateReviewEditRevision(-1),{code:LIFECYCLE_ERRORS.REVIEW_CONFLICT});
});
test('one 10 MiB part at a time, with verified immutable SHA-256',async()=>{
  const bytes=new Uint8Array(LIFECYCLE_MEDIA_PART_SIZE+3);
  bytes[0]=1;bytes[LIFECYCLE_MEDIA_PART_SIZE]=2;
  const manifest=await buildContentManifest(new Blob([bytes]));
  assert.equal(manifest.part_size,10485760);
  assert.equal(manifest.total_size,bytes.length);
  assert.equal(manifest.sha256_parts.length,2);
  assert.match(manifest.sha256_parts[0],/^[0-9a-f]{64}$/);
  assert.equal(validateContentManifest(manifest),manifest);
  await assertVerifiedPart(bytes.slice(0,LIFECYCLE_MEDIA_PART_SIZE),manifest.sha256_parts[0]);
  await assert.rejects(assertVerifiedPart(new Uint8Array([3]),manifest.sha256_parts[1]),{code:LIFECYCLE_ERRORS.CONTENT_MISMATCH});
  assert.throws(()=>validateContentManifest({...manifest,sha256_parts:[]}),{code:LIFECYCLE_ERRORS.CONTENT_MISMATCH});
  assert.throws(()=>validateContentManifest(manifest,{maxSize:2}),{code:LIFECYCLE_ERRORS.CONTENT_MISMATCH});
});
test('canonical fingerprint includes manifest bytes independent of key insertion order',async()=>{
  const a='a'.repeat(64),b='b'.repeat(64);
  const body={kind:'submission',content_manifest:{version:1,part_size:LIFECYCLE_MEDIA_PART_SIZE,total_size:1,sha256_parts:[a]}};
  const shuffled={content_manifest:{sha256_parts:[a],total_size:1,part_size:LIFECYCLE_MEDIA_PART_SIZE,version:1},kind:'submission'};
  assert.equal(canonicalLifecycleJson(body),canonicalLifecycleJson(shuffled));
  assert.equal(await lifecycleRequestFingerprint(body),await lifecycleRequestFingerprint(shuffled));
  assert.notEqual(await lifecycleRequestFingerprint(body),await lifecycleRequestFingerprint({...body,content_manifest:{...body.content_manifest,sha256_parts:[b]}}));
});
test('durable media references reject local browser jobs and missing attachment tokens',()=>{
  assert.equal(validateSavedMediaReference({asset_id:'asset'}).asset_id,'asset');
  assert.equal(validateSavedMediaReference({workflow_id:'w',workflow_generation:1,attachment_token:'t'}).workflow_id,'w');
  for(const ref of [{job_id:'local'},{asset_id:'a',workflow_id:'w'},{workflow_id:'w',workflow_generation:1},
    {asset_id:'a',job_id:'local'},{workflow_id:'w',workflow_generation:0,attachment_token:'t'}])
    assert.throws(()=>validateSavedMediaReference(ref),{code:LIFECYCLE_ERRORS.MEDIA_REFERENCE_INVALID});
});
test('accepted pending final Submit is non-playable',()=>{
  const result=projectSubmissionIntent({id:'i',assignment_id:'a',student_id:'s',source:'manual',status:'pending_media'});
  assert.equal(result.playable,false);
  assert.equal(result.label,'Submitted · video synchronizing');
});

test('browser entry point preserves every shared contract export and error identity', () => {
  assert.deepEqual(Object.keys(browserContracts), Object.keys(sharedContracts));
  for (const key of Object.keys(sharedContracts)) assert.equal(browserContracts[key], sharedContracts[key]);
  assert.throws(() => browserContracts.validateLifecycleMutation({}), sharedContracts.LifecycleContractError);
});
