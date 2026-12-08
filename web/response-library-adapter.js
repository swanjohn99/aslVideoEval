// Adapt existing review-library metadata to the common teaching-library controller.
import {flattenLessonText} from './assignment-lesson.js';
export function responseLibraryEntry(entry) {
  const local=String(entry.asset_id||'').startsWith('local:');
  return {...entry,library_type:'response',asset_id:local?null:entry.asset_id||null,
    local_id:local?entry.asset_id:null,job_id:local?entry.job_id:null,
    description:Array.isArray(entry.rich_description)?structuredClone(entry.rich_description):
      entry.description?[{type:'p',children:[{type:'text',text:String(entry.description)}]}]:[]};
}
export function createResponseLibraryRequest({read,write,remove}) {
  // Serialize mutations, including simultaneous background upload completions.
  let tail=Promise.resolve();
  const list=()=>read().filter(entry=>!entry.archived&&!entry.inbox).map(responseLibraryEntry);
  return async function request(path,options={}) {
    const method=options.method||'GET';
    if(path==='/api/teaching-library'&&method==='GET')return {entries:list()};
    const id=path.startsWith('/api/teaching-library/')?decodeURIComponent(path.slice('/api/teaching-library/'.length)):null;
    const body=options.body?JSON.parse(options.body):{};
    const run=async()=>{
      const before=read(),entryId=id||body.id;
      if(!entryId)throw Error('Library entry ID is required.');
      const prior=before.find(entry=>entry.id===entryId);
      if(method==='DELETE'){if(!prior)throw Error('Library entry not found.');await remove(prior);return {ok:true};}
      if(method==='POST'&&prior)return {id:prior.id,asset_id:prior.asset_id,library_type:'response'};
      if(method==='PATCH'&&!prior)throw Error('Library entry not found.');
      if(method!=='POST'&&method!=='PATCH')throw Error('Unsupported library operation.');
      const normalized=prior?responseLibraryEntry(prior):{description:[],tags:[],favorite:false,asset_id:null};
      const next={...normalized,...body,id:entryId};
      const title=String(next.title||'').trim();
      if(!title||title.length>200)throw Error('Enter a title of at most 200 characters.');
      if(before.some(e=>e.id!==entryId&&String(e.title||'').trim().toLowerCase()===title.toLowerCase()))
        throw Error('An entry with this title already exists.');
      const rich=next.description||[];
      const legacy={...prior,id:entryId,title,tags:next.tags||[],description:flattenLessonText(rich).slice(0,20000),
        rich_description:rich,asset_id:next.asset_id||null,favorite:!!next.favorite,
        aliases:prior?.aliases||[],category:prior?.category||'General feedback',
        archived:false,inbox:false,version:(prior?.version||0)+1,used_at:prior?.used_at||0,
        created_at:prior?.created_at||Date.now(),updated_at:Date.now()};
      // Favorite-only edits to an older pending response must preserve its local asset/job.
      if(prior&&normalized.job_id&&!Object.hasOwn(body,'asset_id')){legacy.asset_id=prior.asset_id;legacy.job_id=prior.job_id;}
      await write([...before.filter(e=>e.id!==entryId),legacy]);
      return {id:entryId,asset_id:legacy.asset_id,library_type:'response'};
    };
    const result=tail.then(run);tail=result.catch(()=>{});return result;
  };
}

// The standalone page must never save a stale Studio session or capture reviews.
// Each mutation starts with the current account workspace and uses its revision.
export function createStandaloneResponseRequest({request,requestId=()=>crypto.randomUUID(),onWorkspace=()=>{}}) {
  let tail=Promise.resolve();
  const load=()=>request('/api/teacher/workspace-metadata');
  return (path,options={})=>{
    const run=async()=>{
      const data=await load();onWorkspace(data);
      const adapter=createResponseLibraryRequest({
        read:()=>data.state.library,
        write:library=>request('/api/teacher/workspace-metadata',{
          method:'POST',body:JSON.stringify({protocol_version:2,client_request_id:requestId(),
            revision:data.revision,state:{library,session:data.state.session||{}}})
        }),
        remove:entry=>request('/api/library/'+encodeURIComponent(entry.id),{
          method:'DELETE',body:JSON.stringify({revision:data.revision})
        })
      });
      return adapter(path,options);
    };
    const result=tail.then(run);tail=result.catch(()=>{});return result;
  };
}
