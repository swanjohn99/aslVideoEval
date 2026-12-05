import {validateWorkspace} from '../../shared/classes-data/model.js';
import {splitCompressedWorkspace} from './workspace-gzip.js';
import {MAX_COMPRESSED_WORKSPACE_BYTES,MAX_JSON_WORKSPACE_BYTES,workspaceChecksum,workspaceSizeError,readBounded} from '../../shared/classes-data/workspace-binary-limits.js';

export async function encodeBinaryWorkspace(workspace){
  const json=JSON.stringify(workspace);
  const raw=new TextEncoder().encode(json);
  if(raw.byteLength>MAX_JSON_WORKSPACE_BYTES)throw workspaceSizeError();
  const compressed=await readBounded(new Blob([raw]).stream().pipeThrough(new CompressionStream('gzip')),MAX_COMPRESSED_WORKSPACE_BYTES);
  return {checksum:await workspaceChecksum(compressed),parts:splitCompressedWorkspace(compressed)};
}
// Validate the complete active and archived tree before serializing or compressing.
export async function validateAndEncodeWorkspace(workspace){
  const {archive_catalog=[],...working}=workspace;
  if(!Array.isArray(archive_catalog)||!Array.isArray(working.classes))
    throw Object.assign(new Error('Invalid workspace class catalog.'),{code:'INVALID_DOCUMENT'});
  await validateWorkspace({...working,classes:[...working.classes,...archive_catalog]});
  return encodeBinaryWorkspace(workspace);
}
export async function decodeBinaryWorkspace(compressed,checksum){
  if(compressed.byteLength>MAX_COMPRESSED_WORKSPACE_BYTES)throw workspaceSizeError();
  if(await workspaceChecksum(compressed)!==checksum)throw Object.assign(new Error('Workspace checksum mismatch.'),{code:'INVALID_DOCUMENT'});
  const raw=await readBounded(new Blob([compressed]).stream().pipeThrough(new DecompressionStream('gzip')),MAX_JSON_WORKSPACE_BYTES);
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));
}
if(typeof WorkerGlobalScope!=='undefined'&&self instanceof WorkerGlobalScope){
  self.onmessage=async({data})=>{
    try{
      if(data.operation==='encode'){
        const result=await validateAndEncodeWorkspace(data.workspace);
        self.postMessage({result},result.parts.map(part=>part.buffer));
      }else if(data.operation==='decode'){
        self.postMessage({result:await decodeBinaryWorkspace(data.compressed,data.checksum)});
      }else throw new Error('Unknown workspace operation');
    }catch(error){self.postMessage({error:{message:error.message,code:error.code}});}
  };
}
