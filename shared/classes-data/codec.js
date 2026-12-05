import {
  MAX_RAW_CHUNK_BYTES,MAX_GZIP_CHUNK_BYTES,MAX_PAGE_REFERENCES,ContractError,
  fail,id,integer,sha256,hashJson,logicalDescriptor,validateChunkDescriptor,
  validateDocumentDescriptor,validateRootDescriptor,validateDescriptorPage
} from './contracts.js';

// Incremental SHA-256 for streams. WebCrypto's one-shot digest is used for
// individual bounded chunks; this accumulator never buffers the document.
const K=Uint32Array.from([
  0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
  0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
  0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
  0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
  0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
  0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
  0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
  0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
]);
const rot=(x,n)=>(x>>>n)|(x<<(32-n));
export class StreamingSha256 {
  constructor(){
    this.h=Uint32Array.from([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]);
    this.w=new Uint32Array(64);this.buffer=new Uint8Array(64);this.used=0;this.length=0;this.finished=false;
  }
  block(bytes,offset){
    const w=this.w;
    for(let i=0;i<16;i++){const j=offset+i*4;w[i]=(bytes[j]<<24)|(bytes[j+1]<<16)|(bytes[j+2]<<8)|bytes[j+3];}
    for(let i=16;i<64;i++){
      const a=w[i-15],b=w[i-2];
      w[i]=(w[i-16]+(rot(a,7)^rot(a,18)^(a>>>3))+w[i-7]+(rot(b,17)^rot(b,19)^(b>>>10)))>>>0;
    }
    let [a,b,c,d,e,f,g,h]=this.h;
    for(let i=0;i<64;i++){
      const t1=(h+(rot(e,6)^rot(e,11)^rot(e,25))+((e&f)^(~e&g))+K[i]+w[i])>>>0;
      const t2=((rot(a,2)^rot(a,13)^rot(a,22))+((a&b)^(a&c)^(b&c)))>>>0;
      h=g;g=f;f=e;e=(d+t1)>>>0;d=c;c=b;b=a;a=(t1+t2)>>>0;
    }
    const next=[a,b,c,d,e,f,g,h];for(let i=0;i<8;i++)this.h[i]=(this.h[i]+next[i])>>>0;
  }
  update(bytes){
    if(this.finished) throw new Error('Digest already finalized');
    if(!(bytes instanceof Uint8Array)) fail('Expected raw bytes');
    this.length+=bytes.length;integer(this.length,'digest length');
    let pos=0;
    if(this.used){const n=Math.min(64-this.used,bytes.length);this.buffer.set(bytes.subarray(0,n),this.used);this.used+=n;pos=n;
      if(this.used===64){this.block(this.buffer,0);this.used=0;}}
    for(;pos+64<=bytes.length;pos+=64)this.block(bytes,pos);
    if(pos<bytes.length){this.buffer.set(bytes.subarray(pos),0);this.used=bytes.length-pos;}
    return this;
  }
  hex(){
    if(this.finished)throw new Error('Digest already finalized');this.finished=true;
    const tail=new Uint8Array(this.used<56?64:128);
    tail.set(this.buffer.subarray(0,this.used));tail[this.used]=128;
    new DataView(tail.buffer).setBigUint64(tail.length-8,BigInt(this.length)*8n);
    for(let p=0;p<tail.length;p+=64)this.block(tail,p);
    return Array.from(this.h,n=>n.toString(16).padStart(8,'0')).join('');
  }
}
const byteStream=bytes=>new ReadableStream({start(c){c.enqueue(bytes);c.close();}});
async function collectBounded(stream,limit,code){
  const reader=stream.getReader(),parts=[];let size=0;
  try{
    while(true){const {done,value}=await reader.read();if(done)break;
      size+=value.byteLength;if(size>limit){await reader.cancel();fail('Byte limit exceeded',code);}
      parts.push(value);}
  }finally{reader.releaseLock();}
  const out=new Uint8Array(size);let at=0;
  for(const p of parts){out.set(p,at);at+=p.length;}return out;
}
export async function compressChunk(raw){
  if(!(raw instanceof Uint8Array)||!raw.length||raw.length>MAX_RAW_CHUNK_BYTES)fail('Raw chunk outside bounds','CHUNK_TOO_LARGE');
  return collectBounded(byteStream(raw).pipeThrough(new CompressionStream('gzip')),MAX_GZIP_CHUNK_BYTES-1,'CHUNK_TOO_LARGE');
}
export async function verifyChunk(descriptor,gzip){
  validateChunkDescriptor(descriptor);
  if(!(gzip instanceof Uint8Array))fail('Expected compressed bytes');
  if(gzip.length>=MAX_GZIP_CHUNK_BYTES)fail('Compressed chunk exceeds limit','CHUNK_TOO_LARGE');
  if(gzip.length!==descriptor.gzip_bytes)fail('Compressed length mismatch');
  let raw;
  try{raw=await collectBounded(byteStream(gzip).pipeThrough(new DecompressionStream('gzip')),descriptor.raw_bytes,'INVALID_DOCUMENT');}
  catch(e){if(e instanceof ContractError)throw e;fail('Corrupt or truncated gzip');}
  if(raw.length!==descriptor.raw_bytes||await sha256(raw)!==descriptor.raw_sha256)fail('Raw chunk mismatch');
  return raw;
}
export function createMemorySpool(){
  const chunks=new Map();
  return {async put(ordinal,bytes){chunks.set(ordinal,bytes.slice());},
    async get(ordinal){if(!chunks.has(ordinal))fail('Missing spooled chunk');return chunks.get(ordinal).slice();}};
}
// Input: an async iterable of Uint8Array (or one Uint8Array).
// The caller may inject an external spool to avoid retaining gzip bytes in RAM.
// Output descriptor is complete before its replayable async chunk stream is read.
export async function encodeDocument(source,{teacher_id,doc_id,kind,chunkBytes=MAX_RAW_CHUNK_BYTES,spool=createMemorySpool()}){
  id(teacher_id);id(doc_id);integer(chunkBytes,'chunk size',1,MAX_RAW_CHUNK_BYTES);
  const descriptors=[],hash=new StreamingSha256();let total=0,used=0;
  let buffer=new Uint8Array(chunkBytes);
  async function flush(){
    if(!used)return;
    const raw=buffer.subarray(0,used),raw_sha256=await sha256(raw),gzip=await compressChunk(raw);
    const chunk={ordinal:descriptors.length,chunk_id:teacher_id+':'+raw_sha256,raw_bytes:used,gzip_bytes:gzip.length,raw_sha256};
    validateChunkDescriptor(chunk);await spool.put(chunk.ordinal,gzip);descriptors.push(chunk);used=0;
  }
  for await(const input of (source instanceof Uint8Array?[source]:source)){
    if(!(input instanceof Uint8Array))fail('Expected raw byte stream');
    hash.update(input);total+=input.length;integer(total,'document length');
    for(let pos=0;pos<input.length;){
      const n=Math.min(chunkBytes-used,input.length-pos);
      buffer.set(input.subarray(pos,pos+n),used);used+=n;pos+=n;
      if(used===chunkBytes)await flush();
    }
  }
  await flush();
  const descriptor=validateDocumentDescriptor({doc_id,kind,raw_bytes:total,raw_sha256:hash.hex(),chunks:descriptors});
  return {descriptor,chunks:{async *[Symbol.asyncIterator](){
    for(const chunk of descriptors)yield {descriptor:{...chunk},gzip:await spool.get(chunk.ordinal)};
  }}};
}
// Read each verified raw chunk, and verify the complete document on exhaustion.
// Callers must exhaust this stream before sealing or publishing parsed records.
export async function* decodeDocument(descriptor,readChunk,{maxRawBytes=Number.MAX_SAFE_INTEGER,maxChunks=Number.MAX_SAFE_INTEGER}={}){
  validateDocumentDescriptor(descriptor);
  if(descriptor.raw_bytes>maxRawBytes||descriptor.chunks.length>maxChunks)fail('Document exceeds caller limits','CHUNK_TOO_LARGE');
  const hash=new StreamingSha256();
  for(const chunk of descriptor.chunks){
    const raw=await verifyChunk(chunk,await readChunk(chunk));hash.update(raw);yield raw;
  }
  if(hash.hex()!==descriptor.raw_sha256)fail('Document hash mismatch');
}
export async function* decodeUtf8(rawStream){
  const decoder=new TextDecoder('utf-8',{fatal:true});
  try{
    for await(const bytes of rawStream){const text=decoder.decode(bytes,{stream:true});if(text)yield text;}
    const tail=decoder.decode();if(tail)yield tail;
  }catch(e){if(e instanceof ContractError)throw e;fail('Invalid UTF-8 or document stream');}
}
export async function readUtf8(rawStream){
  const pieces=[];for await(const text of decodeUtf8(rawStream))pieces.push(text);return pieces.join('');
}
// Pages are linked backwards by content digest so a small root can address
// arbitrarily many pages. Page hashes bind logical metadata, not gzip lengths.
export async function splitDescriptor(descriptor,generation_id){
  validateDocumentDescriptor(descriptor);id(generation_id);
  const pages=[];let next=null;
  for(let offset=Math.floor((descriptor.chunks.length-1)/MAX_PAGE_REFERENCES)*MAX_PAGE_REFERENCES;offset>=0;offset-=MAX_PAGE_REFERENCES){
    const page=validateDescriptorPage({doc_id:descriptor.doc_id,generation_id,raw_sha256:descriptor.raw_sha256,
      chunks:descriptor.chunks.slice(offset,offset+MAX_PAGE_REFERENCES),next});
    const raw_sha256=await hashJson(logicalDescriptor(page));
    const ref={page_id:'page:'+raw_sha256,ordinal:offset/MAX_PAGE_REFERENCES,raw_sha256};
    pages.unshift({ref,page});next=ref;
  }
  const {chunks,...base}=descriptor;
  return {root:validateRootDescriptor({...base,generation_id,pages:next?[next]:[]}),pages};
}
export async function joinDescriptor(root,readPage,{maxPages=Number.MAX_SAFE_INTEGER,maxChunks=Number.MAX_SAFE_INTEGER}={}){
  validateRootDescriptor(root);
  const chunks=[];let seen=0;
  // Version 1 uses a linked chain with a single starting reference.
  if(root.pages.length>1)fail('Expected single descriptor chain');
  let ref=root.pages[0]??null;
  while(ref){
    if(seen>=maxPages||ref.ordinal!==seen++)fail('Invalid descriptor continuation');
    const p=validateDescriptorPage(await readPage(ref));
    if(p.doc_id!==root.doc_id||p.generation_id!==root.generation_id||p.raw_sha256!==root.raw_sha256||
      await hashJson(logicalDescriptor(p))!==ref.raw_sha256)fail('Descriptor page mismatch');
    if(!p.chunks.length||chunks.length+p.chunks.length>maxChunks)fail('Invalid page length');
    for(const c of p.chunks){if(c.ordinal!==chunks.length)fail('Invalid chunk ordinal');chunks.push(c);}
    ref=p.next;
  }
  const {generation_id,pages,...base}=root;
  return validateDocumentDescriptor({...base,chunks});
}
export function pageReferences(values){
  const pages=[];for(let i=0;i<values.length;i+=MAX_PAGE_REFERENCES)pages.push(values.slice(i,i+MAX_PAGE_REFERENCES));return pages;
}
