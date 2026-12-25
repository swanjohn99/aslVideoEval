// Encrypted, sequential class archive. No ZIP decompression, executable
// markup or live media URLs. Every record is AEAD-bound to its file and index.
// The server-signed manifest and completion seal are verified on import.
import {CHUNK_BYTES,DIGEST_ALG,hashChunk,computeContentFingerprint} from '../shared/media-fingerprint.js';
import {computeArchiveMediaDigest,validateArchiveAssetIds,MAX_ARCHIVE_MEDIA_BYTES} from '../shared/classes-data/class-archive-integrity.js';

const encoder=new TextEncoder(),decoder=new TextDecoder('utf-8',{fatal:true});
const MAGIC=encoder.encode('CLIPRESPONSE-ARCHIVE-1\n');
const HEADER_BYTES=MAGIC.length+16;
const MAX_HEADER=34_000_000,MAX_DESCRIPTOR=4096,MAX_MEDIA=MAX_ARCHIVE_MEDIA_BYTES;
const hex64=/^[a-f0-9]{64}$/;
const error=message=>Error(message);
const abort=signal=>{if(signal?.aborted)throw new DOMException('Archive operation canceled.','AbortError');};
const int=n=>{const b=new Uint8Array(4);new DataView(b.buffer).setUint32(0,n);return b;};
const concat=(a,b)=>{const out=new Uint8Array(a.length+b.length);out.set(a);out.set(b,a.length);return out;};
const json=v=>encoder.encode(JSON.stringify(v));
const parse=b=>JSON.parse(decoder.decode(b));
const fingerprintKey=d=>d.digest+':'+d.size;

export async function importArchiveKey(value){
  if(typeof value!=='string'||!hex64.test(value))throw error('Invalid archive account key.');
  return crypto.subtle.importKey('raw',Uint8Array.from(value.match(/../g),x=>parseInt(x,16)),{name:'AES-GCM'},false,['encrypt','decrypt']);
}
function readManifest(envelope,ownerId){
  if(typeof envelope?.payload!=='string'||typeof envelope.signature!=='string'||!hex64.test(envelope.signature))throw error('Invalid archive manifest.');
  const manifest=JSON.parse(envelope.payload);
  if(manifest?.format!=='clipresponse-class-archive-manifest'||manifest.version!==1||
    !manifest.course?.id||!Array.isArray(manifest.course.units)||!Array.isArray(manifest.responses)||!Array.isArray(manifest.threads))
    throw error('Unsupported archive manifest.');
  try{validateArchiveAssetIds(manifest.asset_ids);}catch{throw error('Unsupported archive manifest.');}
  if(manifest.owner_id!==ownerId)throw error('Sign in with the original account to open this archive.');
  return manifest;
}
function mediaDescriptor(permission,id){
  if(permission?.allowed!==true||permission.asset_id!==id||permission.digestAlg!==DIGEST_ALG||
    !hex64.test(permission.digest||'')||!Number.isSafeInteger(permission.size)||permission.size<1||permission.size>MAX_MEDIA||
    (id.startsWith('attachment:')&&permission.size>50*1024*1024))throw error('Could not verify archive media: '+id);
  const mime=id.startsWith('attachment:')?'application/octet-stream':
    (/^video\/[a-z0-9.+-]+$/i.test(permission.mime||'')?permission.mime:'video/mp4');
  return {id,size:permission.size,digest:permission.digest,mime};
}
function createWriter(sink,key,nonce){
  let sequence=0;
  return async bytes=>{
    if(sequence>=0xffffffff)throw error('Archive record limit reached.');
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const cipher=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:concat(nonce,int(sequence++))},key,bytes));
    await sink.write(int(iv.length+cipher.length));await sink.write(iv);await sink.write(cipher);
  };
}
async function header(file){
  if(!(file instanceof Blob)||file.size<HEADER_BYTES)throw error('Not a ClipResponse archive.');
  const bytes=new Uint8Array(await file.slice(0,HEADER_BYTES).arrayBuffer());
  if(!MAGIC.every((b,i)=>bytes[i]===b))throw error('Not a supported ClipResponse archive.');
  return bytes.slice(MAGIC.length);
}
function createReader(file,key,nonce,{offset=HEADER_BYTES,sequence=0}={}){
  return {
    position:()=>({offset,sequence}),
    async record(max){
      if(offset+4>file.size||sequence>=0xffffffff)throw error('Archive is incomplete.');
      const prefix=await file.slice(offset,offset+4).arrayBuffer();
      const size=new DataView(prefix).getUint32(0);offset+=4;
      if(size<28||size>max+28||offset+size>file.size)throw error('Invalid or incomplete archive record.');
      const data=new Uint8Array(await file.slice(offset,offset+size).arrayBuffer());offset+=size;
      try{return new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:data.slice(0,12),additionalData:concat(nonce,int(sequence++))},key,data.subarray(12)));}
      catch{throw error('Archive is damaged or belongs to a different account.');}
    }
  };
}

// sink is a FileSystemWritableFileStream or a bounded fallback. Obtain fresh
// logical media permission for EVERY asset, including deduplicated aliases.
export async function writeClassArchive({sink,key,envelope,ownerId,authorize,loadBlob,finalize,onProgress=()=>{},signal}){
  const manifest=readManifest(envelope,ownerId);
  const encoded=json(envelope);
  if(encoded.byteLength>MAX_HEADER)throw error('Archive manifest is too large.');
  const nonce=crypto.getRandomValues(new Uint8Array(16));
  await sink.write(concat(MAGIC,nonce));
  const write=createWriter(sink,key,nonce),seen=new Set(),media=[];
  await write(encoded);
  for(const [index,id] of manifest.asset_ids.entries()){
    abort(signal);
    onProgress({phase:'export',done:index,total:manifest.asset_ids.length});
    const descriptor=mediaDescriptor(await authorize(id),id);
    const fingerprint=fingerprintKey(descriptor),duplicate=seen.has(fingerprint);
    media.push({id:descriptor.id,digestAlg:DIGEST_ALG,digest:descriptor.digest,size:descriptor.size});
    await write(json({...descriptor,duplicate}));
    if(duplicate)continue;
    const blob=await loadBlob(id,descriptor);
    abort(signal);
    if(!(blob instanceof Blob)||blob.size!==descriptor.size)throw error('Missing or incomplete archive media: '+id);
    const partHashes=[];
    for(let offset=0;offset<blob.size;offset+=CHUNK_BYTES){
      abort(signal);
      const bytes=new Uint8Array(await blob.slice(offset,offset+CHUNK_BYTES).arrayBuffer());
      partHashes.push(await hashChunk(bytes));await write(bytes);
    }
    if(await computeContentFingerprint({totalBytes:blob.size,partHashes})!==descriptor.digest)
      throw error('Archive media fingerprint changed: '+id);
    seen.add(fingerprint);
  }
  abort(signal);
  const mediaDigest=await computeArchiveMediaDigest(manifest.asset_ids,media);
  const completion=await finalize(envelope,mediaDigest);
  if(typeof completion!=='string'||!hex64.test(completion))throw error('Export completion was not authorized.');
  abort(signal);await write(json({completion}));
  onProgress({phase:'export',done:manifest.asset_ids.length,total:manifest.asset_ids.length});
  return manifest;
}

// Read and authenticate all records before storing any archive. Index only
// authenticated offsets so playback needs to decrypt only the selected media.
export async function inspectClassArchive({file,key,ownerId,verify,onProgress=()=>{},signal}){
  const nonce=await header(file),reader=createReader(file,key,nonce);
  const envelope=parse(await reader.record(MAX_HEADER)),manifest=readManifest(envelope,ownerId);
  const media=[],seen=new Map();
  for(const [index,id] of manifest.asset_ids.entries()){
    abort(signal);onProgress({phase:'import',done:index,total:manifest.asset_ids.length});
    const raw=parse(await reader.record(MAX_DESCRIPTOR));
    const descriptor=mediaDescriptor({...raw,allowed:true,asset_id:raw?.id,digestAlg:DIGEST_ALG},id);
    const fingerprint=fingerprintKey(descriptor);
    if(typeof raw?.duplicate!=='boolean'||raw.duplicate!==seen.has(fingerprint))throw error('Invalid archive media index.');
    if(raw.duplicate){media.push({...descriptor,...seen.get(fingerprint)});continue;}
    const position=reader.position(),partHashes=[];
    for(let offset=0;offset<descriptor.size;offset+=CHUNK_BYTES){
      abort(signal);
      const expected=Math.min(CHUNK_BYTES,descriptor.size-offset);
      const bytes=await reader.record(expected);
      if(bytes.length!==expected)throw error('Archive media is incomplete.');
      partHashes.push(await hashChunk(bytes));
    }
    if(await computeContentFingerprint({totalBytes:descriptor.size,partHashes})!==descriptor.digest)
      throw error('Archive media integrity check failed.');
    seen.set(fingerprint,position);media.push({...descriptor,...position});
  }
  const trailer=parse(await reader.record(MAX_DESCRIPTOR));
  const completion=trailer?.completion;
  if(typeof completion!=='string'||!hex64.test(completion)||reader.position().offset!==file.size)throw error('Archive export was not completed.');
  abort(signal);
  const mediaDigest=await computeArchiveMediaDigest(manifest.asset_ids,media);
  await verify(envelope,completion,mediaDigest);
  abort(signal);onProgress({phase:'import',done:media.length,total:media.length});
  return {manifest,envelope,completion,media};
}

export async function readArchiveMedia(file,key,descriptor,{signal}={}){
  const nonce=await header(file),reader=createReader(file,key,nonce,descriptor);
  const chunks=[];
  for(let offset=0;offset<descriptor.size;offset+=CHUNK_BYTES){
    abort(signal);
    const expected=Math.min(CHUNK_BYTES,descriptor.size-offset);
    const bytes=await reader.record(expected);
    if(bytes.length!==expected)throw error('Archive media is incomplete.');
    chunks.push(bytes);
  }
  return new Blob(chunks,{type:descriptor.mime});
}
