// Stable deployment-managed secret; domain separation prevents an account key
// from authenticating a manifest or deriving another account's key.
const encode=value=>new TextEncoder().encode(value);
const hex=bytes=>Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
const unhex=value=>Uint8Array.from(value.match(/../g),pair=>parseInt(pair,16));
export const MAX_ARCHIVE_MANIFEST_BYTES=16_000_000;
const format='clipresponse-class-archive-manifest';
const fail=(status,code,message)=>Object.assign(Error(message),{status,code});

async function signingKey(secret){
  if(typeof secret!=='string'||secret.length<32)throw fail(503,'ARCHIVE_KEY_UNAVAILABLE','Archive service is not configured.');
  return crypto.subtle.importKey('raw',encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
}
const message=(domain,value)=>encode(domain+'\n'+value);
export async function deriveArchiveAccountKey(secret,ownerId){
  if(typeof ownerId!=='string'||!ownerId||ownerId.length>128)throw fail(400,'INVALID_REQUEST','Invalid account.');
  const key=await signingKey(secret);
  return hex(await crypto.subtle.sign('HMAC',key,message('clipresponse-archive-account-key-v1',ownerId)));
}
export async function signArchiveManifest(secret,manifest){
  const payload=JSON.stringify(manifest);
  if(encode(payload).byteLength>MAX_ARCHIVE_MANIFEST_BYTES)throw fail(413,'ARCHIVE_METADATA_TOO_LARGE','Archive metadata is too large.');
  const key=await signingKey(secret);
  return {payload,signature:hex(await crypto.subtle.sign('HMAC',key,message('clipresponse-archive-manifest-v1',payload)))};
}
export async function verifyArchiveManifest(secret,ownerId,payload,signature){
  if(typeof payload!=='string'||encode(payload).byteLength>MAX_ARCHIVE_MANIFEST_BYTES||
    typeof signature!=='string'||!/^[a-f0-9]{64}$/.test(signature))throw fail(400,'INVALID_ARCHIVE','Invalid archive manifest.');
  const key=await signingKey(secret);
  if(!await crypto.subtle.verify('HMAC',key,unhex(signature),message('clipresponse-archive-manifest-v1',payload)))
    throw fail(403,'INVALID_ARCHIVE_SIGNATURE','This archive was not issued by this ClipResponse installation.');
  let manifest;
  try{manifest=JSON.parse(payload);}catch{throw fail(400,'INVALID_ARCHIVE','Invalid archive manifest.');}
  if(manifest?.format!==format||manifest.version!==1||manifest.owner_id!==ownerId)
    throw fail(403,'ARCHIVE_OWNER_MISMATCH','Sign in with the original account to open this archive.');
  return manifest;
}

export async function sealArchiveCompletion(secret,signature,mediaDigest){
  if(typeof signature!=='string'||!/^[a-f0-9]{64}$/.test(signature))throw fail(400,'INVALID_ARCHIVE','Invalid archive signature.');
  if(typeof mediaDigest!=='string'||!/^[a-f0-9]{64}$/.test(mediaDigest))throw fail(400,'INVALID_ARCHIVE','Invalid archive media integrity digest.');
  const key=await signingKey(secret);
  return hex(await crypto.subtle.sign('HMAC',key,message('clipresponse-archive-completion-v2',signature+'\n'+mediaDigest)));
}
export async function verifyArchiveCompletion(secret,signature,completion,mediaDigest){
  if(typeof signature!=='string'||!/^[a-f0-9]{64}$/.test(signature))throw fail(400,'INVALID_ARCHIVE','Invalid archive signature.');
  if(typeof completion!=='string'||!/^[a-f0-9]{64}$/.test(completion))throw fail(400,'INVALID_ARCHIVE','Archive export was not completed.');
  if(typeof mediaDigest!=='string'||!/^[a-f0-9]{64}$/.test(mediaDigest))throw fail(400,'INVALID_ARCHIVE','Invalid archive media integrity digest.');
  const key=await signingKey(secret);
  if(!await crypto.subtle.verify('HMAC',key,unhex(completion),message('clipresponse-archive-completion-v2',signature+'\n'+mediaDigest)))
    throw fail(403,'INVALID_ARCHIVE','Archive completion could not be verified.');
}
