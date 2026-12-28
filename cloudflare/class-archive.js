// On-demand export acquisition, separate from ordinary Studio synchronization.
import {STUDENT_ARCHIVE_DEFERRED_REASON} from '../shared/classes-data/class-archive-projection.js';
import {computeArchiveMediaDigest,validateArchiveAssetIds,MAX_ARCHIVE_MEDIA_BYTES} from '../shared/classes-data/class-archive-integrity.js';
import {ATTACHMENT_MAX_BYTES,isAttachmentId} from '../shared/classes-data/rich-text-attachment.js';
import {DIGEST_ALG} from '../shared/media-fingerprint.js';
import {visibleAsset} from './lms.js';
import {authorizedAttachment} from './rich-text-attachments.js';

const fail=(status,code,message)=>Object.assign(Error(message),{status,code});
const validId=v=>typeof v==='string'&&v.length>0&&v.length<=128;

// Student class archive export is deferred for the canonical Studio record model.
// Integration point: Phase 2 will re-enable manifest assembly from canonical
// Comment and Annotation blobs.
export async function loadClassArchiveManifest(_database,_ownerId,_classId,_options={}){
  void _database;void _ownerId;void _classId;void _options;
  throw fail(503,'ARCHIVE_DEFERRED',STUDENT_ARCHIVE_DEFERRED_REASON);
}

const hex64=/^[a-f0-9]{64}$/;
const AUTHORIZE_CONCURRENCY=8;

// Resolve server-authoritative fingerprint and size for every logical asset in
// manifest.asset_ids using the same live authorization predicates as media routes.
export async function resolveArchiveMediaDescriptors(env,user,assetIds,{resolveAsset=visibleAsset,resolveAttachment=authorizedAttachment}={}){
  validateArchiveAssetIds(assetIds);
  if(!user?.id||!validId(String(user.id)))throw fail(400,'INVALID_REQUEST','Invalid account.');
  const descriptors=new Array(assetIds.length);
  for(let start=0;start<assetIds.length;start+=AUTHORIZE_CONCURRENCY){
    const slice=assetIds.slice(start,start+AUTHORIZE_CONCURRENCY);
    const resolved=await Promise.all(slice.map(async id=>{
      const attachment=isAttachmentId(id);
      const record=attachment
        ? await resolveAttachment(env,user,id,{allowExpired:true})
        : await resolveAsset(env,user,id,{allowExpired:true});
      if(!record)throw fail(403,'ARCHIVE_MEDIA_FORBIDDEN','Archive media is no longer authorized for this account.');
      const maxBytes=attachment?ATTACHMENT_MAX_BYTES:MAX_ARCHIVE_MEDIA_BYTES;
      if(record.digestAlg!==DIGEST_ALG||typeof record.digest!=='string'||!hex64.test(record.digest)||
        !Number.isSafeInteger(record.size)||record.size<1||record.size>maxBytes){
        throw fail(409,'ARCHIVE_MEDIA_UNAVAILABLE','Archive media integrity metadata is unavailable.');
      }
      return {id,digestAlg:DIGEST_ALG,digest:record.digest,size:record.size};
    }));
    for(let i=0;i<resolved.length;i++)descriptors[start+i]=resolved[i];
  }
  return descriptors;
}

export async function verifyArchiveFinalizeMedia(env,user,assetIds,clientMediaDigest,resolvers={}){
  if(typeof clientMediaDigest!=='string'||!hex64.test(clientMediaDigest)){
    throw fail(400,'INVALID_ARCHIVE','Invalid archive media integrity digest.');
  }
  const descriptors=await resolveArchiveMediaDescriptors(env,user,assetIds,resolvers);
  const serverMediaDigest=await computeArchiveMediaDigest(assetIds,descriptors);
  if(clientMediaDigest!==serverMediaDigest){
    throw fail(409,'ARCHIVE_MEDIA_MISMATCH','Archive media did not match current authorized files. Start the export again.');
  }
  return serverMediaDigest;
}
