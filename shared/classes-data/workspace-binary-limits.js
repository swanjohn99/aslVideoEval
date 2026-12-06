// Initial staging-only operating envelope. These are not Cloudflare guarantees.
export const MAX_PART_SIZE=1_800_000;
export const MAX_COMPRESSED_WORKSPACE_BYTES=3_600_000;
export const MAX_JSON_WORKSPACE_BYTES=16_000_000;
export const workspaceSizeError=()=>Object.assign(new Error('Workspace exceeds the experimental size limit.'),{code:'CHUNK_TOO_LARGE'});
export async function workspaceChecksum(bytes){
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
}
export async function readBounded(stream,limit){
  if(!stream)throw new Error('Missing body');
  const reader=stream.getReader(),parts=[];let size=0;
  try{
    for(;;){
      const {done,value}=await reader.read();if(done)break;
      size+=value.byteLength;
      if(size>limit){await reader.cancel();throw workspaceSizeError();}
      parts.push(value);
    }
  }finally{reader.releaseLock();}
  const bytes=new Uint8Array(size);let offset=0;
  for(const part of parts){bytes.set(part,offset);offset+=part.byteLength;}
  return bytes;
}
