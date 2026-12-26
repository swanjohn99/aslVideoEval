// Read-only archive data provider and Studio-style view. No live controllers,
// sync APIs, remote media sources, or mutation actions are used by this view.
import {createClassArchiveStore} from './class-archive-store.js';
import {importClassArchive} from './class-archive-api.js';
import {readArchiveMedia} from './class-archive-format.js';
import {createArchiveMediaSource} from './class-archive-playback.js';
import {searchableBreadcrumb} from './searchable-breadcrumb.js';

const el=(tag,cls='',text='')=>{const n=document.createElement(tag);if(cls)n.className=cls;n.textContent=text;return n;};
const button=(label,fn,cls='quiet')=>{const b=el('button',cls,label);b.type='button';b.addEventListener('click',fn);return b;};
const list=v=>Array.isArray(v)?v:[];
const date=value=>new Date(value).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'});
const size=value=>value>=1024**3?(value/1024**3).toFixed(2)+' GB':(value/1024**2).toFixed(1)+' MB';
const time=value=>Number.isFinite(value)?Math.floor(value/60)+':'+String(Math.floor(value%60)).padStart(2,'0'):'';

export function mountClassArchiveView(dialog,{getAccountId,onModeChange=()=>{}}){
  const $=s=>dialog.querySelector(s);
  const picker=$('[data-archive-picker]'),view=$('[data-archive-view]'),rowsHost=$('[data-archive-list]');
  const status=$('[data-archive-status]'),importButton=$('[data-archive-import]'),fileInput=$('[data-archive-file]');
  const breadcrumb=$('[data-archive-breadcrumb]'),side=$('[data-archive-items]'),detail=$('[data-archive-detail]');
  const heading=$('[data-archive-item-title]'),mediaHost=$('[data-archive-media]'),snapshot=$('[data-archive-snapshot]');
  let owner=null,store=null,rows=[],record=null,unitId=null,itemId=null,kind='assignment',selected=null;
  let importJob=null,mediaJob=null,mediaRelease=null,epoch=0;
  function account(){
    const value=String(getAccountId()||'');
    if(!value)throw Error('Sign in to view your archives.');
    if(owner!==value){owner=value;store=createClassArchiveStore({accountId:owner});}
    return owner;
  }
  function current(expected,token){return dialog.open&&expected===String(getAccountId()||'')&&token===epoch;}
  function check(){if(!owner||owner!==String(getAccountId()||''))throw Error('Sign in with the original account.');}
  function clearMedia(){
    mediaJob?.abort();mediaJob=null;
    mediaHost.querySelectorAll('video,audio').forEach(v=>{v.pause();v.removeAttribute('src');v.load();});
    if(mediaRelease){mediaRelease();mediaRelease=null;}
    mediaHost.replaceChildren();
  }
  function reset(){
    ++epoch;importJob?.abort();importJob=null;clearMedia();record=null;selected=null;rows=[];owner=null;store=null;
    view.hidden=true;picker.hidden=false;dialog.classList.remove('is-archive-view');status.textContent='';
    breadcrumb.replaceChildren();side.replaceChildren();detail.replaceChildren();
    rowsHost.replaceChildren();fileInput.value='';importButton.disabled=false;
    onModeChange(false);
  }
  async function refreshPicker(){
    const expected=account(),token=++epoch;
    rowsHost.replaceChildren();status.textContent='Loading local archives…';
    try{
      rows=await store.list();
      if(!current(expected,token))return;
      status.textContent=rows.length?'':'No imported archives on this device. Choose Import archive from file to begin.';
      for(const row of rows){
        const line=el('div','class-archive-list-row');
        const open=button('',()=>void openArchive(row.id),'quiet');
        open.append(el('strong','',row.title),el('span','muted','Exported '+date(row.createdAt)+' · '+size(row.size)));
        const remove=button('Remove',async()=>{
          if(importJob)return;
          if(!confirm('Remove this imported archive from this device? Your original archive file is not deleted.'))return;
          try{check();await store.remove(row.id);await refreshPicker();}catch(e){status.textContent=e.message;}
        },'quiet small');
        line.append(open,remove);rowsHost.append(line);
      }
    }catch(e){if(current(expected,token))status.textContent=e.message;}
  }
  async function openPicker(){
    reset();account();await refreshPicker();
  }
  async function openArchive(id){
    if(importJob)return;
    try{
      check();const expected=owner,token=++epoch;
      const next=await store.get(id);
      if(!current(expected,token))return;
      clearMedia();record=next;selected=null;unitId=null;itemId=null;kind='assignment';
      if(!record.manifest.course.units.some(u=>u.items.some(i=>i.type==='assignment')))kind='lesson';
      picker.hidden=true;view.hidden=false;dialog.classList.add('is-archive-view');onModeChange(true);
      snapshot.textContent='Exported '+date(record.manifest.created_at)+' · Stored on this device';
      render();$('[data-archive-back]').focus();
    }catch(e){status.textContent=e.message;}
  }
  function choose(label,options,value,change){
    const control=el('select','path-choice');control.setAttribute('aria-label',label);
    for(const [id,name] of options){const option=el('option','',name);option.value=id;control.append(option);}
    control.disabled=!options.length;
    if(options.length)control.value=value;
    else control.append(el('option','','No '+label.toLowerCase()+'s'));
    control.addEventListener('change',()=>change(control.value));
    return searchableBreadcrumb(control,label);
  }
  function render(){
    check();if(!record)return;
    const course=record.manifest.course;
    const unit=list(course.units).find(u=>u.id===unitId)||course.units[0];
    unitId=unit?.id||null;
    const items=list(unit?.items).filter(i=>i.type===kind);
    const item=items.find(i=>i.id===itemId)||items[0];itemId=item?.id||null;
    breadcrumb.replaceChildren(choose('Class',rows.map(r=>[r.id,r.title+' · '+date(r.createdAt)]),record.id,id=>void openArchive(id)),
      el('span','path-separator','›'),choose('Unit',course.units.map(u=>[u.id,u.title]),unitId,id=>{unitId=id;itemId=null;render();}),
      el('span','path-separator','›'),choose(kind==='lesson'?'Lesson':'Assignment',items.map(i=>[i.id,i.title]),itemId,id=>{itemId=id;render();}));
    for(const tab of view.querySelectorAll('[data-archive-kind]'))tab.setAttribute('aria-selected',String(tab.dataset.archiveKind===kind));
    side.replaceChildren();heading.textContent=item?.title||'No '+kind+'s in this unit';
    detail.replaceChildren();clearMedia();selected=null;
    for(const i of items){
      const b=button(i.title,()=>{itemId=i.id;render();},'teacher-content-button class-archive-item');
      if(i.id===itemId)b.setAttribute('aria-current','true');side.append(b);
    }
    if(!item)return;
    const instruction=[];
    if(item.asset_id||item.description)instruction.push({title:'Instruction',asset_id:item.asset_id,description:item.description});
    for(const c of list(item.comments))instruction.push({...c,title:'Teacher instruction'});
    const personal=[];
    const response=record.manifest.responses.find(r=>r.assignment_id===item.id);
    if(response?.submitted_data?.video)personal.push({title:'Your video submission',...response.submitted_data.video});
    if(response?.submitted_data?.written)personal.push({title:'Your written submission',body:response.submitted_data.written.text});
    if(response?.submitted_data?.quiz){
      const quiz=response.submitted_data.quiz;
      personal.push({title:'Your quiz responses',body:(quiz.completed?'Completed':'Not completed')+'\n'+list(quiz.answers).map((a,i)=>(i+1)+'. '+a.answer).join('\n')});
    }
    if(response?.published_feedback_data){
      const f=response.published_feedback_data;
      personal.push({title:'Returned feedback',body:[f.written||f.text||(typeof f.feedback==='string'?f.feedback:''),f.grade!=null?'Grade: '+f.grade:'',f.score!=null?'Score: '+f.score:''].filter(Boolean).join('\n'),feedback:Array.isArray(f.feedback)?f.feedback:[]});
    }
    const thread=record.manifest.threads.find(t=>t.item_id===item.id);
    for(const c of list(thread?.comments)){
      const evaluation=list(thread.teacher_evaluations).find(e=>e.target_comment_id===c.id);
      personal.push({...c,title:item.type==='assignment'?'Your response':'Your comment',
        feedback:evaluation?.feedback||c.feedback,
        replies:list(thread.teacher_replies).filter(r=>r.target_comment_id===c.id)});
    }
    function section(title,entries,empty){
      const box=el('section','class-archive-thread');box.append(el('h3','',title));
      for(const entry of entries){
        const card=button('',()=>showEntry(entry),'quiet class-archive-entry');
        card.append(el('strong','',entry.title),el('span','muted',entry.asset_id?'Video':String(entry.body||'Text').slice(0,120)));
        entry.card=card;box.append(card);
      }
      if(!entries.length)box.append(el('p','muted',empty));side.append(box);
    }
    section('Teacher Instructions',instruction,item.instruction_unavailable?'Linked library instructions were not included.':record.manifest.includes_instructional_content?'No instructions in this snapshot.':'Teacher instructional content was not included.');
    section('Your submissions and feedback',personal,'No saved personal work for this item.');
    const first=personal[0]||instruction[0];if(first)showEntry(first);
  }
  function showEntry(entry){
    check();selected=entry;clearMedia();detail.replaceChildren(el('h2','',entry.title));
    for(const card of side.querySelectorAll('.class-archive-entry'))card.removeAttribute('aria-current');
    entry.card?.setAttribute('aria-current','true');
    if(entry.body&&!list(entry.rich_text).length)detail.append(el('p','class-archive-text',entry.body));
    if(typeof entry.description==='string')detail.append(el('p','class-archive-text',entry.description));
    renderRich(entry.rich_text||entry.description,detail);
    if(entry.asset_id)mediaHost.append(button('Play video',()=>void play(entry.asset_id,0),'primary'));
    if(list(entry.feedback).length){
      detail.append(el('h3','','Timestamped feedback'));
      for(const f of entry.feedback){
        const line=el('div','class-archive-feedback');
        const stamp=time(f.start);
        if(entry.asset_id&&stamp)line.append(button(stamp,()=>void play(entry.asset_id,f.start),'quiet small'));
        else if(stamp)line.append(el('strong','',stamp));
        line.append(el('p','class-archive-text',[f.label,f.note,f.clip_subtitle].filter(Boolean).join(' · ')));
        for(const clip of list(f.clips))if(clip.asset_id)line.append(button(clip.title||'Play feedback video',()=>void play(clip.asset_id,0),'quiet small'));
        detail.append(line);
      }
    }
    for(const reply of list(entry.replies)){
      const line=el('div','class-archive-feedback');line.append(el('strong','','Teacher reply'+(time(reply.timestamp)?' · '+time(reply.timestamp):'')),el('p','class-archive-text',reply.body||''));
      renderRich(reply.rich_text,line);
      if(reply.asset_id)line.append(button('Play feedback video',()=>void play(reply.asset_id,0),'quiet small'));
      detail.append(line);
    }
  }
  function renderRich(nodes,host,depth=0){
    if(!Array.isArray(nodes)||depth>12)return;
    for(const n of nodes){
      if(!n||typeof n!=='object')continue;
      if(n.type==='attachment'&&typeof n.id==='string'){
        host.append(button('Save '+String(n.name||'attachment'),()=>void saveAttachment(n),'quiet small'));continue;
      }
      if(typeof n.text==='string'){host.append(document.createTextNode(n.text));continue;}
      const tags={paragraph:'p',p:'p',strong:'strong',em:'em',u:'u',ul:'ul',ol:'ol',li:'li',br:'br'};
      const type=Object.hasOwn(tags,n.type)?tags[n.type]:'span';
      const child=el(type);renderRich(n.children,child,depth+1);host.append(child);
    }
  }
  async function play(assetId,at=0){
    let job;
    try{
      check();const currentRecord=record;
      const descriptor=record.media.find(m=>m.id===assetId);
      if(!descriptor||descriptor.mime==='application/octet-stream')throw Error('Video is missing from this archive.');
      const existing=mediaHost.querySelector('video');
      if(existing&&existing.dataset.assetId===assetId&&existing.src){existing.currentTime=at;void existing.play().catch(()=>{});return;}
      clearMedia();job=new AbortController();mediaJob=job;
      mediaHost.append(el('p','muted','Opening local video…'));
      const source=await createArchiveMediaSource({
        file:record.file,key:record.key,descriptor,checkAccount:check,signal:job.signal,
        onError:err=>{if(dialog.open&&mediaJob===job){clearMedia();mediaHost.replaceChildren(el('p','class-archive-status',err.message));}}
      });
      if(job.signal.aborted||currentRecord!==record||!dialog.open){source.release();return;}
      check();mediaRelease=source.release;
      const player=el('video');player.controls=true;player.playsInline=true;player.preload='metadata';player.dataset.assetId=assetId;
      player.addEventListener('loadedmetadata',()=>{if(at)player.currentTime=Math.min(at,player.duration||at);},{once:true});
      player.src=source.url;mediaHost.replaceChildren(player);void player.play().catch(()=>{});
    }catch(e){if(e.name!=='AbortError'&&dialog.open&&(!job||mediaJob===job))mediaHost.replaceChildren(el('p','class-archive-status',e.message));}
  }
  async function saveAttachment(node){
    const currentRecord=record;
    try{
      check();const descriptor=record.media.find(m=>m.id===node.id);
      if(!descriptor||descriptor.mime!=='application/octet-stream')throw Error('Attachment is missing from this archive.');
      const blob=await readArchiveMedia(record.file,record.key,descriptor);
      check();if(record!==currentRecord||!dialog.open)return;
      const link=el('a');link.href=URL.createObjectURL(blob);link.download=String(node.name||'attachment').replace(/[\\/\x00-\x1f]/g,'_');
      document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(link.href),60_000);
    }catch(e){if(record===currentRecord&&dialog.open)detail.append(el('p','class-archive-status',e.message));}
  }
  for(const tab of view.querySelectorAll('[data-archive-kind]'))tab.addEventListener('click',()=>{kind=tab.dataset.archiveKind;itemId=null;render();});
  importButton.addEventListener('click',()=>fileInput.click());
  fileInput.addEventListener('change',async()=>{
    const file=fileInput.files?.[0];fileInput.value='';if(!file||importJob)return;
    let expected,token;
    try{
      expected=account();token=++epoch;const job=new AbortController();importJob=job;importButton.disabled=true;
      status.textContent='Verifying archive ownership and files…';
      await importClassArchive({file,ownerId:expected,getAccountId,store,signal:job.signal,
        onProgress:p=>{if(current(expected,token))status.textContent='Checking files: '+p.done+' of '+p.total;}});
      if(current(expected,token))await refreshPicker();
    }catch(e){if(current(expected,token))status.textContent=e.name==='AbortError'?'Import canceled.':e.message;}
    finally{if(expected===owner){importJob=null;importButton.disabled=false;}}
  });
  dialog.addEventListener('close',reset);
  dialog.addEventListener('keydown',e=>e.stopPropagation());
  return {openPicker,isViewing:()=>dialog.open&&!view.hidden};
}
