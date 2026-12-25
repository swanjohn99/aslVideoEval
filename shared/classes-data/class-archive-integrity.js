// Shared by browser and Worker runtimes. No Node-only imports.
// Computes a canonical SHA-256 digest binding every logical asset ID in
// manifest.asset_ids to its authoritative content fingerprint and byte size.
import {DIGEST_ALG,hashChunk} from '../media-fingerprint.js';
import {ATTACHMENT_MAX_BYTES,isAttachmentId} from './rich-text-attachment.js';

export const MAX_ARCHIVE_ASSETS=10000;
export const MAX_ARCHIVE_MEDIA_BYTES=2*1024*1024*1024;

const encoder=new TextEncoder();
const hex64=/^[a-f0-9]{64}$/;
const invalidIdChars=/[\t\r\n\0]/;
const fail=(status,code,message)=>Object.assign(Error(message),{status,code});

export function validateArchiveAssetIds(assetIds){
  if(!Array.isArray(assetIds)||assetIds.length>MAX_ARCHIVE_ASSETS){
    throw fail(400,'INVALID_ARCHIVE','Invalid archive asset list.');
  }
  for(let i=0;i<assetIds.length;i++){
    const id=assetIds[i];
    if(typeof id!=='string'||!id||id.length>128||invalidIdChars.test(id)||(i>0&&id<=assetIds[i-1])){
      throw fail(400,'INVALID_ARCHIVE','Invalid archive asset list.');
    }
  }
  return assetIds;
}

export async function computeArchiveMediaDigest(assetIds,descriptors){
  validateArchiveAssetIds(assetIds);
  if(!Array.isArray(descriptors)||descriptors.length!==assetIds.length){
    throw fail(400,'INVALID_ARCHIVE','Archive media descriptors do not match manifest assets.');
  }
  const lines=['clipresponse-archive-media-v1',String(assetIds.length)];
  for(let i=0;i<assetIds.length;i++){
    const expectedId=assetIds[i];
    const item=descriptors[i];
    const maxBytes=isAttachmentId(expectedId)?ATTACHMENT_MAX_BYTES:MAX_ARCHIVE_MEDIA_BYTES;
    if(!item||typeof item!=='object'||item.id!==expectedId||
      (item.digestAlg!==undefined&&item.digestAlg!==DIGEST_ALG)||
      typeof item.digest!=='string'||!hex64.test(item.digest)||
      !Number.isSafeInteger(item.size)||item.size<1||item.size>maxBytes){
      throw fail(400,'INVALID_ARCHIVE','Invalid archive media descriptor: '+expectedId);
    }
    lines.push(`${expectedId}\t${DIGEST_ALG}\t${item.digest}\t${item.size}`);
  }
  return hashChunk(encoder.encode(lines.join('\n')+'\n'));
}
