import {createBrowserMediaStore} from './browser-media-store.js';
import {createUploadManager} from './upload-manager.js';
import {createCloudflareMediaTransport} from './cloudflare-media-transport.js';
import {inspectVideoBlob} from './media-inspection.js';
import {studioConnectivity} from './studio-connectivity.js';
import {createTeacherStudioStore} from './classes-data/teacher-studio-store.js';
import {publishTeacherVideoComment,commentRetryable} from './comment-sync.js';

let store,manager,accountId,teacherStore,started=false,stopped=false,timer=null,running=null,again=false;
const errorData=error=>({message:error?.message||String(error),code:error?.code,status:error?.status});
const report=job=>{if(!stopped)self.postMessage({type:'job',job});};
function wakeComments(delay=0){
  if(!started||stopped)return;
  if(running){again=true;return;}
  if(timer!==null)clearTimeout(timer);
  timer=setTimeout(()=>{timer=null;void pumpComments().catch(error=>console.warn('Comment queue:',error));},delay);
}
async function request(path,options={}){
  if(stopped)throw Error('Media worker stopped');
  const response=await fetch(path,{credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},...options});
  const payload=await response.json().catch(()=>({}));
  if(!response.ok)throw Object.assign(Error(payload.error?.message||payload.error||'Comment request failed'),{code:payload.error?.code||payload.code,status:response.status});
  return payload;
}
async function publishReady(){
  if(stopped||studioConnectivity.isOffline())return;
  const jobs=await store.listJobs(accountId);
  for(const candidate of jobs){
    if(stopped)break;
    const p=candidate.commentPublication;
    if(!p||p.state==='synced'||p.state==='failed'||candidate.status!=='synced'||(p.nextAttemptAt||0)>Date.now())continue;
    const current=await store.getJob(candidate.id,accountId);
    if(!current?.commentPublication||['synced','failed'].includes(current.commentPublication.state))continue;
    const intent=current.commentPublication;
    try{
      const auth=await request('/api/auth/status');
      if(String(auth.user?.id||'')!==accountId)throw Object.assign(Error('Sign in to the original account to resume'),{status:401});
      const result=await publishTeacherVideoComment({job:current,request,
        teacherStore:teacherStore||=createTeacherStudioStore({accountId,online:()=>!studioConnectivity.isOffline()})});
      const saved=await store.updateJob(current.id,{commentPublication:{...intent,state:'synced',error:null,nextAttemptAt:0}},accountId);
      report({...saved,commentResult:result});
      await store.removePin(current.mediaId,'comment:'+current.id,accountId).catch(()=>{});
    }catch(error){
      const attempts=(intent.attempts||0)+1,retry=commentRetryable(error)&&attempts<8;
      const saved=await store.updateJob(current.id,{commentPublication:{...intent,attempts,state:retry?'retrying':'failed',error:error.message,
        nextAttemptAt:retry?Date.now()+Math.min(60000,2000*2**(attempts-1)):0}},accountId);
      report(saved);
    }
  }
}
async function pumpComments(){
  if(running){again=true;return running;}
  const operation=(async()=>{
    if(self.navigator?.locks?.request)
      await self.navigator.locks.request('clipresponse-comment-publish:'+accountId,{ifAvailable:true},lock=>lock?publishReady():undefined);
    else await publishReady();
  })();
  running=operation;
  try{await operation;}finally{
    running=null;
    if(!stopped){
      const pending=(await store.listJobs(accountId)).some(j=>j.commentPublication&&!['synced','failed'].includes(j.commentPublication.state)&&j.status!=='discarded');
      if(again||pending){const immediate=again;again=false;wakeComments(immediate?0:5000);}
    }
  }
}
const methods={
  async init({accountId:owner,protocolVersion}){
    if(manager)throw Error('Worker already initialized');
    accountId=String(owner);store=createBrowserMediaStore({accountId});await store.open();
    manager=createUploadManager({store,accountId,protocolVersion,autoStart:false,transport:createCloudflareMediaTransport(),
      inspectMetadata:blob=>inspectVideoBlob(blob,async({input,track})=>{
        if(!track)throw Error('Choose a file containing a video track.');
        return {duration:await input.computeDuration(),width:await track.getDisplayWidth(),height:await track.getDisplayHeight()};
      }),onChange:job=>{report(job);if(job.commentPublication)wakeComments();}});
    return true;
  },
  start(){started=true;manager.start();wakeComments();},
  wake(){manager.wake();wakeComments();},
  setOnline(value){
    if(value){studioConnectivity.reportSuccess();manager.wake();wakeComments();}
    else{studioConnectivity.reportFailure({name:'TypeError'});self.dispatchEvent(new Event('offline'));}
  },
  async retryComment(id){
    const job=await store.getJob(id,accountId);
    if(!job?.commentPublication||job.commentPublication.state==='synced')return;
    if(job.status!=='synced'){await manager.retry(id);return;}
    const saved=await store.updateJob(id,{commentPublication:{...job.commentPublication,state:'queued',attempts:0,nextAttemptAt:0,error:null}},accountId);
    report(saved);wakeComments();
  },
  async stop(){stopped=true;if(timer!==null)clearTimeout(timer);teacherStore?.close();await manager.stop();}
};
for(const name of ['enqueue','acceptMedia','retry','discard','awaitSynced','pumpQueue','ensureWorkflow'])
  methods[name]=(...args)=>manager[name](...args);
self.addEventListener('online',()=>{studioConnectivity.reportSuccess();manager?.wake();wakeComments();});
self.addEventListener('offline',()=>studioConnectivity.reportFailure({name:'TypeError'}));
self.onmessage=async({data})=>{
  const {id,method,args=[]}=data;
  try{
    if(!Object.hasOwn(methods,method)||(!manager&&method!=='init')||(stopped&&method!=='stop'))throw Error('Invalid media worker command');
    const result=await methods[method](...args);self.postMessage({id,result});
  }catch(error){self.postMessage({id,error:errorData(error)});}
};
