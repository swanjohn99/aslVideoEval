import test from 'node:test';
import assert from 'node:assert/strict';
import {projectClassArchive} from '../shared/classes-data/class-archive-projection.js';
import {computeArchiveMediaDigest,validateArchiveAssetIds} from '../shared/classes-data/class-archive-integrity.js';
import {deriveArchiveAccountKey,signArchiveManifest,verifyArchiveManifest,sealArchiveCompletion,verifyArchiveCompletion} from '../cloudflare/class-archive-signing.js';
import {resolveArchiveMediaDescriptors,verifyArchiveFinalizeMedia} from '../cloudflare/class-archive.js';
import {importArchiveKey,writeClassArchive,inspectClassArchive,readArchiveMedia} from '../web/class-archive-format.js';
import {DIGEST_ALG,hashChunk,computeContentFingerprint} from '../shared/media-fingerprint.js';

const ownerId='student-a';
const secret='test-only-secret-not-for-deployment-1234567890';
const course={id:'class-a',title:'ASL 101',publication_state:'published',units:[]};
const docId='attachment:11111111-1111-1111-1111-111111111111';
const bigDocId='attachment:22222222-2222-2222-2222-222222222222';
const encode=s=>new TextEncoder().encode(s);

async function digestOf(bytes){
  return computeContentFingerprint({totalBytes:bytes.length,partHashes:[await hashChunk(bytes)]});
}

async function exportArchive({blobs,key,envelope,finalize}){
  const digests=new Map();
  for(const [id,bytes] of blobs)digests.set(id,await digestOf(bytes));
  const parts=[];
  await writeClassArchive({
    key,envelope,ownerId,
    sink:{write:async chunk=>parts.push(new Blob([chunk]))},
    authorize:async id=>({allowed:true,asset_id:id,size:blobs.get(id).length,digest:digests.get(id),digestAlg:DIGEST_ALG,mime:id.startsWith('attachment:')?'application/octet-stream':'video/mp4'}),
    loadBlob:async id=>new Blob([blobs.get(id)]),
    finalize
  });
  return {file:new Blob(parts),digests};
}

test('adversarial: valid account key with substituted media and recomputed descriptor/AEAD records is rejected on import (#359)',async()=>{
  const manifest={...projectClassArchive({course,ownerId,revision:1}),asset_ids:['a',docId]};
  const envelope=await signArchiveManifest(secret,manifest);
  const key=await importArchiveKey(await deriveArchiveAccountKey(secret,ownerId));
  const origA=encode('authentic video bytes');
  const origDoc=encode('authentic pdf bytes');
  let issuedSeal;
  const {file:legitFile}=await exportArchive({
    blobs:new Map([['a',origA],[docId,origDoc]]),
    key,envelope,
    finalize:async(e,mediaDigest)=>{
      issuedSeal=await sealArchiveCompletion(secret,e.signature,mediaDigest);
      return issuedSeal;
    }
  });

  // Legitimate archive verifies and reads offline.
  const verify=async(e,seal,mediaDigest)=>{
    await verifyArchiveManifest(secret,ownerId,e.payload,e.signature);
    await verifyArchiveCompletion(secret,e.signature,seal,mediaDigest);
  };
  const legit=await inspectClassArchive({file:legitFile,key,ownerId,verify});
  assert.equal(await (await readArchiveMedia(legitFile,key,legit.media[0])).text(),'authentic video bytes');
  assert.equal(await (await readArchiveMedia(legitFile,key,legit.media[1])).text(),'authentic pdf bytes');

  // Attacker holds the real account key, real signed envelope, and real completion seal,
  // substitutes bytes for 'a', recomputes descriptors & AEAD records, and reuses the seal.
  const forgedA=encode('substituted malicious video bytes!');
  const {file:forgedFile}=await exportArchive({
    blobs:new Map([['a',forgedA],[docId,origDoc]]),
    key,envelope,
    finalize:async()=>issuedSeal
  });
  await assert.rejects(inspectClassArchive({file:forgedFile,key,ownerId,verify}),/completion could not be verified/);
});

test('adversarial: forged duplicate alias is rejected while legitimate duplicate aliases succeed (#359)',async()=>{
  const manifest={...projectClassArchive({course,ownerId,revision:1}),asset_ids:['a','b']};
  const envelope=await signArchiveManifest(secret,manifest);
  const key=await importArchiveKey(await deriveArchiveAccountKey(secret,ownerId));
  const bytesA=encode('video A bytes');
  const bytesB=encode('video B bytes (different)');
  let issuedSeal;
  await exportArchive({
    blobs:new Map([['a',bytesA],['b',bytesB]]),
    key,envelope,
    finalize:async(e,mediaDigest)=>{
      issuedSeal=await sealArchiveCompletion(secret,e.signature,mediaDigest);
      return issuedSeal;
    }
  });

  // Attacker re-packages archive making 'b' a duplicate alias of 'a' with the same seal.
  const {file:forgedAliasFile}=await exportArchive({
    blobs:new Map([['a',bytesA],['b',bytesA]]),
    key,envelope,
    finalize:async()=>issuedSeal
  });
  const verify=async(e,seal,mediaDigest)=>{
    await verifyArchiveManifest(secret,ownerId,e.payload,e.signature);
    await verifyArchiveCompletion(secret,e.signature,seal,mediaDigest);
  };
  await assert.rejects(inspectClassArchive({file:forgedAliasFile,key,ownerId,verify}),/completion could not be verified/);
});

test('adversarial: missing, extra, unsorted, and duplicate asset IDs are rejected (#359)',async()=>{
  const d=await digestOf(encode('clip'));
  assert.throws(()=>validateArchiveAssetIds('not-array'),/Invalid archive asset list/);
  assert.throws(()=>validateArchiveAssetIds(['a','a']),/Invalid archive asset list/);
  assert.throws(()=>validateArchiveAssetIds(['b','a']),/Invalid archive asset list/);
  assert.throws(()=>validateArchiveAssetIds(['bad\tid']),/Invalid archive asset list/);

  // Missing descriptor
  await assert.rejects(computeArchiveMediaDigest(['a','b'],[{id:'a',digest:d,size:4}]),/do not match/);
  // Extra descriptor
  await assert.rejects(computeArchiveMediaDigest(['a'],[{id:'a',digest:d,size:4},{id:'b',digest:d,size:4}]),/do not match/);
  // Wrong ID / duplicate ID in descriptors
  await assert.rejects(computeArchiveMediaDigest(['a','b'],[{id:'a',digest:d,size:4},{id:'a',digest:d,size:4}]),/Invalid archive media descriptor/);
  // Invalid digestAlg, digest, size, and attachment size bound
  await assert.rejects(computeArchiveMediaDigest(['a'],[{id:'a',digestAlg:'sha1',digest:d,size:4}]),/Invalid archive media descriptor/);
  await assert.rejects(computeArchiveMediaDigest(['a'],[{id:'a',digest:'not-hex',size:4}]),/Invalid archive media descriptor/);
  await assert.rejects(computeArchiveMediaDigest(['a'],[{id:'a',digest:d,size:0}]),/Invalid archive media descriptor/);
  await assert.rejects(computeArchiveMediaDigest([bigDocId],[{id:bigDocId,digest:d,size:50*1024*1024+1}]),/Invalid archive media descriptor/);
});

test('adversarial: finalization enforces per-asset authorization, exact coverage, and digest match while preserving post-revocation verification (#359)',async()=>{
  const bytesA=encode('authorized video');
  const bytesDoc=encode('authorized attachment');
  const digestA=await digestOf(bytesA);
  const digestDoc=await digestOf(bytesDoc);
  const assetIds=['a',docId];
  const goodDigest=await computeArchiveMediaDigest(assetIds,[
    {id:'a',digestAlg:DIGEST_ALG,digest:digestA,size:bytesA.length},
    {id:docId,digestAlg:DIGEST_ALG,digest:digestDoc,size:bytesDoc.length}
  ]);

  let revoked=false;
  const resolvers={
    resolveAsset:async(_env,_user,id)=>revoked||id!=='a'?null:{id,digestAlg:DIGEST_ALG,digest:digestA,size:bytesA.length},
    resolveAttachment:async(_env,_user,id)=>revoked||id!==docId?null:{id,digestAlg:DIGEST_ALG,digest:digestDoc,size:bytesDoc.length}
  };

  // Authorized finalization succeeds and matches server-authoritative digest.
  const descriptors=await resolveArchiveMediaDescriptors({}, {id:ownerId}, assetIds, resolvers);
  assert.equal(descriptors.length,2);
  const serverDigest=await verifyArchiveFinalizeMedia({}, {id:ownerId}, assetIds, goodDigest, resolvers);
  assert.equal(serverDigest,goodDigest);

  // Seal issued before revocation.
  const manifest={...projectClassArchive({course,ownerId,revision:1}),asset_ids:assetIds};
  const envelope=await signArchiveManifest(secret,manifest);
  const completion=await sealArchiveCompletion(secret,envelope.signature,serverDigest);

  // Client submits substituted media digest -> 409 mismatch.
  await assert.rejects(
    verifyArchiveFinalizeMedia({}, {id:ownerId}, assetIds, 'f'.repeat(64), resolvers),
    err=>err.status===409&&err.code==='ARCHIVE_MEDIA_MISMATCH'
  );
  // Missing/invalid client digest or invalid user -> 400.
  await assert.rejects(
    verifyArchiveFinalizeMedia({}, {id:ownerId}, assetIds, null, resolvers),
    err=>err.status===400&&err.code==='INVALID_ARCHIVE'
  );
  await assert.rejects(
    resolveArchiveMediaDescriptors({}, null, assetIds, resolvers),
    err=>err.status===400&&err.code==='INVALID_REQUEST'
  );
  // Corrupt/missing server metadata -> 409 unavailable.
  await assert.rejects(
    resolveArchiveMediaDescriptors({}, {id:ownerId}, ['a'], {
      resolveAsset:async()=>({id:'a',digestAlg:DIGEST_ALG,digest:null,size:10})
    }),
    err=>err.status===409&&err.code==='ARCHIVE_MEDIA_UNAVAILABLE'
  );

  // Revoke permission -> finalization fails with 403 forbidden.
  revoked=true;
  await assert.rejects(
    verifyArchiveFinalizeMedia({}, {id:ownerId}, assetIds, goodDigest, resolvers),
    err=>err.status===403&&err.code==='ARCHIVE_MEDIA_FORBIDDEN'
  );

  // Already-completed archive remains verifiable without live media authorization.
  await verifyArchiveCompletion(secret,envelope.signature,completion,goodDigest);
});
