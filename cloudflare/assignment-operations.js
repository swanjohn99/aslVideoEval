import {canonicalLifecycleJson,lifecycleSha256} from '../web/lifecycle-contracts.js';
import {contentBatch,assertContentStatement} from './shared-content.js';
import {lifecycleLog} from './lifecycle-observability.js';
export const statement=(env,sql,...args)=>(env.rawContentDB||env.DB).prepare(sql).bind(...args);
export function conflict(message,code='RESPONSE_CHANGED',status=409){const error=new Error(message);Object.assign(error,{code,status});throw error;}
export async function operation(env,user,body,kind,target){
 if(!body||typeof body!=='object'||Array.isArray(body))conflict('A request object is required.','INVALID_REQUEST',400);
 if(typeof body.client_request_id!=='string'||!body.client_request_id||body.client_request_id.length>150)conflict('A stable request ID is required.','INVALID_REQUEST',400);
 const hash=await lifecycleSha256(canonicalLifecycleJson({kind,target,body}));
 const read=()=>statement(env,'SELECT * FROM lifecycle_operations WHERE actor_id=? AND client_request_id=?',user.id,body.client_request_id).first();
 const replay=await read();
 const check=row=>{if(row.canonical_request_sha256!==hash)conflict('Request ID was reused for different content.','IDEMPOTENCY_KEY_REUSED');return JSON.parse(row.acknowledgement_json);};
 let committed=false;
 return {replay:replay?check(replay):null,get committed(){return committed;},async commit(statements,ack,projection=null){
  try{
   const targetKind=kind==='content_lifecycle'?'content_lifecycle':'assignment_response';
   // Materialize the acknowledgement after all triggers have run, in the same
   // transaction as the mutation. Never predict hierarchy revision increments.
   const receipt=projection
    ?statement(env,'INSERT INTO lifecycle_operations SELECT ?,?,?,?,?,?,('+projection.sql+'),?',user.id,body.client_request_id,kind,targetKind,target,hash,...projection.bindings,Date.now())
    :statement(env,'INSERT INTO lifecycle_operations VALUES(?,?,?,?,?,?,?,?)',user.id,body.client_request_id,kind,targetKind,target,hash,JSON.stringify(ack),Date.now());
   await contentBatch(env,[assertContentStatement(env,'EXISTS(SELECT 1 FROM lifecycle_policy WHERE singleton=1 AND writes_available=1)'),...statements,receipt]);
   committed=true;
   const result=projection?check(await read()):ack;
   lifecycleLog('lifecycle.operation.accepted',{operation_id:body.client_request_id,entity_id:target,action:body.action||kind,
    revision:result?.revision,hierarchy_revision:result?.hierarchy_revision,window_generation:body.window_generation});
   return result;
  }
  catch(error){const prior=await read();if(prior)return check(prior);throw error;}
 }};
}
