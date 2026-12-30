import {readBounded} from '../shared/classes-data/workspace-binary-limits.js';

const encoder=new TextEncoder();
const decoder=new TextDecoder('utf-8',{fatal:true});

export async function gunzipJson(blob,maxJsonBytes){
  const bytes=blob instanceof Uint8Array?blob:new Uint8Array(blob);
  const raw=await readBounded(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')),maxJsonBytes);
  return JSON.parse(decoder.decode(raw));
}

export async function gzipText(jsonText,{maxJsonBytes,maxBlobBytes,onTooLarge}){
  const raw=encoder.encode(jsonText);
  if(raw.byteLength>maxJsonBytes)throw onTooLarge();
  return new Uint8Array(await readBounded(new Blob([raw]).stream().pipeThrough(new CompressionStream('gzip')),maxBlobBytes));
}

export function gzipJson(value,limits){
  return gzipText(JSON.stringify(value),limits);
}

export async function runBatch(db,statements){
  if(!statements.length)return [];
  if(typeof db.batch==='function')return db.batch(statements);
  return Promise.all(statements.map(stmt=>stmt.all()));
}
