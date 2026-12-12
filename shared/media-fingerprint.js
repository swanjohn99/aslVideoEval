// Shared by browser workers, Cloudflare Workers and Node. No Node-only imports.
export const DIGEST_ALG = 'sha256-chunks-10m-v1';
export const CHUNK_BYTES = 10485760;
export async function hashChunk(bytes) {
  if (!(bytes instanceof ArrayBuffer) && !ArrayBuffer.isView(bytes))
    throw new TypeError('Expected bytes');
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
}
export async function computeContentFingerprint({totalBytes, partHashes} = {}) {
  if (!Number.isSafeInteger(totalBytes) || totalBytes <= 0 ||
      !Array.isArray(partHashes) || partHashes.length !== Math.ceil(totalBytes / CHUNK_BYTES))
    throw new TypeError('Invalid fingerprint manifest size or part count');
  for (const part of partHashes) {
    if (typeof part !== 'string' || part.length !== 64 || !/^[0-9a-f]{64}$/.test(part))
      throw new TypeError('Invalid SHA-256 part digest');
  }
  return hashChunk(new TextEncoder().encode(
    [DIGEST_ALG, CHUNK_BYTES, totalBytes, partHashes.length, ...partHashes].join('\n') + '\n'
  ));
}
