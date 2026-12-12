import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {CHUNK_BYTES,DIGEST_ALG,hashChunk,computeContentFingerprint} from '../../../shared/media-fingerprint.js';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
for(const totalBytes of [1,10485760,10485761,41943040]){
  test('canonical content fingerprint for '+totalBytes+' bytes',async()=>{
    const partHashes=[];
    for(let offset=0;offset<totalBytes;offset+=CHUNK_BYTES){
      const bytes=new Uint8Array(Math.min(CHUNK_BYTES,totalBytes-offset)).fill(offset/CHUNK_BYTES+1);
      const digest=await hashChunk(bytes);
      assert.equal(digest,sha(bytes));
      partHashes.push(digest);
    }
    const manifest=[DIGEST_ALG,10485760,totalBytes,partHashes.length,...partHashes].join('\n')+'\n';
    assert.equal(await computeContentFingerprint({totalBytes,partHashes}),sha(manifest));
  });
}
test('reject invalid manifests including sparse and uppercase arrays',async()=>{
  const part='a'.repeat(64);
  for(const input of [{totalBytes:0,partHashes:[]},{totalBytes:1.5,partHashes:[part]},
    {totalBytes:1,partHashes:[]},{totalBytes:1,partHashes:['A'.repeat(64)]},
    {totalBytes:1,partHashes:Array(1)},{totalBytes:CHUNK_BYTES+1,partHashes:[part]},
    {totalBytes:1,partHashes:[part+'\n']},{totalBytes:1,partHashes:[null]}]){
    await assert.rejects(computeContentFingerprint(input),TypeError);
  }
});
