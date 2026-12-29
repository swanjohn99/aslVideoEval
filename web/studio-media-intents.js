// Legacy compatibility helper retained for existing evaluation recovery tests.
// Production instructional authoring paths now use
// web/classes-data/instructional-media-sync.js (no foreground upload wait).
import {reportActivity} from './background-activity.js';

export function studioMediaIntents(session, scope) {
  const candidates=new WeakMap();
  const identity={accountId:session.userId,kind:'studio-media',id:JSON.stringify(scope)};
  const journal=()=>session.submissionJournal;
  const read=async()=>{
    await session.ready;
    if(!journal())throw Error('Local media recovery is unavailable.');
    return await journal().getDraft(identity,session.userId);
  };
  async function state(){
    return (await read())?.studentDraft||{};
  }
  async function saveState(value){
    await session.ready;
    return journal().saveDraft(identity,value);
  }
  async function pending(){
    const record=await read(),completed=new Set(record?.studentDraft?.completed||[]);
    return Object.values(record?.attachments||{}).filter(row=>row.studioIntent&&!completed.has(row.jobId));
  }
  async function enqueue(file,intent){
    let candidate=candidates.get(file);
    if(!candidate){
      const local=await session.saveLocal({blob:file,context:{studioIntent:intent}});
      candidate={mediaId:local.media.id,id:crypto.randomUUID(),intent:structuredClone(intent)};
      candidates.set(file,candidate);
    }
    const {id,mediaId}=candidate;
    const receipt=await session.acceptMedia({mediaId,target:identity,
      destination:{kind:'reference',filename:file.name||'studio-video.webm'},
      mutation:{client_request_id:id,attachment_token:id,filename:file.name,studioIntent:candidate.intent}});
    void reportActivity(session.userId,{id:'studio-media:'+receipt.jobId,status:'waiting',
      title:intent.title||'Studio video',message:'Saved on this device. Reopen the original item to finish synchronization.'});
    return {mediaId,jobId:receipt.jobId,studioIntent:candidate.intent};
  }
  async function resolve(row,{retry=false}={}){
    const job=await journal().getJob(row.jobId,session.userId);
    if(retry&&job?.status==='failed')await session.retry(row.jobId);
    const result=await session.awaitSynced(row.jobId);
    const assetId=result?.asset_id||result?.asset?.id||result?.receipt?.asset_id;
    if(!assetId||String(assetId).startsWith('local:'))throw Error('The video has not synchronized. Retry when online.');
    return assetId;
  }
  async function complete(row,values={}){
    const record=await read(),previous=record?.studentDraft||{};
    await saveState({...previous,...values,completed:[...new Set([...(previous.completed||[]),row.jobId])]});
    void reportActivity(session.userId,{id:'studio-media:'+row.jobId,status:'success',
      title:row.studioIntent.title||'Studio video',message:'Video restored to its original item.'});
    for(const [token,attachment] of Object.entries(record?.attachments||{})){
      if(attachment.jobId===row.jobId)
        await journal().removePin(row.mediaId,'attachment:'+record.key+':'+token,session.userId);
    }
  }
  return {pending,enqueue,resolve,complete,state,saveState};
}
