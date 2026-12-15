// Protocol-v2 authenticated boundary. The existing single D1 policy row is
// authoritative; an environment flag or client header can never force a cutover.
import {validateLifecycleMutation,CONTENT_LIFECYCLE_CONTRACTS} from '../shared/lifecycle-contracts.js';
import {loadWorkspaceMetadata,saveWorkspaceMetadata} from './review-lifecycle.js';

const respond=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'private, no-store'}});
const error=(code,message,status=409)=>respond({error:{code,message}},status);
const activeMethods=new Set(['POST','PUT','PATCH','DELETE']);
const first=(env,sql,...bindings)=>env.DB.prepare(sql).bind(...bindings).first();

export async function policyFor(env) {
  const policy=await first(env,'SELECT active_protocol,writes_available FROM lifecycle_policy WHERE singleton=1');
  if(!policy || Number(policy.active_protocol)!==2)
    throw new Error('Lifecycle v2 database migration is required.');
  return policy;
}
export function lifecycleCapabilities(policy) {
  return {protocol_version:2,writes_available:Number(policy?.writes_available)===1,
    required_capabilities:{manifest_sha256:true,persistent_uploads:true,single_active_tab:true}};
}
const serviceError=cause=>{
  if(String(cause).includes('LIFECYCLE_MAINTENANCE'))return error('CLIENT_UPDATE_REQUIRED','Lifecycle writes are temporarily unavailable. Your local work is retained.',503);
  const code=typeof cause?.code==='string'?cause.code:'LIFECYCLE_ERROR';
  const status=Number.isInteger(cause?.status)?cause.status:500;
  return error(code,status===500?'Lifecycle request could not be completed.':String(cause?.message||code),status);
};
const requireV2=body=>{
  validateLifecycleMutation(body);
  return body;
};

/** Returns null when the main API router should continue. */
export async function handleLifecycleRoute(req,env,user,path) {
  const v2Route=path==='/api/lifecycle/capabilities'||path==='/api/teacher/workspace-metadata';
  const mutating=activeMethods.has(req.method);
  if(!v2Route&&!mutating) return null;
  const policy=await policyFor(env);
  const caps=lifecycleCapabilities(policy);
  if(path==='/api/lifecycle/capabilities'){
    if(req.method!=='GET') return error('BAD_REQUEST','Unsupported capability request.',405);
    return respond({...caps,contracts:CONTENT_LIFECYCLE_CONTRACTS,release_id:env.LIFECYCLE_RELEASE_ID||null,
      content_lifecycle:{version:1,active:true},assignment_submission:{version:1,active:true}});
  }
  if(!v2Route && mutating){
    if(!caps.writes_available)
      return error('CLIENT_UPDATE_REQUIRED','Lifecycle writes are temporarily unavailable.',503);
    return null;
  }
  if(mutating&&!caps.writes_available)
    return error('CLIENT_UPDATE_REQUIRED','Lifecycle writes are temporarily unavailable.',426);
  try{
    if(path==='/api/teacher/workspace-metadata'){
      if(req.method==='GET'){
        const params=new URL(req.url).searchParams;
        const includeAssets=params.get('include_assets')!=='0';
        const rawRevision=params.get('known_revision');
        const knownRevision=rawRevision!==null&&/^\d+$/.test(rawRevision)?Number(rawRevision):null;
        return respond(await loadWorkspaceMetadata(env,user,{includeAssets,knownRevision}));
      }
      if(req.method!=='POST') return error('BAD_REQUEST','Unsupported workspace metadata request.',405);
      return respond(await saveWorkspaceMetadata(env,user,requireV2(await req.json())));
    }
    return null;
  } catch (cause) {
    return serviceError(cause);
  }
}
