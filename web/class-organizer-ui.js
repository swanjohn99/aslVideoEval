import {organizedClasses,organizerSelection,classFilterStatus,openAssignmentCount,studioOrganizerSelection,studioOrganizedClasses,studioYears} from './class-organization.js';
import {addTagValues} from './collection-tag-model.js';
import {renderTagRow,positionTagPopover,tagFilterButton,configureFavoriteButton,tagPickerMarkup,tagPickerElements,bindTagPicker,renderTagPickerControls} from './collection-tags.js';

import {studioTagToolbar} from './studio-class-toolbar.js';

const button=(text,click)=>{const node=document.createElement('button');node.type='button';node.textContent=text;node.onclick=click;return node;};
const option=(value,text)=>Object.assign(document.createElement('option'),{value,textContent:text});
export function createClassOrganizer({host,request,onChange,onClearSearch=()=>{},beforeChange=()=>true,onError,studio=false}) {
  let account=null,view='teaching',labels=[],memberships=[],favorites=[],selection=organizerSelection(null,[],view),revision=0,courses=[];
  let saving=Promise.resolve(),unsynced=false,syncError=false,version=0,metadataBusy=false,activePicker=null,studioCleanup=null,metadataReady=false;
  const normalize=value=>studio?studioOrganizerSelection(value,labels,courses):organizerSelection(value,labels,view);
  const cacheKey=()=>`clipresponse-studio-organizer:${account}:${view}`;
  function cacheStudio(){if(studio)try{localStorage.setItem(cacheKey(),JSON.stringify({selection,labels,memberships,favorites}));}catch{}}
  function readStudio(){try{return JSON.parse(localStorage.getItem(cacheKey())||'null');}catch{return null;}}
  const write=(path,method,body)=>request(path,{method,body:JSON.stringify({...body,client_request_id:crypto.randomUUID()})});
  async function load(nextAccount,nextView,nextCourses){
    await saving;
    if(account!==nextAccount||view!==nextView){activePicker?.();account=nextAccount;view=nextView;unsynced=false;syncError=false;version++;}
    courses=nextCourses;
    if(studio){
      const cached=readStudio();labels=cached?.labels||[];memberships=cached?.memberships||[];favorites=cached?.favorites||[];
      selection=normalize(cached?.selection);metadataReady=!!cached;
      try{const remote=await request('/api/class-labels');labels=remote.labels;memberships=remote.memberships;favorites=remote.favorites||[];metadataReady=true;selection=normalize(cached?.selection);cacheStudio();}
      catch(error){if(!cached)onError('Class tags unavailable: '+error.message);}
      render();return;
    }
    const [remote,prefs]=await Promise.all([request('/api/class-labels'),request('/api/class-organizer-preferences/'+view)]);
    labels=remote.labels;memberships=remote.memberships;favorites=remote.favorites||[];revision=prefs.revision;
    selection=organizerSelection(unsynced?selection:prefs.value,labels,view);
    render();
  }
  function save(){
    if(studio){cacheStudio();return;}
    unsynced=true;
    const generation=++version,snapshot={...selection};
    saving=saving.then(async()=>{
      try{
        const ack=await write('/api/class-organizer-preferences/'+view,'PUT',{value:snapshot,expected_revision:revision});
        revision=ack.revision;if(version===generation){unsynced=false;syncError=false;host.querySelector('[data-retry-sync]')?.remove();}
      }catch(error){
        // Keep the selected filters; a fresh revision permits an explicit retry.
        try{revision=(await request('/api/class-organizer-preferences/'+view)).revision;}catch{}
        onError(error.message+' Your selection is preserved. Use Retry sync.');
        syncError=true;render();
      }
    });
  }
  function change(patch){if(metadataBusy||!beforeChange())return false;activePicker?.();selection=normalize({...selection,...patch});save();render();onChange(patch);return true;}
  const toggle=(values,value)=>values.includes(value)?values.filter(v=>v!==value):[...values,value];
  function render(){
    const focus=host.contains(document.activeElement)?document.activeElement.dataset.organizerFocus:null;
    host.replaceChildren();host.hidden=false;host.classList.add('class-organization-scope');
    if(studio){studioCleanup?.();studioCleanup=studioTagToolbar(host,{selection,labels,memberships,courses,favorites,change,disabled:metadataBusy});return;}
    const toolbar=document.createElement('div');toolbar.className='organizer-toolbar teaching-library-tag-filters';
    const group=document.createElement('div');group.className='organizer-tabs';group.setAttribute('role','group');group.setAttribute('aria-label','Class status');
    function filter(text,pressed,key,action){
      const node=button(text,action);node.className='secondary';node.dataset.organizerFocus=key;node.setAttribute('aria-pressed',String(pressed));return node;
    }
    group.append(filter('All',!selection.statuses.length,'all',()=>change({statuses:[]})));
    for(const [id,name] of [...(view==='teaching'?[['draft','Draft']]:[]),['published','Published'],['inactive','Inactive']]){
      group.append(filter(name,selection.statuses.includes(id),id,()=>change({statuses:toggle(selection.statuses,id)})));
    }
    toolbar.append(filter('☆ Favorites '+favorites.filter(id=>courses.some(c=>c.id===id)).length,selection.favoritesOnly,'favorite',()=>change({favoritesOnly:!selection.favoritesOnly})),group);
    host.append(toolbar);
    if(selection.statuses.includes('inactive')){
      const filters=document.createElement('div');filters.className='organizer-filters';
      const label=document.createElement('label');label.textContent='Inactive classes ended:';
      const range=document.createElement('select');range.setAttribute('aria-label','Inactive time range');range.dataset.organizerFocus='range';
      for(const [key,text] of [['30d','Last 30 days'],['3m','Last 3 months'],['6m','Last 6 months'],['12m','Last 12 months'],['24m','Last 2 years'],['all','Any time'],['custom','Custom date range']])range.append(option(key,text));
      range.value=selection.range;range.onchange=()=>{if(!change({range:range.value}))range.value=selection.range;};label.append(range);filters.append(label);
      if(selection.range==='custom')for(const [key,title] of [['from','End date from'],['to','End date through']]){
        const label=document.createElement('label'),input=document.createElement('input');input.type='date';input.value=selection[key];input.dataset.organizerFocus=key;input.setAttribute('aria-label',title);
        if(key==='from'&&selection.to)input.max=selection.to;if(key==='to'&&selection.from)input.min=selection.from;
        input.onchange=()=>{if(!input.checkValidity()||!change({[key]:input.value}))input.value=selection[key];};label.append(title,input);filters.append(label);
      }
      host.append(filters);
    }
    const tags=document.createElement('div');tags.className='organizer-toolbar teaching-library-tag-filters';tags.setAttribute('role','group');tags.setAttribute('aria-label','Filter by tags');
    const courseIds=new Set(courses.map(c=>c.id));
    for(const label of labels){
      const count=memberships.filter(m=>m.label_id===label.id&&courseIds.has(m.class_id)).length;
      const node=tagFilterButton({tag:label.name,count,key:label.id,selected:selection.tagIds.includes(label.id),onToggle:()=>change({tagIds:toggle(selection.tagIds,label.id)})});
      node.dataset.organizerFocus='tag:'+label.id;tags.append(node);
    }
    tags.append(button('Manage private labels',manage),button('Clear filters',()=>{if(metadataBusy||!beforeChange())return;onClearSearch();change({statuses:[],tagIds:[],favoritesOnly:false,range:'6m',from:'',to:''});}));host.append(tags);
    if(syncError){const retry=button('Retry sync',save);retry.dataset.retrySync='';toolbar.append(retry);}
    if(focus)[...host.querySelectorAll('[data-organizer-focus]')].find(el=>el.dataset.organizerFocus===focus)?.focus({preventScroll:true});
  }
  async function reloadLabels(){
    const remote=await request('/api/class-labels');labels=remote.labels;memberships=remote.memberships;favorites=remote.favorites||[];
    const next=normalize(selection);if(JSON.stringify(next)!==JSON.stringify(selection)){selection=next;save();}
    cacheStudio();render();onChange();
  }
  function manage(){
    if(metadataBusy||!beforeChange())return;
    activePicker?.();
    const dialog=document.createElement('dialog'),heading=document.createElement('h2'),list=document.createElement('div'),error=document.createElement('p');
    heading.textContent='Private class labels';error.setAttribute('role','alert');
    const run=async(action,success)=>{try{await action();await reloadLabels();success?.();error.textContent='';draw();}catch(e){error.textContent=e.message+' Your entered name is preserved.';try{await reloadLabels();}catch{}}};
    function draw(){
      list.replaceChildren();
      labels.forEach((label,index)=>{
        const row=document.createElement('div'),name=document.createElement('input');name.value=label.name;name.maxLength=80;name.setAttribute('aria-label','Label name');
        const reorder=offset=>{const ordered=[...labels];[ordered[index],ordered[index+offset]]=[ordered[index+offset],ordered[index]];return write('/api/class-labels/reorder','POST',{labels:ordered.map(({id,revision})=>({id,revision}))});};
        const up=button('Move up',()=>run(()=>reorder(-1))),down=button('Move down',()=>run(()=>reorder(1)));up.disabled=index===0;down.disabled=index===labels.length-1;
        row.append(name,button('Rename',()=>run(()=>write('/api/class-labels/'+label.id,'PATCH',{name:name.value,expected_revision:labels.find(l=>l.id===label.id)?.revision}))),up,down,
          button('Delete label',()=>{if(confirm('Delete this private label? Classes and access stay as they are.'))void run(()=>write('/api/class-labels/'+label.id,'DELETE',{expected_revision:labels.find(l=>l.id===label.id)?.revision}));}));list.append(row);
      });
    }
    const name=document.createElement('input');name.maxLength=80;name.setAttribute('aria-label','New label name');
    const close=button('Close',()=>dialog.close());
    dialog.append(heading,list,name,button('Create label',()=>run(()=>write('/api/class-labels','POST',{name:name.value,position:labels.length}),()=>{name.value='';})),error,close);
    dialog.className='class-label-dialog';dialog.addEventListener('close',()=>dialog.remove(),{once:true});document.body.append(dialog);draw();dialog.showModal();name.focus();
  }
  function assigned(course){return labels.filter(label=>memberships.some(m=>m.label_id===label.id&&m.class_id===course.id));}
  function openTagPicker(course,anchor){
    if(metadataBusy||studio&&!metadataReady||!beforeChange())return;
    activePicker?.();
    const original=assigned(course),expected=original.map(({id,revision})=>({id,revision}));
    let draft=original.map(l=>l.name),busy=false;
    const scope=document.createElement('div');scope.className='class-organization-scope';
    scope.innerHTML=tagPickerMarkup('class-tag',{noun:'class',placeholder:'e.g. ASL 101',popover:'manual'});
    document.body.append(scope);
    const controls=tagPickerElements(scope,'class-tag'),{pop,input,note}=controls;
    function draw(){
      renderTagPickerControls(controls,{known:labels.map(l=>l.name),draft,disabled:busy,changed:JSON.stringify(draft)!==JSON.stringify(original.map(l=>l.name)),onChange:tags=>{draft=tags;draw();}});
      controls.cancel.disabled=busy;
    }
    function close(){if(busy)return;if(pop.matches(':popover-open'))pop.hidePopover();scope.remove();activePicker=null;if(anchor.isConnected)anchor.focus({preventScroll:true});}
    activePicker=close;
    function add(raw){try{draft=addTagValues(draft,raw);input.value='';note.textContent='';draw();}catch(error){note.textContent=error.message;}}
    pop.onkeydown=event=>{if(event.key==='Escape'){event.preventDefault();close();}};
    bindTagPicker(controls,{onAdd:add,onCancel:close,onSave:()=>void saveTags()});
    async function saveTags(){
      if(busy||metadataBusy||!beforeChange())return;
      busy=metadataBusy=true;draw();
      try{await write('/api/class-labels/classes/'+encodeURIComponent(course.id)+'/tags','PUT',{tags:draft,expected_labels:expected});busy=false;close();await reloadLabels();}
      catch(error){note.textContent=error.message;onError(error.message);}
      finally{busy=metadataBusy=false;if(scope.isConnected)draw();else{if(studio)render();onChange();}}
    }
    draw();positionTagPopover(pop,anchor);
  }
  function resetToReveal(){return change({statuses:[],tagIds:[],favoritesOnly:false});}
  function associations(course){
    const row=document.createElement('div');row.className='class-organization-scope library-tag-row class-label-associations';
    renderTagRow(row,assigned(course).map(l=>l.name),{disabled:metadataBusy,onEdit:anchor=>openTagPicker(course,anchor)});return row;
  }
  function favorite(course){
    const node=document.createElement('button');
    return configureFavoriteButton(node,{favorite:favorites.includes(course.id),disabled:metadataBusy||studio&&!metadataReady,noun:'class',onToggle:async()=>{
      if(metadataBusy||!beforeChange())return;activePicker?.();metadataBusy=true;node.disabled=true;
      try{const result=await write('/api/class-labels/classes/'+encodeURIComponent(course.id)+'/favorite','PUT',{favorite:!favorites.includes(course.id)});
        favorites=result.favorite?[...new Set([...favorites,course.id])]:favorites.filter(id=>id!==course.id);cacheStudio();render();
      }catch(error){onError(error.message);}finally{metadataBusy=false;node.disabled=false;if(studio)render();onChange();}
    }});
  }
  function tagAction(course){const node=button('🏷',()=>openTagPicker(course,node));node.className='quiet small';node.disabled=metadataBusy||studio&&!metadataReady;node.title='Edit tags: '+course.name;node.setAttribute('aria-label',node.title);node.setAttribute('aria-haspopup','dialog');return node;}
  async function refreshMetadata(){if(!studio||metadataBusy||activePicker)return;try{const remote=await request('/api/class-labels');if(metadataBusy||activePicker)return;const nextFavorites=remote.favorites||[];const changed=!metadataReady||JSON.stringify([labels,memberships,favorites])!==JSON.stringify([remote.labels,remote.memberships,nextFavorites]);if(!changed)return;labels=remote.labels;memberships=remote.memberships;favorites=nextFavorites;metadataReady=true;selection=normalize(selection);cacheStudio();render();onChange();}catch{}}
  function setCourses(next){if(JSON.stringify(courses)===JSON.stringify(next))return;courses=next;if(studio){selection=normalize(selection);cacheStudio();render();}}
  return {load,associations,favorite,tagAction,setCourses,refreshMetadata,assigned,years:()=>studioYears(courses),get selection(){return selection;},setYear:year=>change({year}),resetToReveal,showDraft:()=>view==='teaching'&&change({statuses:['draft'],tagIds:[],favoritesOnly:false}),classes:()=>studio?studioOrganizedClasses(courses,selection,memberships,Date.now(),favorites):organizedClasses(courses,selection,memberships,Date.now(),favorites),get view(){return view;},badge(course){const span=document.createElement('span');span.className='content-badge';const count=openAssignmentCount(course);span.textContent=classFilterStatus(course)==='inactive'?`${count} open assignment${count===1?'':'s'}`:'';return span;}};
}
