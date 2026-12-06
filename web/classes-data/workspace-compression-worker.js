import {validateSingleClass,validateWorkspace} from '../../shared/classes-data/model.js';
import {MAX_PART_SIZE,MAX_COMPRESSED_WORKSPACE_BYTES,MAX_JSON_WORKSPACE_BYTES,readBounded} from '../../shared/classes-data/workspace-binary-limits.js';

export async function encodeClass(course){
  const validated=await validateSingleClass(course);
  const raw=new TextEncoder().encode(JSON.stringify(validated));
  if(raw.length>MAX_JSON_WORKSPACE_BYTES)throw Object.assign(Error('Class exceeds the JSON size limit'),{code:'CHUNK_TOO_LARGE'});
  return readBounded(new Blob([raw]).stream().pipeThrough(new CompressionStream('gzip')),MAX_PART_SIZE);
}

export async function decodeClass(bytes){
  if(bytes.length>MAX_PART_SIZE)throw Error('Class exceeds compressed size limit');
  const raw=await readBounded(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')),MAX_JSON_WORKSPACE_BYTES);
  const course=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));
  return validateSingleClass(course);
}

export async function encodeWorkspace(workspace){
  await validateWorkspace(workspace);
  const raw=new TextEncoder().encode(JSON.stringify(workspace));
  if(raw.length>MAX_JSON_WORKSPACE_BYTES)throw Object.assign(Error('Workspace exceeds the JSON size limit'),{code:'CHUNK_TOO_LARGE'});
  const bytes=await readBounded(new Blob([raw]).stream().pipeThrough(new CompressionStream('gzip')),MAX_COMPRESSED_WORKSPACE_BYTES);
  const parts=[];for(let i=0;i<bytes.length;i+=MAX_PART_SIZE)parts.push(bytes.slice(i,i+MAX_PART_SIZE));return parts;
}

export async function decodeWorkspace(bytes){
  if(bytes.length>MAX_COMPRESSED_WORKSPACE_BYTES)throw Error('Workspace exceeds compressed size limit');
  const raw=await readBounded(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')),MAX_JSON_WORKSPACE_BYTES);
  const workspace=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));
  await validateWorkspace(workspace);return workspace;
}

if(typeof WorkerGlobalScope!=='undefined'&&self instanceof WorkerGlobalScope){
  self.onmessage=async({data})=>{
    try{
      if(data.operation==='encodeClass'){const result=await encodeClass(data.course);self.postMessage({result},[result.buffer]);}
      else if(data.operation==='decodeClass')self.postMessage({result:await decodeClass(data.bytes)});
      else if(data.operation==='encode'){const result=await encodeWorkspace(data.workspace);self.postMessage({result},result.map(p=>p.buffer));}
      else if(data.operation==='decode')self.postMessage({result:await decodeWorkspace(data.bytes)});
      else throw Error('Unknown workspace operation');
    }catch(e){self.postMessage({error:{message:e.message,code:e.code}});}
  };
}
