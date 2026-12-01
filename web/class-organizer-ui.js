import {organizedClasses,organizerSelection,organizationStatus,openAssignmentCount} from './class-organization.js';
import {renderTagRow,renderTagChoices,addTagValues,positionTagPopover,tagFilterButton,configureFavoriteButton} from './collection-tags.js';

const button=(text,click)=>{const node=document.createElement('button');node.type='button';node.textContent=text;node.onclick=click;return node;};
const option=(value,text)=>Object.assign(document.createElement('option'),{value,textContent:text});
export function createClassOrganizer({host,request,onChange,onClearSearch=()=>{},beforeChange=()=>true,onError}) {
  let account=null,view='teaching',labels=[],memberships=[],favorites=[],selection=organizerSelection(null,[],view),revision=0,courses=[];
  let saving=Promise.resolve(),unsynced=false,syncError=false,version=0,metadataBusy=false;
  const write=(path,method,body)=>request(path,{method,body:JSON.stringify({...body,client_request_id:crypto.randomUUID()})});
  async function load(nextAccount,nextView,nextCourses){
    await saving;
    if(account!==nextAccount||view!==nextView){account=nextAccount;view=nextView;unsynced=false;syncError=false;version++;}
    courses=nextCourses;
    const [remote,prefs]=await Promise.all([request('/api/class-labels'),request('/api/class-organizer-preferences/'+view)]);
    labels=remote.labels;memberships=remote.memberships;favorites=remote.favorites||[];revision=prefs.revision;
    selection=organizerSelection(unsynced?selection:prefs.value,labels,view);
    render();
  }
  function save(){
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
  function change(patch){if(!beforeChange())return false;selection=organizerSelection({...selection,...patch},labels,view);save();render();onChange();return true;}
  const toggle=(values,value)=>values.includes(value)?values.filter(v=>v!==value):[...values,value];
  function render(){
    const focus=host.contains(document.activeElement)?document.activeElement.dataset.organizerFocus:null;
    host.replaceChildren();host.hidden=false;host.classList.add('class-organization-scope');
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
    tags.append(button('Manage private labels',manage),button('Clear filters',()=>{if(!beforeChange())return;onClearSearch();change({statuses:[],tagIds:[],favoritesOnly:false,range:'6m',from:'',to:''});}));host.append(tags);
    if(syncError){const retry=button('Retry sync',save);retry.dataset.retrySync='';toolbar.append(retry);}
    if(focus)[...host.querySelectorAll('[data-organizer-focus]')].find(el=>el.dataset.organizerFocus===focus)?.focus({preventScroll:true});
  }
  async function reloadLabels(){
    const remote=await request('/api/class-labels');labels=remote.labels;memberships=remote.memberships;favorites=remote.favorites||[];
    const next=organizerSelection(selection,labels,view);if(JSON.stringify(next)!==JSON.stringify(selection)){selection=next;save();}
    render();onChange();
  }
  function manage(){
    if(!beforeChange())return;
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
    if(metadataBusy||!beforeChange())return;
    const original=assigned(course),expected=original.map(({id,revision})=>({id,revision}));
    let draft=original.map(l=>l.name),busy=false;
    const scope=document.createElement('div');scope.className='class-organization-scope';
    const pop=document.createElement('div');pop.className='library-tag-popover';pop.setAttribute('popover','manual');pop.setAttribute('role','dialog');pop.setAttribute('aria-label','Edit tags');
    pop.innerHTML='<div class="library-tag-popover-heading"><strong>Tags</strong><span data-count></span></div><div class="teaching-library-existing-tags" role="group" aria-label="Assign tags to class"></div><label>New tags</label><div class="teaching-library-new-tag"><input placeholder="e.g. ASL 101" aria-label="New tags, comma separated"><button type="button" class="secondary" data-add>Add</button></div><p class="form-note" role="alert"></p><div class="library-tag-popover-footer"><button type="button" class="secondary" data-cancel>Cancel</button><button type="button" class="primary" data-save>Save tags</button></div>';
    scope.append(pop);document.body.append(scope);
    const existing=pop.querySelector('.teaching-library-existing-tags'),input=pop.querySelector('input'),note=pop.querySelector('[role=alert]'),saveButton=pop.querySelector('[data-save]');
    function draw(){
      renderTagChoices(existing,{known:labels.map(l=>l.name),draft,disabled:busy,onChange:tags=>{draft=tags;draw();}});
      pop.querySelector('[data-count]').textContent=draft.length+' / 12';
      saveButton.disabled=busy||JSON.stringify(draft)===JSON.stringify(original.map(l=>l.name));
      input.disabled=busy;pop.querySelector('[data-add]').disabled=busy;pop.querySelector('[data-cancel]').disabled=busy;
    }
    function close(){if(busy)return;if(pop.matches(':popover-open'))pop.hidePopover();scope.remove();anchor.focus({preventScroll:true});}
    function add(){try{draft=addTagValues(draft,input.value);input.value='';note.textContent='';draw();}catch(error){note.textContent=error.message;}}
    pop.querySelector('[data-add]').onclick=add;input.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();add();}};
    pop.querySelector('[data-cancel]').onclick=close;pop.onkeydown=event=>{if(event.key==='Escape'){event.preventDefault();close();}};
    saveButton.onclick=async()=>{
      if(busy||metadataBusy||!beforeChange())return;
      busy=metadataBusy=true;draw();
      try{await write('/api/class-labels/classes/'+encodeURIComponent(course.id)+'/tags','PUT',{tags:draft,expected_labels:expected});busy=false;close();await reloadLabels();}
      catch(error){note.textContent=error.message;onError(error.message);}
      finally{busy=metadataBusy=false;if(scope.isConnected)draw();}
    };
    draw();positionTagPopover(pop,anchor);
  }
  function associations(course){
    const row=document.createElement('div');row.className='class-organization-scope library-tag-row class-label-associations';
    renderTagRow(row,assigned(course).map(l=>l.name),{disabled:metadataBusy,onEdit:anchor=>openTagPicker(course,anchor)});return row;
  }
  function favorite(course){
    const node=document.createElement('button');
    return configureFavoriteButton(node,{favorite:favorites.includes(course.id),disabled:metadataBusy,noun:'class',onToggle:async()=>{
      if(metadataBusy||!beforeChange())return;metadataBusy=true;node.disabled=true;
      try{const result=await write('/api/class-labels/classes/'+encodeURIComponent(course.id)+'/favorite','PUT',{favorite:!favorites.includes(course.id)});
        favorites=result.favorite?[...new Set([...favorites,course.id])]:favorites.filter(id=>id!==course.id);render();onChange();
      }catch(error){onError(error.message);}finally{metadataBusy=false;node.disabled=false;onChange();}
    }});
  }
  return {load,associations,favorite,showDraft:()=>view==='teaching'&&change({statuses:['draft'],tagIds:[],favoritesOnly:false}),classes:()=>organizedClasses(courses,selection,memberships,Date.now(),favorites),get view(){return view;},badge(course){const span=document.createElement('span');span.className='content-badge';const count=openAssignmentCount(course);span.textContent=organizationStatus(course)==='inactive'?`${count} open assignment${count===1?'':'s'}`:'';return span;}};
}
