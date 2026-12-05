import {canonicalJson,requestHash} from '../../shared/classes-data/contracts.js';
import {encodeDocument,splitDescriptor} from '../../shared/classes-data/codec.js';
const api='/api/classes-data';
export async function request(path,body){
  const response=await fetch(api+path,{credentials:'same-origin',cache:'no-store',...(body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
  const data=await response.json();
  if(!response.ok){const e=data.error||{};throw Object.assign(new Error(e.message||'Classes2 request failed'),e,{status:response.status});}return data;
}
export function createPreviewTransport(){
  const generation=id=>request('/teacher/generation/'+encodeURIComponent(id));
  return {readManifest:()=>request('/teacher/manifest'),readGeneration:async id=>(await generation(id)).head,readWorkspace:async head=>(await generation(head.generation_id)).workspace,
    readSave:id=>request('/teacher/save/'+encodeURIComponent(id)),
    stageChunk:(id,chunk)=>{let raw='';for(let i=0;i<chunk.gzip.length;i+=8192)raw+=String.fromCharCode(...chunk.gzip.subarray(i,i+8192));return request('/teacher/save/'+encodeURIComponent(id)+'/chunk',{descriptor:chunk.descriptor,gzip:btoa(raw)});},
    commit:({pages,...requestBody})=>request('/teacher/commit',{request:requestBody,pages}),
    readArchive:async(head,id)=>(await generation(head.generation_id)).workspace.archive_catalog.find(c=>c.id===id)};
}
export async function preparePreviewSave(snapshot,{base_revision,reviewed_revision,actions}){
  const save_id=crypto.randomUUID(),chunks=[],pages=[],refs=[];
  const {classes,archive_catalog=[],...metadata}=snapshot;
  const encode=async(value,kind)=>{
    const doc=await encodeDocument(new TextEncoder().encode(canonicalJson(value)),{teacher_id:snapshot.teacher_id,doc_id:crypto.randomUUID(),kind,chunkBytes:240000});
    const split=await splitDescriptor(doc.descriptor,save_id);pages.push(...split.pages);
    for await(const chunk of doc.chunks)chunks.push(chunk);return split.root;
  };
  for(const c of classes)refs.push(await encode(c,'working-class'));
  for(const c of archive_catalog)refs.push(await encode(c,'archived-class'));
  const root_descriptor=await encode({...metadata,classes:refs},'manifest');
  const wire={protocol_version:1,save_id,base_revision,reviewed_revision,actions,root_descriptor,request_hash:'0'.repeat(64)};
  wire.request_hash=await requestHash(wire);
  return {request:{...wire,pages},chunks};
}
