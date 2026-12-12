import {CHUNK_BYTES, DIGEST_ALG, hashChunk, computeContentFingerprint} from '../shared/media-fingerprint.js';

// This module accepts server-verified part acknowledgements only. The browser's
// frozen manifest is a comparison target, never a source of trusted hashes.
export async function fingerprintVerifiedParts(totalBytes, parts, manifest) {
  if (!Number.isSafeInteger(totalBytes) || totalBytes <= 0 ||
      manifest?.version !== 1 || manifest.part_size !== CHUNK_BYTES ||
      manifest.total_size !== totalBytes ||
      !Array.isArray(manifest.sha256_parts) || !Array.isArray(parts) ||
      parts.length !== Math.ceil(totalBytes / CHUNK_BYTES) ||
      parts.length !== manifest.sha256_parts.length)
    throw new TypeError('Invalid verified upload manifest');
  const partHashes = parts.map((part, index) => {
    const expected = Math.min(CHUNK_BYTES, totalBytes - index * CHUNK_BYTES);
    if (part.part_number !== index + 1 || part.size !== expected ||
        typeof part.etag !== 'string' || !part.etag ||
        !Number.isSafeInteger(part.verified_at) || part.verified_at <= 0 ||
        part.verified_sha256 !== manifest.sha256_parts[index])
      throw new TypeError('Upload parts do not match the verified manifest');
    return part.verified_sha256;
  });
  return {digestAlg:DIGEST_ALG,
    digest:await computeContentFingerprint({totalBytes,partHashes}),size:totalBytes};
}

// Single-PUT transport is not a single hash chunk when a file exceeds 10 MiB.
// Return a Blob of the verified bytes for immutable R2 storage; hash using one
// fixed-size work buffer regardless of how the incoming stream is segmented.
export async function readVerifiedAttachment(body, size, maxBytes) {
  if (!Number.isSafeInteger(size) || size < 1 || size > maxBytes || !body)
    throw new TypeError('Invalid attachment size or body');
  const reader = body.getReader();
  const chunks = [], partHashes = [];
  let total = 0, used = 0;
  const work = new Uint8Array(Math.min(CHUNK_BYTES,size));
  try {
    while (true) {
      const {done,value} = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array) || total + value.byteLength > size)
        throw new TypeError('Attachment length does not match');
      chunks.push(value);
      total += value.byteLength;
      for (let offset = 0; offset < value.byteLength;) {
        const count = Math.min(work.length-used,value.byteLength-offset);
        work.set(value.subarray(offset,offset+count),used);
        used += count;
        offset += count;
        if (used === work.length) {
          partHashes.push(await hashChunk(work));
          used = 0;
        }
      }
    }
    if (total !== size) throw new TypeError('Attachment length does not match');
    if (used) partHashes.push(await hashChunk(work.subarray(0,used)));
    const digest = await computeContentFingerprint({totalBytes:total,partHashes});
    return {blob:new Blob(chunks),digestAlg:DIGEST_ALG,digest,size:total};
  } catch (error) {
    await reader.cancel().catch(()=>{});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

// The caller reserves a unique generation key and sets uploadId in R2 custom
// metadata at multipart initialization. It must freeze the verified snapshot
// and prevent replacement/cleanup while completing that session.
export async function completeVerifiedMultipart(bucket, upload, parts, manifest) {
  const fingerprint = await fingerprintVerifiedParts(upload.size,parts,manifest);
  const exact = object => object?.key === upload.object_key &&
    object.size === fingerprint.size && object.customMetadata?.uploadId === upload.id;
  let object;
  try {
    object = await bucket.resumeMultipartUpload(upload.object_key,upload.multipart_id)
      .complete(parts.map(p=>({partNumber:p.part_number,etag:p.etag})));
  } catch (error) {
    // R2 may already have completed successfully before D1 failed or a
    // concurrent retry completed the same generation. HEAD only that key.
    object = await bucket.head(upload.object_key);
    if (!exact(object)) throw error;
  }
  if (!exact(object)) throw new Error('Completed generation identity or size mismatch');
  return fingerprint;
}
