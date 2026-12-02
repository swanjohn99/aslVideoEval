import {organizedClasses,organizerSelection,classFilterStatus,openAssignmentCount,classEndDate,nextSort,sortBrowserItems} from './class-organization.js';
import {addTagValues} from './collection-tag-model.js';
import {renderTagRow,positionTagPopover,tagFilterButton,configureFavoriteButton,tagPickerMarkup,tagPickerElements,bindTagPicker,renderTagPickerControls} from './collection-tags.js';

const button=(text,click)=>{const node=document.createElement('button');node.type='button';node.textContent=text;node.onclick=click;return node;};
export function createClassOrganizer({host,request,onChange,onClearSearch=()=>{},beforeChange=()=>true,onError,inactiveOnly=false,onStudentPreference=null,onJump=()=>{}}) {
  let account=null,view='teaching',labels=[],memberships=[],favorites=[],selection=organizerSelection(null,[],view),revision=0,courses=[],order='desc',jumpYear='all';
  let saving=Promise.resolve(),unsynced=false,syncError=false,version=0,metadataBusy=false,activePicker=null,tagResize=null;
  const write=(path,method,body)=>request(path,{method,body:JSON.stringify({...body,client_request_id:crypto.randomUUID()})});
  async function load(nextAccount,nextView,nextCourses){
    await saving;
    if(account!==nextAccount||view!==nextView){activePicker?.();account=nextAccount;view=nextView;unsynced=false;syncError=false;order='desc';jumpYear='all';version++;}
    courses=inactiveOnly?nextCourses.filter(c=>c.student_organization?.active===false):nextCourses;
    const [remote,prefs]=await Promise.all([request('/api/class-labels'),request('/api/class-organizer-preferences/'+view)]);
    labels=remote.labels;memberships=remote.memberships;favorites=view==='participating'?courses.filter(c=>c.student_organization?.favorite).map(c=>c.id):remote.favorites||[];revision=prefs.revision;
    selection=organizerSelection(inactiveOnly?{...selection,statuses:['inactive'],range:account===nextAccount&&selection.statuses.includes('inactive')?selection.range:'all'}:unsynced?selection:prefs.value,labels,view);
    render();
  }
  function save(){
    if(inactiveOnly)return;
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
  function change(patch){if(metadataBusy||!beforeChange())return false;activePicker?.();jumpYear='all';selection=organizerSelection({...selection,...patch,...(inactiveOnly?{statuses:['inactive']}: {})},labels,view);save();render();onChange();return true;}
  const toggle=(values,value)=>values.includes(value)?values.filter(v=>v!==value):[...values,value];
  function render(){
    const focus=host.contains(document.activeElement)?document.activeElement.dataset.organizerFocus:null;
    tagResize?.disconnect();tagResize=null;host.replaceChildren();host.hidden=false;host.classList.add('class-organization-scope');
    const toolbar=document.createElement('div');toolbar.className='organizer-toolbar teaching-library-tag-filters';
    const group=document.createElement('div');group.className='organizer-tabs';group.setAttribute('role','group');group.setAttribute('aria-label','Class status');
    function filter(text,pressed,key,action){
      const node=button(text,action);node.className='secondary';node.dataset.organizerFocus=key;node.setAttribute('aria-pressed',String(pressed));return node;
    }
    if(!inactiveOnly)group.append(filter('All',!selection.statuses.length,'all',()=>change({statuses:[]})));
    if(!inactiveOnly)for(const [id,name] of [...(view==='teaching'?[['draft','Draft']]:[]),['published',view==='participating'?'Active':'Published'],['inactive','Inactive']]){
      group.append(filter(name,selection.statuses.includes(id),id,()=>change({statuses:toggle(selection.statuses,id)})));
    }
    toolbar.append(filter('☆ Favorites',selection.favoritesOnly,'favorite',()=>change({favoritesOnly:!selection.favoritesOnly})));if(!inactiveOnly)toolbar.append(group);
    host.append(toolbar);
    const periods=document.createElement('div');periods.className='organizer-semesters organizer-date-toolbar';periods.setAttribute('role','group');periods.setAttribute('aria-label','Class date navigation and sorting');
    if(selection.statuses.includes('inactive')){
      const years=document.createElement('div');years.className='organizer-year-buttons';years.setAttribute('role','group');years.setAttribute('aria-label','Jump to end year (does not filter)');
      function jump(year){
        if(metadataBusy||!beforeChange())return;
        jumpYear=year;
        for(const control of years.querySelectorAll('button'))control.setAttribute('aria-pressed',String(control.dataset.year===year));
        onJump(year);
      }
      const relevantYears=[...new Set(organizedClasses(courses,selection,memberships,Date.now(),favorites,order).filter(course=>classFilterStatus(course)==='inactive').map(course=>classEndDate(course).slice(0,4)).filter(Boolean))].sort((a,b)=>b.localeCompare(a)).slice(0,5);
      if(!relevantYears.includes(jumpYear))jumpYear='all';
      for(const year of relevantYears.length>1?['all',...relevantYears]:[]){
        const control=filter(year==='all'?'All periods':year,jumpYear===year,'year:'+year,()=>jump(year));
        control.dataset.year=year;
        control.title=year==='all'?'Scroll to the top without changing filters':'Jump to classes ending around '+year+' without filtering';
        control.disabled=year!=='all'&&selection.range==='custom'&&(year<selection.from.slice(0,4)||year>selection.to.slice(0,4));
        years.append(control);
      }
      if(years.childElementCount)periods.append(years);
      const rangeButton=button('Enter date range',()=>{
        if(metadataBusy||!beforeChange())return;
        activePicker?.();
        from.value=selection.from;to.value=selection.to;note.textContent='';validate();
        positionTagPopover(pop,rangeButton);from.focus({preventScroll:true});
      });rangeButton.className='secondary';rangeButton.dataset.organizerFocus='date-range';rangeButton.setAttribute('aria-haspopup','dialog');rangeButton.setAttribute('aria-expanded','false');
      const pop=document.createElement('div');pop.className='library-tag-popover organizer-date-popover';pop.setAttribute('popover','auto');pop.setAttribute('role','dialog');pop.setAttribute('aria-label','Filter by class end date');
      const form=document.createElement('form'),heading=document.createElement('strong');heading.textContent='Filter by class end date';
      const description=document.createElement('p');description.className='form-note';description.textContent='Show classes with a scheduled end date within this period.';
      const fields=document.createElement('div');fields.className='organizer-date-fields';
      function dateInput(text){const label=document.createElement('label'),input=document.createElement('input');input.type='date';input.required=true;input.setAttribute('aria-label',text);label.append(document.createTextNode(text),input);fields.append(label);return input;}
      const from=dateInput('From'),to=dateInput('To');
      const note=document.createElement('p');note.className='form-note';note.setAttribute('role','status');
      const actions=document.createElement('div');actions.className='library-tag-popover-footer';
      const cancel=button('Cancel',()=>{pop.hidePopover();rangeButton.focus({preventScroll:true});});cancel.className='secondary';
      const apply=button('Apply filter',()=>{});apply.type='submit';apply.className='primary';
      function validate(){
        const invalid=!!(from.value&&to.value&&from.value>to.value);
        note.textContent=invalid?'End date must be on or after start date.':'';
        apply.disabled=!from.value||!to.value||invalid||!from.validity.valid||!to.validity.valid;
      }
      from.oninput=to.oninput=validate;
      form.onsubmit=event=>{
        event.preventDefault();validate();if(apply.disabled)return;
        if(change({range:'custom',from:from.value,to:to.value})){if(pop.matches(':popover-open'))pop.hidePopover();onJump('all');}
      };
      pop.addEventListener('toggle',()=>rangeButton.setAttribute('aria-expanded',String(pop.matches(':popover-open'))));
      actions.append(cancel,apply);form.append(heading,description,fields,note,actions);pop.append(form);
      periods.append(rangeButton,pop);
    }
    if(periods.childElementCount)host.append(periods);
    if(selection.statuses.includes('inactive')&&selection.range==='custom'){
      const active=document.createElement('div');active.className='organizer-active-date';
      const clear=button(selection.from+' – '+selection.to+' ×',()=>{if(change({range:'all',from:'',to:''}))onJump('all');});
      clear.className='secondary';clear.dataset.organizerFocus='clear-date';clear.setAttribute('aria-label','Clear date filter '+selection.from+' to '+selection.to);active.append(clear);host.append(active);
    }
    const tagHead=document.createElement('div');tagHead.className='organizer-tag-heading';
    const disclosure=button('Tags '+(selection.tagsExpanded?'▾':'▸'),()=>change({tagsExpanded:!selection.tagsExpanded}));
    disclosure.className='secondary';disclosure.dataset.organizerFocus='tags-disclosure';disclosure.setAttribute('aria-expanded',String(selection.tagsExpanded));
    const clear=button('Clear tags',()=>change({tagIds:[]}));clear.className='quiet';clear.disabled=!selection.tagIds.length;
    const reset=button('Clear filters',()=>{if(metadataBusy||!beforeChange())return;onClearSearch();change({statuses:[],tagIds:[],favoritesOnly:false,range:'all',from:'',to:''});});reset.className='quiet';
    tagHead.append(disclosure,clear,reset);host.append(tagHead);
    const tags=document.createElement('div');tags.className='organizer-toolbar teaching-library-tag-filters';tags.setAttribute('role','group');tags.setAttribute('aria-label','Filter by tags');
    const courseIds=new Set(courses.map(c=>c.id));
    for(const label of labels){
      const selected=selection.tagIds.includes(label.id);
      if(!selection.tagsExpanded&&!selected)continue;
      const count=memberships.filter(m=>m.label_id===label.id&&courseIds.has(m.class_id)).length;
      const node=selection.tagsExpanded?tagFilterButton({tag:label.name,count,key:label.id,selected,onToggle:()=>change({tagIds:toggle(selection.tagIds,label.id)})}):button(label.name+' ×',()=>change({tagIds:toggle(selection.tagIds,label.id)}));
      if(!selection.tagsExpanded){node.className='secondary';node.setAttribute('aria-label','Remove tag filter '+label.name);}
      node.dataset.organizerFocus='tag:'+label.id;tags.append(node);
    }
    if(!selection.tagsExpanded&&!selection.tagIds.length)tags.append(document.createTextNode('All tags'));
    host.append(tags);
    if(syncError){const retry=button('Retry sync',save);retry.dataset.retrySync='';toolbar.append(retry);}
    if(focus){const target=[...host.querySelectorAll('[data-organizer-focus]')].find(el=>el.dataset.organizerFocus===focus);(target||host.querySelector('[data-organizer-focus="tags-disclosure"]'))?.focus({preventScroll:true});}
  }
  async function reloadLabels(){
    const remote=await request('/api/class-labels');labels=remote.labels;memberships=remote.memberships;favorites=view==='participating'?courses.filter(c=>c.student_organization?.favorite).map(c=>c.id):remote.favorites||[];
    const next=organizerSelection(selection,labels,view);if(JSON.stringify(next)!==JSON.stringify(selection)){selection=next;save();}
    render();onChange();
  }
  function assigned(course){return labels.filter(label=>memberships.some(m=>m.label_id===label.id&&m.class_id===course.id));}
  function openTagPicker(course,anchor){
    if(metadataBusy||!beforeChange())return;
    activePicker?.();
    const original=assigned(course),expected=original.map(({id,revision})=>({id,revision}));
    let draft=original.map(l=>l.name),busy=false;
    const scope=document.createElement('div');scope.className='class-organization-scope';
    scope.innerHTML=tagPickerMarkup('class-tag',{noun:'class',placeholder:'e.g. ASL 101',popover:'manual'});
    (host.closest('dialog')||document.body).append(scope);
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
      finally{busy=metadataBusy=false;if(scope.isConnected)draw();else onChange();}
    }
    draw();positionTagPopover(pop,anchor);
  }
  function resetToReveal(){return change({statuses:[],tagIds:[],favoritesOnly:false});}
  function mountTags(course,scope){
    const prefix='class-settings-tag',original=assigned(course);
    let draft=original.map(l=>l.name),baseline=[...draft],expected=original.map(({id,revision})=>({id,revision})),busy=false,disposed=false,command=null;
    scope.dataset.embeddedTags='true';scope.classList.add('class-organization-scope');
    scope.innerHTML=tagPickerMarkup(prefix,{noun:'class',placeholder:'e.g. ASL 101',inline:true});
    const controls=tagPickerElements(scope,prefix),{input,note}=controls;
    const changed=()=>JSON.stringify(draft)!==JSON.stringify(baseline)||!!input.value.trim();
    function draw(){renderTagPickerControls(controls,{known:labels.map(l=>l.name),draft,disabled:busy||!!command,changed:JSON.stringify(draft)!==JSON.stringify(baseline),onChange:tags=>{draft=tags;draw();}});controls.cancel.disabled=busy||!!command;controls.cancel.textContent='Reset tags';if(command&&!busy){controls.save.disabled=false;controls.save.textContent='Retry save';}else controls.save.textContent='Save tags';}
    function add(raw){try{draft=addTagValues(draft,raw);input.value='';note.textContent='';draw();}catch(error){note.textContent=error.message;}}
    bindTagPicker(controls,{onAdd:add,onCancel:()=>{draft=[...baseline];input.value='';note.textContent='';draw();},onSave:()=>void saveTags()});
    async function saveTags(){
      if(busy||metadataBusy||disposed)return;
      if(input.value.trim()){note.textContent='Add the entered tag before saving.';return;}
      busy=metadataBusy=true;draw();
      if(!command)command=JSON.stringify({tags:draft,expected_labels:expected,client_request_id:crypto.randomUUID()});
      try{
        await request('/api/class-labels/classes/'+encodeURIComponent(course.id)+'/tags',{method:'PUT',body:command});
        await reloadLabels();command=null;
        const saved=assigned(course);baseline=saved.map(l=>l.name);draft=[...baseline];expected=saved.map(({id,revision})=>({id,revision}));note.textContent='Tags saved.';
      }catch(error){if(error.status)command=null;note.textContent=error.message+' Your tag edits are retained.';}
      finally{busy=metadataBusy=false;if(!disposed){draw();onChange();}}
    }
    draw();
    return {focus(){input.focus();scope.scrollIntoView({block:'nearest'});},canLeave(){if(busy||command){note.textContent='Finish or retry saving tags first.';return false;}return !changed()||confirm('Discard unsaved tag changes?');},canSaveOther(){if(busy||command||changed()){note.textContent='Save or reset tag changes before saving other class settings.';scope.scrollIntoView({block:'nearest'});return false;}return true;},dispose(){disposed=true;scope.replaceChildren();}};
  }
  function associations(course,onEdit,{clickable=false,showEditButton=true}={}){
    const row=document.createElement('div');row.className='class-organization-scope library-tag-row class-label-associations';
    renderTagRow(row,assigned(course).map(l=>l.name),{disabled:metadataBusy,clickable,showEditButton,onEdit:anchor=>onEdit?onEdit():openTagPicker(course,anchor)});return row;
  }
  function favorite(course){
    const node=document.createElement('button');
    return configureFavoriteButton(node,{favorite:favorites.includes(course.id),disabled:metadataBusy,noun:'class',onToggle:async()=>{
      if(metadataBusy||!beforeChange())return;activePicker?.();metadataBusy=true;node.disabled=true;
      try{const result=view==='participating'&&onStudentPreference?await onStudentPreference(course,{favorite:!course.student_organization?.favorite}):await write('/api/class-labels/classes/'+encodeURIComponent(course.id)+'/favorite','PUT',{favorite:!favorites.includes(course.id)});
        favorites=result.favorite?[...new Set([...favorites,course.id])]:favorites.filter(id=>id!==course.id);render();
      }catch(error){onError(error.message);}finally{metadataBusy=false;node.disabled=false;onChange();}
    }});
  }
  return {load,assigned,dispose(){activePicker?.();tagResize?.disconnect();host.replaceChildren();},associations,mountTags,favorite,resetToReveal,showDraft:()=>view==='teaching'&&change({statuses:['draft'],tagIds:[],favoritesOnly:false}),sortFor:level=>selection.sort[level],setSort:(level,key)=>change({sort:{...selection.sort,[level]:nextSort(selection.sort[level],key)}}),sortItems:(items,level)=>sortBrowserItems(items,selection.sort[level],level),classes:()=>sortBrowserItems(organizedClasses(courses,selection,memberships,Date.now(),favorites,order),selection.sort.classes,'classes'),get view(){return view;},badge(course){const span=document.createElement('span');span.className='content-badge';const count=openAssignmentCount(course);span.textContent=classFilterStatus(course)==='inactive'?`${count} open assignment${count===1?'':'s'}`:'';return span;}};
}
