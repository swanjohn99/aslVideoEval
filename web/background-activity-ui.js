import {activitySummary,mediaActivities,watchActivities,reportActivity,libraryWritesAvailable} from './background-activity.js';
import {studioConnectivity} from './studio-connectivity.js';

import {createLibraryWorkspace} from './classes-data/library-workspace.js';
import {LIBRARY_TYPES} from '../shared/classes-data/library-model.js';
import {refreshWithReleaseCheck} from './release-guard.js';

async function resumeLibraryCopies(accountId,type=null,id=null){
  if(globalThis.navigator?.onLine===false)return;
  const authorize=async()=>{
    let allowed=false;
    await refreshWithReleaseCheck(async()=>{
      const auth=await fetch('/api/auth/status',{credentials:'same-origin',cache:'no-store'});
      if(!auth.ok||String((await auth.json()).user?.id)!==String(accountId))return;
      allowed=await libraryWritesAvailable();
    });
    return allowed;
  };
  for(const kind of type?[type]:LIBRARY_TYPES){
    const workspace=createLibraryWorkspace({accountId,type:kind,authorize,canWrite:()=>false});
    try{await workspace.resumeCopies(id);}finally{workspace.close();}
  }
}

function focusableIn(node){
  if(!node)return null;
  if(typeof node.querySelectorAll==='function')return node.querySelector('button:not([disabled]), summary');
  for(const child of node.children||[]){
    if((child.tagName==='BUTTON'&&!child.disabled)||child.tagName==='SUMMARY')return child;
    const nested=focusableIn(child);
    if(nested)return nested;
  }
  return null;
}

function findRowNode(list,id){
  return Array.from(list.children||[]).find(node=>node.dataset?.activityId===id)||null;
}

function focusAfterDismiss(list,previousIds,dismissedIndex,fallback){
  const rows=Array.from(list.children||[]);
  const remainingIds=previousIds.slice(dismissedIndex+1).concat(previousIds.slice(0,dismissedIndex).reverse());
  for(const id of remainingIds){
    const target=focusableIn(rows.find(node=>node.dataset?.activityId===id));
    if(target){target.focus();return;}
  }
  for(const node of rows){
    const target=focusableIn(node);
    if(target){target.focus();return;}
  }
  fallback?.focus();
}

export function mountBackgroundActivity(host,{session=null,connectivity=studioConnectivity,accountId=session?.userId}){
  if(!accountId||!host)return ()=>{};
  const doc=host.ownerDocument;
  const button=host.querySelector('[data-activity-toggle]'),panel=host.querySelector('[data-activity-panel]');
  const summary=host.querySelector('[data-activity-summary]'),list=host.querySelector('[data-activity-list]');
  const history=host.querySelector('[data-activity-history]'),completed=host.querySelector('[data-activity-completed]');
  let snapshot=session?.snapshot(),offline=connectivity?.isOffline()??globalThis.navigator?.onLine===false,reported=[],closed=false,actionError='';
  const busy=new Set();
  const make=(tag,text,cls)=>{const node=doc.createElement(tag);if(text)node.textContent=text;if(cls)node.className=cls;return node;};
  function close(){panel.hidden=true;button.setAttribute('aria-expanded','false');}
  function toggle(){if(panel.hidden){panel.hidden=false;button.setAttribute('aria-expanded','true');render();}else close();}
  function rowNode(row){
    const article=make('article','','activity-item');article.dataset.status=row.status;
    article.dataset.activityId=row.id;
    article.append(make('strong',({error:'Error: ',warning:'Warning: ',waiting:'Waiting: ',success:'Completed: '}[row.status]||'')+row.title),make('p',row.message||({processing:'In progress.',queued:'Queued.',waiting:'Waiting.',warning:'Warning.',error:'Could not complete.',success:'Completed.'}[row.status])));
    const reportedAt=Number.isFinite(row.updatedAt)&&row.updatedAt>0?new Date(row.updatedAt):null;
    if(reportedAt&&Number.isFinite(reportedAt.getTime())){
      const time=make('time','Last reported: '+reportedAt.toLocaleString(undefined,{
        year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',second:'2-digit',timeZoneName:'short'
      }),'activity-time');
      time.setAttribute('datetime',reportedAt.toISOString());
      article.append(time);
    }else{
      article.append(make('span','Report time unavailable','activity-time'));
    }
    if(Number.isFinite(row.progress)){const progress=make('progress');progress.max=100;progress.value=row.progress;progress.setAttribute('aria-label',row.title+' progress');article.append(progress);}
    if(row.details){const detail=make('details');detail.append(make('summary','Technical details'),make('p',row.details));article.append(detail);}
    if(row.retry){
      const retry=make('button','Retry');retry.type='button';retry.disabled=busy.has(row.id);
      retry.dataset.activityRetry=row.retry;
      retry.onclick=async()=>{
        if(closed||busy.has(row.id))return;
        busy.add(row.id);actionError='';render();
        try{if(row.retry==='library-copy')await resumeLibraryCopies(accountId,row.libraryType,row.jobId);
          else await session.retry(row.jobId);}
        catch{actionError='Could not restart this task. Connect and try again.';}
        finally{busy.delete(row.id);if(!closed)render();}
      };
      article.append(retry);
    }
    const domainReport=(row.status==='waiting'&&row.id.startsWith('instruction-media:'))||
      (row.status==='warning'&&['teacher-feedback:','student-submission:','lesson-comment:'].some(prefix=>row.id.startsWith(prefix)));
    if(domainReport||(row.status==='error'&&!row.id.startsWith('media:'))||(row.status==='warning'&&row.id.startsWith('image-preparation:'))){
      if(domainReport)article.append(make('p','Dismissing this notice does not discard saved work or cancel synchronization.'));
      const dismiss=make('button',domainReport?'Dismiss notice':'Dismiss');dismiss.type='button';dismiss.disabled=busy.has(row.id);
      dismiss.dataset.activityDismiss=row.id;
      dismiss.onclick=()=>handleDismiss(row,article,dismiss);
      article.append(dismiss);
    }
    return article;
  }
  async function handleDismiss(row,article,dismiss){
    if(closed||busy.has(row.id))return;
    const hadFocus=doc.activeElement===dismiss||article.contains(doc.activeElement);
    const previousIds=Array.from(list.children||[]).map(node=>node.dataset?.activityId).filter(Boolean);
    const dismissedIndex=previousIds.indexOf(row.id);
    busy.add(row.id);actionError='';dismiss.disabled=true;
    let saved;
    try{saved=await reportActivity(accountId,{...row,status:'dismissed'});}
    catch{saved=false;}
    finally{busy.delete(row.id);}
    if(closed)return;
    if(!saved){
      actionError='Could not dismiss this activity. Try again.';
      render({force:true});
      if(hadFocus&&!panel.hidden){
        const sameRow=findRowNode(list,row.id);
        const sameDismiss=Array.from(sameRow?.children||[]).find(node=>node.dataset?.activityDismiss===row.id);
        (sameDismiss||focusableIn(sameRow)||closeButton||button).focus();
      }
      return;
    }
    reported=reported.filter(item=>item.id!==row.id);
    render({force:true});
    if(hadFocus&&!panel.hidden)focusAfterDismiss(list,previousIds,dismissedIndex,closeButton||button);
  }
  function render({force=false}={}){
    if(closed)return;
    const rows=[...mediaActivities(snapshot,offline),...reported];
    const state=activitySummary(rows,offline);
    const label=state.count?state.count+' '+state.label:state.label;
    button.dataset.status=state.status;
    button.querySelector('[data-activity-symbol]').textContent=state.symbol;
    button.querySelector('[data-activity-count]').textContent=state.count?String(state.count):'';
    button.setAttribute('aria-label','Activity: '+label);
    button.title=label;
    button.querySelector('[data-activity-count]').setAttribute('aria-hidden','true');
    summary.textContent=actionError||label;
    // Do not replace focused retry controls or expanded technical details on
    // unrelated background updates; refresh when focus returns to the header.
    if(!force&&list.contains(doc.activeElement)&&!actionError&&!busy.size)return;
    const pending=rows.filter(row=>row.status!=='success');
    const rank={error:0,warning:1,processing:2,queued:3,waiting:4};
    pending.sort((a,b)=>rank[a.status]-rank[b.status]||(b.updatedAt||0)-(a.updatedAt||0));
    list.replaceChildren(...(pending.length?pending.map(rowNode):[make('p','No reported tasks need attention.')]));
    const recent=rows.filter(row=>row.status==='success').sort((a,b)=>b.updatedAt-a.updatedAt);
    history.querySelector('summary').textContent='Recently completed ('+recent.length+')';
    completed.replaceChildren(...recent.map(rowNode));
  }
  // Retry can replace its own row before this click reaches the document.
  const outside=event=>{if(!(event.composedPath?.().includes(host)??host.contains(event.target)))close();};
  const escape=event=>{if(event.key==='Escape'&&!panel.hidden){event.stopPropagation();close();button.focus();}};
  const closeButton=panel.querySelector('[data-activity-close]');
  button.addEventListener('click',toggle);
  const closeFromButton=()=>{close();button.focus();};
  closeButton.addEventListener('click',closeFromButton);
  doc.addEventListener('click',outside);
  host.addEventListener('keydown',escape);
  host.hidden=false;
  const resumeCopies=()=>void resumeLibraryCopies(accountId).catch(console.warn);
  globalThis.window?.addEventListener('online',resumeCopies);
  resumeCopies();
  const unsub=session?.subscribe(value=>{snapshot=value;render();});
  const unsubConnection=connectivity?.subscribe(value=>{const wasOffline=offline;offline=value;render();if(wasOffline&&!value)resumeCopies();});
  const unsubReports=watchActivities(accountId,value=>{reported=value;render();});
  const onFocusOut=()=>queueMicrotask(()=>{if(!closed&&!list.contains(doc.activeElement))render();});
  list.addEventListener('focusout',onFocusOut);
  return ()=>{closed=true;globalThis.window?.removeEventListener('online',resumeCopies);unsub?.();unsubConnection?.();unsubReports();close();host.hidden=true;
    button.removeEventListener('click',toggle);closeButton.removeEventListener('click',closeFromButton);doc.removeEventListener('click',outside);host.removeEventListener('keydown',escape);list.removeEventListener('focusout',onFocusOut);
    list.replaceChildren();completed.replaceChildren();};
}
