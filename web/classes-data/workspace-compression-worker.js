import {validateSingleClass,validateWorkspace} from '../../shared/classes-data/model.js';
import {canonicalClassAssetIds,classAssetSetDigest} from '../../shared/classes-data/asset-set.js';
import {canonicalJson} from '../../shared/classes-data/contracts.js';
import {isInactiveClass,projectStudentClass,collectStudentAssetIds,validateStudentClass} from '../../shared/classes-data/class-projection.js';
import {MAX_PART_SIZE,MAX_COMPRESSED_WORKSPACE_BYTES,MAX_JSON_WORKSPACE_BYTES,readBounded} from '../../shared/classes-data/workspace-binary-limits.js';

import {prepareLibrarySync} from './assignment-splits.js';
import {readParticipation} from './preview-transport.js';
import {validateLibraryEntry} from '../../shared/classes-data/library-model.js';

const MAX_LIBRARY_JSON_BYTES=10_000_000;
const encoder=new TextEncoder();
const decoder=new TextDecoder('utf-8',{fatal:true});

async function gzipText(jsonText,maxJsonBytes,maxCompressedBytes,tooLargeMessage){
  const raw=encoder.encode(jsonText);
  if(raw.byteLength>maxJsonBytes)throw Object.assign(Error(tooLargeMessage),{code:'CHUNK_TOO_LARGE'});
  return readBounded(new Blob([raw]).stream().pipeThrough(new CompressionStream('gzip')),maxCompressedBytes);
}

async function gunzipJson(bytes,maxCompressedBytes,maxJsonBytes,invalidMessage){
  if(!(bytes instanceof Uint8Array)||!bytes.byteLength||bytes.byteLength>maxCompressedBytes)throw Error(invalidMessage);
  const raw=await readBounded(new Blob([/** @type {BlobPart} */ (bytes)]).stream().pipeThrough(new DecompressionStream('gzip')),maxJsonBytes);
  return JSON.parse(decoder.decode(raw));
}

export async function encodeLibraryEntry(entry){
  const validated=validateLibraryEntry(entry,{clone:false,canonicalize:false});
  return gzipText(JSON.stringify(validated),MAX_LIBRARY_JSON_BYTES,MAX_PART_SIZE,'Library entry exceeds size limit');
}
export async function decodeLibraryEntry(bytes){
  const parsed=await gunzipJson(bytes,MAX_PART_SIZE,MAX_LIBRARY_JSON_BYTES,'Invalid compressed Library entry');
  return validateLibraryEntry(parsed,{clone:false,canonicalize:false});
}

async function gzipJsonBytes(jsonText){
  return gzipText(jsonText,MAX_JSON_WORKSPACE_BYTES,MAX_PART_SIZE,'Class exceeds the JSON size limit');
}

export async function encodeClass(course,now=Date.now()){
  const validated=await validateSingleClass(course,{clone:false});
  const teacher_bytes=await gzipJsonBytes(JSON.stringify(validated));
  const active=isInactiveClass(validated,now)?0:1;
  const studentObj=projectStudentClass(validated);
  const student_bytes=studentObj?await gzipJsonBytes(canonicalJson(studentObj)):null;
  const student_asset_ids=canonicalClassAssetIds(studentObj?collectStudentAssetIds(studentObj):[]);
  const student_asset_signature=await classAssetSetDigest(student_asset_ids);
  return {teacher_bytes,student_bytes,active,student_asset_ids,student_asset_signature};
}

export async function decodeClass(bytes){
  if(bytes.length>MAX_PART_SIZE)throw Error('Class exceeds compressed size limit');
  const course=await gunzipJson(bytes,MAX_PART_SIZE,MAX_JSON_WORKSPACE_BYTES,'Class exceeds compressed size limit');
  return validateSingleClass(course,{validateSchedule:false,clone:false});
}

export async function decodeStudentClass(bytes){
  if(bytes.length>MAX_PART_SIZE)throw Error('Class exceeds compressed size limit');
  const course=await gunzipJson(bytes,MAX_PART_SIZE,MAX_JSON_WORKSPACE_BYTES,'Class exceeds compressed size limit');
  return validateStudentClass(course);
}

export async function encodeWorkspace(workspace){
  workspace=structuredClone(workspace);
  await validateWorkspace(workspace);
  const bytes=await gzipText(JSON.stringify(workspace),MAX_JSON_WORKSPACE_BYTES,MAX_COMPRESSED_WORKSPACE_BYTES,'Workspace exceeds the JSON size limit');
  const parts=[];for(let i=0;i<bytes.length;i+=MAX_PART_SIZE)parts.push(bytes.slice(i,i+MAX_PART_SIZE));return parts;
}

export async function decodeWorkspace(bytes){
  const workspace=await gunzipJson(bytes,MAX_COMPRESSED_WORKSPACE_BYTES,MAX_JSON_WORKSPACE_BYTES,'Workspace exceeds compressed size limit');
  await validateWorkspace(workspace);return workspace;
}

if(typeof WorkerGlobalScope!=='undefined'&&self instanceof WorkerGlobalScope){
  self.onmessage=async({data})=>{
    try{
      if(data.operation==='encodeClass'){
        const result=await encodeClass(data.course,data.now);
        const transfer=[result.teacher_bytes.buffer];
        if(result.student_bytes)transfer.push(result.student_bytes.buffer);
        self.postMessage({result},transfer);
      }
      else if(data.operation==='prepareLibrarySync'){
        self.postMessage({result:await prepareLibrarySync(data.input,readParticipation)});
      }
      else if(data.operation==='encodeLibraryEntry'){
        const result=await encodeLibraryEntry(data.entry);self.postMessage({result},[result.buffer]);
      }
      else if(data.operation==='decodeLibraryEntry')self.postMessage({result:await decodeLibraryEntry(data.bytes)});
      else if(data.operation==='decodeClass')self.postMessage({result:await decodeClass(data.bytes)});
      else if(data.operation==='decodeStudentClass')self.postMessage({result:await decodeStudentClass(data.bytes)});
      else if(data.operation==='encode'){const result=await encodeWorkspace(data.workspace);self.postMessage({result},result.map(p=>p.buffer));}
      else if(data.operation==='decode')self.postMessage({result:await decodeWorkspace(data.bytes)});
      else throw Error('Unknown workspace operation');
    }catch(e){self.postMessage({error:{message:e.message,code:e.code,status:e.status}});}
  };
}
