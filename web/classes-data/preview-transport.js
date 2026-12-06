import {MAX_COMPRESSED_WORKSPACE_BYTES,readBounded} from '../../shared/classes-data/workspace-binary-limits.js';
const api='/api/classes-data';
async function response(path,options={}){
  const r=await fetch(api+path,{credentials:'same-origin',cache:'no-store',...options});
  if(!r.ok){const e=(await r.json().catch(()=>({}))).error||{};throw Object.assign(Error(e.message||'Classes2 request failed'),e,{status:r.status});}
  return r;
}
export async function request(path){return (await response(path)).json();}
function inWorker(message,transfer=[]){
  return new Promise((resolve,reject)=>{
    const worker=new Worker(new URL('./workspace-compression-worker.js',import.meta.url),{type:'module'});
    const finish=(fn,value)=>{worker.terminate();fn(value);};
    worker.onmessage=({data})=>data.error?finish(reject,Object.assign(Error(data.error.message),{code:data.error.code})):finish(resolve,data.result);
    worker.onerror=()=>finish(reject,Error('Workspace compression worker failed'));
    worker.onmessageerror=()=>finish(reject,Error('Invalid compression worker response'));
    try{worker.postMessage(message,transfer);}catch(e){finish(reject,e);}
  });
}
export async function preparePreviewSave(workspace,{base_revision}){
  if(workspace.revision!==base_revision)throw Error('Invalid base revision');
  const parts=await inWorker({operation:'encode',workspace});
  return {base_revision,save_id:crypto.randomUUID(),parts};
}
export function createPreviewTransport(account){
  return {
    async readWorkspace(){
      const r=await response('/teacher/workspace');
      const revision=Number(r.headers.get('X-Workspace-Revision'));
      if(!r.headers.has('X-Workspace-Revision')||!Number.isSafeInteger(revision)||revision<0)throw Error('Invalid workspace revision');
      if(r.status===204){if(revision!==0)throw Error('Invalid empty workspace');return {schema_version:1,teacher_id:String(account),revision:0,classes:[],archive_catalog:[]};}
      const bytes=await readBounded(r.body,MAX_COMPRESSED_WORKSPACE_BYTES);
      const ws=await inWorker({operation:'decode',bytes},[bytes.buffer]);
      if(ws.teacher_id!==String(account))throw Error('Saved workspace does not match its teacher');
      // D1 row metadata is authoritative; the gzip payload was encoded before the revision advanced.
      return {...ws,revision};
    },
    async commit({save_id,base_revision,parts}){
      return (await response('/teacher/workspace',{method:'POST',headers:{'Content-Type':'application/octet-stream','X-Base-Revision':String(base_revision),'X-Save-Id':save_id,'X-Workspace-Part-Sizes':parts.map(p=>p.byteLength).join(',')},body:new Blob(parts)})).json();
    }
  };
}
