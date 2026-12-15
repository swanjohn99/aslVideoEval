// Staging operating envelope; parts are slices of a single gzip stream.
export const MAX_PART_SIZE=1_800_000;
export const MAX_COMPRESSED_WORKSPACE_BYTES=3_600_000;
export const MAX_JSON_WORKSPACE_BYTES=16_000_000;
/** @param {ReadableStream<Uint8Array> | null} stream @param {number} limit @returns {Promise<Uint8Array<ArrayBuffer>>} */
export async function readBounded(stream,limit){
  if(!stream)throw Error('Missing body');
  const reader=stream.getReader(),chunks=[];let size=0;
  try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;
    if(size>limit){await reader.cancel();throw Object.assign(Error('Workspace exceeds the staging size limit'),{code:'CHUNK_TOO_LARGE'});}
    chunks.push(value);
  }}finally{reader.releaseLock();}
  const result=new Uint8Array(size);let at=0;for(const chunk of chunks){result.set(chunk,at);at+=chunk.length;}return result;
}
