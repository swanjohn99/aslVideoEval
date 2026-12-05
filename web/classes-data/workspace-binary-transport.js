import {request,createPreviewTransport} from './preview-transport.js';
import {MAX_COMPRESSED_WORKSPACE_BYTES,readBounded} from '../../shared/classes-data/workspace-binary-limits.js';
const api='/api/classes-data/workspace-v2';
function inWorker(message,transfer=[]){
  return new Promise((resolve,reject)=>{
    const worker=new Worker(new URL('./workspace-compression-worker.js',import.meta.url),{type:'module'});
    const finish=(callback,value)=>{worker.terminate();callback(value);};
    worker.onmessage=({data})=>data.error?finish(reject,Object.assign(new Error(data.error.message),{code:data.error.code})):finish(resolve,data.result);
    worker.onerror=()=>finish(reject,new Error('Workspace compression worker failed.'));
    worker.onmessageerror=()=>finish(reject,new Error('Workspace compression worker returned invalid data.'));
    try{worker.postMessage(message,transfer);}catch(error){finish(reject,error);}
  });
}
export async function prepareBinarySave(snapshot,{base_revision,reviewed_revision}){
  if(reviewed_revision!==null)throw Object.assign(new Error('Discard and reload the latest workspace before saving.'),{code:'WORKSPACE_CHANGED'});
  if(!Number.isSafeInteger(base_revision)||base_revision<0||base_revision>=Number.MAX_SAFE_INTEGER||snapshot.revision!==base_revision)throw Object.assign(new Error('Local workspace revision does not match its saved base.'),{code:'INVALID_DOCUMENT'});
  const {checksum,parts}=await inWorker({operation:'encode',workspace:snapshot});
  return {request:{protocol_version:2,save_id:crypto.randomUUID(),base_revision,reviewed_revision,request_hash:checksum,parts},chunks:[]};
}
async function binaryFetch(path,options={}){
  const response=await fetch(api+path,{credentials:'same-origin',cache:'no-store',...options});
  if(!response.ok){
    const data=await response.json(),e=data.error||{};
    throw Object.assign(new Error(e.message||'Binary workspace request failed'),e,{status:response.status});
  }
  return response;
}
export function createBinaryWorkspaceTransport(){
  const legacy=createPreviewTransport();
  const meta=id=>request('/workspace-v2/generation/'+encodeURIComponent(id));
  return {...legacy,strictRevision:true,
    readManifest:()=>request('/workspace-v2/manifest'),
    readGeneration:async id=>(await meta(id)).head||legacy.readGeneration(id),
    async readWorkspace(head){
      if(!head.binary_v2)return legacy.readWorkspace(head);
      const response=await binaryFetch('/generation/'+encodeURIComponent(head.generation_id)+'/body');
      const checksum=response.headers.get('X-Workspace-SHA256');
      const compressed=await readBounded(response.body,MAX_COMPRESSED_WORKSPACE_BYTES);
      const workspace=await inWorker({operation:'decode',compressed,checksum},[compressed.buffer]);
      return {...workspace,revision:head.revision};
    },
    async readSave(id,protocolVersion){
      if(protocolVersion===2)return request('/workspace-v2/save/'+encodeURIComponent(id));
      return legacy.readSave(id);
    },
    async commit(frozen){
      if(frozen.protocol_version!==2)return legacy.commit(frozen);
      if(frozen.reviewed_revision!==null)throw Object.assign(new Error('Reviewed-revision overwrite is disabled.'),{code:'INVALID_DOCUMENT'});
      const response=await binaryFetch('/save/'+encodeURIComponent(frozen.save_id),{
        method:'POST',headers:{'Content-Type':'application/octet-stream','X-Workspace-SHA256':frozen.request_hash,
          'X-Base-Revision':String(frozen.base_revision),'X-Reviewed-Revision':''},
        body:new Blob(frozen.parts,{type:'application/octet-stream'})
      });
      return response.json();
    },
    async readArchive(head,id){return (await this.readWorkspace(head)).archive_catalog.find(c=>c.id===id);}
  };
}
