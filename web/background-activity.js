// Account-scoped reporting for independent browser producers. The task owner,
 // not this history, controls execution and recovery.
import {assertContentLifecycleCapabilities} from './lifecycle-contracts.js';

export const ACTIVITY_TTL = 24 * 60 * 60 * 1000;
import {workspaceFetch} from './studio-connectivity.js';
export async function libraryWritesAvailable(){
  const response=await workspaceFetch('/api/lifecycle/capabilities',{credentials:'same-origin',cache:'no-store'});
  if(!response.ok)return false;
  const caps=await response.json();assertContentLifecycleCapabilities(caps);
  return caps.writes_available===true;
}
const states = new Set(['queued','processing','waiting','warning','error','success','dismissed']);
const terminal = status => status === 'success' || status === 'dismissed';
const channelName = 'clipresponse-background-activity';
function openStore(){
  return new Promise((resolve,reject)=>{
    const request = globalThis.indexedDB.open(channelName,1);
    request.onupgradeneeded=()=>request.result.createObjectStore('events',{keyPath:['accountId','id']}).createIndex('account','accountId');
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error);
  });
}
async function transaction(mode, run){
  const db=await openStore();
  try{return await new Promise((resolve,reject)=>{
    const tx=db.transaction('events',mode);
    let result;
    tx.oncomplete=()=>resolve(result);
    tx.onabort=()=>reject(tx.error || Error('Activity storage unavailable'));
    run(tx.objectStore('events'),value=>{result=value;});
  });}finally{db.close();}
}
export function activityRow(accountId,event,now=Date.now()){
  if(!accountId||!event?.id||!states.has(event.status))throw Error('Invalid activity');
  return {accountId:String(accountId),id:String(event.id),status:event.status,
    title:String(event.title||'Background task').slice(0,200),
    message:String(event.message||'').slice(0,500),updatedAt:now,
    ...(event.retry==='library-copy'?{retry:event.retry,jobId:String(event.jobId),libraryType:String(event.libraryType)}:{}),
    ...(Number.isFinite(event.progress)?{progress:Math.max(0,Math.min(100,event.progress))}:{})};
}
export async function reportActivity(accountId,event){
  // Never let observability failure stop a user's task.
  try{
    const row=activityRow(accountId,event);
    await transaction('readwrite',store=>store.put(row));
    if(typeof BroadcastChannel==='function'){
      const channel=new BroadcastChannel(channelName);
      try{channel.postMessage(String(accountId));}finally{channel.close();}
    }
    globalThis.window?.dispatchEvent(new CustomEvent(channelName,{detail:String(accountId)}));
    return true;
  }catch(error){console.warn('Activity report unavailable:',error);return false;}
}
export async function readActivities(accountId,now=Date.now()){
  if(!accountId)return [];
  return transaction('readwrite',(store,set)=>{
    const rows=[];
    const request=store.index('account').openCursor(String(accountId));
    request.onsuccess=()=>{
      const cursor=request.result;
      if(!cursor){set(rows);return;}
      const row=cursor.value;
      if(terminal(row.status)&&now-row.updatedAt>=ACTIVITY_TTL)cursor.delete();
      else if(row.status!=='dismissed')rows.push(row);
      cursor.continue();
    };
  });
}
export function watchActivities(accountId,listener){
  let closed=false,sequence=0;
  const refresh=async()=>{
    const revision=++sequence;
    try{const rows=await readActivities(accountId);if(!closed&&revision===sequence)listener(rows);}
    catch{if(!closed&&revision===sequence)listener([]);}
  };
  const changed=event=>{if((event.data??event.detail)===String(accountId))void refresh();};
  const channel=typeof BroadcastChannel==='function'?new BroadcastChannel(channelName):null;
  channel?.addEventListener('message',changed);
  globalThis.window?.addEventListener(channelName,changed);
  globalThis.window?.addEventListener('focus',refresh);
  void refresh();
  return ()=>{closed=true;channel?.close();globalThis.window?.removeEventListener(channelName,changed);globalThis.window?.removeEventListener('focus',refresh);};
}
export function mediaActivities(snapshot,offline,now=Date.now()){
  const rows=[];
  for(const job of snapshot?.jobs||[]){
    if(job.status==='discarded')continue;
    const publication=job.commentPublication;
    const publishing=job.status==='synced'&&publication&&publication.state!=='synced';
    const failed=publishing?publication.state==='failed':job.status==='failed';
    const retrying=publishing?publication.state==='retrying':job.stage==='retry_wait'||job.status==='retrying';
    const success=job.status==='synced'&&!publishing;
    if(success&&(!job.updatedAt||now-job.updatedAt>=ACTIVITY_TTL))continue;
    const status=success?'success':failed&&!retrying?'error':offline?'waiting':retrying?'warning':job.status==='queued'?'queued':'processing';
    const name=job.direction==='download'?'Video download':job.type==='attachment'?'Attachment upload':publishing?'Comment publication':'Video upload';
    const reason=publishing?publication.error:job.error;
    const message=status==='waiting'?'Waiting for internet connection.':status==='warning'?'Will retry automatically.':status==='error'?'Could not complete.':status==='success'?'Completed.':status==='queued'?'Waiting to start.':publishing?'Saving comment to server.':'In progress.';
    rows.push({id:'media:'+job.id,title:name+(job.direction==='download'?'':': '+(job.name||'Video')),status,message,
      details:reason||'',updatedAt:job.updatedAt||0,
      retry:status==='error'&&job.durable&&job.direction==='upload'?(publishing?'comment':'upload'):null,jobId:job.id});
  }
  if(snapshot?.error)rows.push({id:'media:service',title:'Background synchronization unavailable',status:'error',message:'Try reopening Studio.',details:snapshot.error});
  return rows;
}
export function activitySummary(rows,offline){
  for(const [status,label,symbol] of [['error','error','!'],['warning','warning','⚠'],['processing','processing','↻'],['queued','queued','↻'],['waiting','waiting','↻']]){
    const count=rows.filter(row=>row.status===status).length;
    if(count)return {status,count,label:count>1&&['error','warning'].includes(status)?label+'s':label,symbol};
  }
  return offline?{status:'waiting',count:0,label:'Offline',symbol:'○'}:{status:'success',count:0,label:'No outstanding reported work',symbol:'✓'};
}
