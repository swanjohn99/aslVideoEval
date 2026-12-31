import {organizedClasses,organizerSelection,classFilterStatus,openAssignmentCount,relevantClassYears,nextSort,sortBrowserItems} from './class-organization.js';
import {addTagValues} from './collection-tag-model.js';
import {renderTagRow,positionTagPopover,tagFilterButton,configureFavoriteButton,createTagPicker,tagPickerElements,bindTagPicker,renderTagPickerControls} from './collection-tags.js';

import {cloneHtmlTemplate} from './classes-data/views/controls.js';
import {renderSignature} from './classes-render-reconcile.js';

const button=(text,click)=>{const node=cloneHtmlTemplate('organizer-filter-button-template');node.textContent=text;node.onclick=click;return node;};
export function createClassOrganizer({host,operations,onChange,onClearSearch=()=>{},beforeChange=()=>true,onError,inactiveOnly=false,hideStatuses=false,onJump=()=>{},publishedLabel=null}) {
  let account=null,view='teaching',labels=[],memberships=[],favorites=[],selection=organizerSelection(null,[],view),courses=[],order='desc',jumpYear='all';
  let saving=Promise.resolve(),unsynced=false,syncError=false,version=0,metadataBusy=false,activePicker=null;
  let renderedSignature=null,renderedChildren=[];
  let labelsByClassId=new Map(),countByLabelId=new Map();
  function rebuildIndexes(){
    const labelById=new Map(labels.map(l=>[l.id,l]));
    const courseIds=new Set(courses.map(c=>c.id));
    labelsByClassId=new Map();
    countByLabelId=new Map();
    for(const m of memberships){
      const label=labelById.get(m.label_id);
      if(!label)continue;
      let list=labelsByClassId.get(m.class_id);
      if(!list){list=[];labelsByClassId.set(m.class_id,list);}
      if(!list.includes(label))list.push(label);
      if(courseIds.has(m.class_id))countByLabelId.set(m.label_id,(countByLabelId.get(m.label_id)||0)+1);
    }
  }
  const resolveFavorites=remote=>view==='participating'&&courses.some(c=>c.student_organization)
    ?courses.filter(c=>c.student_organization?.favorite).map(c=>c.id)
    :remote.favorites||[];
  async function load(nextAccount,nextView,nextCourses){
    await saving;
    if(account!==nextAccount||view!==nextView){activePicker?.();account=nextAccount;view=nextView;unsynced=false;syncError=false;order='desc';jumpYear='all';version++;}
    courses=inactiveOnly?nextCourses.filter(c=>c.student_organization?.active===false):nextCourses;
    const remote=await operations.getOrganization();
    labels=remote.labels;memberships=remote.memberships;favorites=resolveFavorites(remote);
    rebuildIndexes();
    const rawSelection=inactiveOnly?{...selection,statuses:['inactive'],range:account===nextAccount&&selection.statuses.includes('inactive')?selection.range:'all'}:unsynced?selection:remote.selection;
    selection=organizerSelection(hideStatuses?{...rawSelection,statuses:[]}:rawSelection,labels,view);
    if(hideStatuses)selection={...selection,statuses:[]};
    render();
  }
  function save(){
    if(inactiveOnly)return;
    unsynced=true;
    const generation=++version,snapshot={...selection};
    saving=saving.then(async()=>{
      try{
        await operations.saveSelection(snapshot);
        if(version===generation){unsynced=false;syncError=false;host.querySelector('[data-retry-sync]')?.remove();renderedSignature=null;}
      }catch(error){
        // Keep the selected filters for an explicit retry.
        onError(error.message+' Your selection is preserved. Use Retry sync.');
        syncError=true;render();
      }
    });
  }
  function change(patch){if(metadataBusy||!beforeChange())return false;activePicker?.();jumpYear='all';selection=organizerSelection({...selection,...patch,...(inactiveOnly?{statuses:['inactive']}:hideStatuses?{statuses:[]}:{})},labels,view);if(hideStatuses)selection={...selection,statuses:[]};save();render();onChange();return true;}
  const toggle=(values,value)=>values.includes(value)?values.filter(v=>v!==value):[...values,value];
  const showStatusTabs=()=>!inactiveOnly&&!hideStatuses;
  const markFavoriteFilter=btn=>{if(hideStatuses)btn.setAttribute('data-testid','filter-library-favorites');};
  function render(){
    const relevantYears=selection.statuses.includes('inactive')?relevantClassYears(organizedClasses(courses,selection,memberships,Date.now(),favorites,order)):[];
    if(!relevantYears.includes(jumpYear))jumpYear='all';
    const signature=renderSignature([account,view,selection,jumpYear,syncError,labels,memberships,courses.map(c=>c.id),relevantYears]);
    host.hidden=false;host.classList.add('class-organization-scope');
    if(signature!=null&&signature===renderedSignature&&renderedChildren.length===host.children.length&&renderedChildren.every((node,i)=>host.children[i]===node))return;
    const focus=host.contains(document.activeElement)?document.activeElement.dataset.organizerFocus:null;
    host.replaceChildren();
    const toolbar=cloneHtmlTemplate('organizer-status-toolbar-template');
    const group=toolbar.querySelector('.organizer-tabs');
    function bindFilter(node,text,pressed,key,action){
      node.textContent=text;node.onclick=action;node.dataset.organizerFocus=key;node.setAttribute('aria-pressed',String(pressed));return node;
    }
    function filter(text,pressed,key,action){return bindFilter(cloneHtmlTemplate('organizer-filter-button-template'),text,pressed,key,action);}
    const favBtn=bindFilter(toolbar.querySelector('[data-organizer-focus="favorite"]'),'☆ Favorites',selection.favoritesOnly,'favorite',()=>change({favoritesOnly:!selection.favoritesOnly}));
    markFavoriteFilter(favBtn);
    if(!showStatusTabs())group.remove();
    else{
      bindFilter(group.querySelector('[data-organizer-focus="all"]'),'All',!selection.statuses.length,'all',()=>change({statuses:[]}));
      if(view!=='teaching')group.querySelector('[data-organizer-focus="draft"]').remove();
      for(const [id,name] of [...(view==='teaching'?[['draft','Draft']]:[]),['published',publishedLabel||(view==='participating'?'Active':'Published')],['inactive','Inactive']]){
        bindFilter(group.querySelector('[data-organizer-focus="'+id+'"]'),name,selection.statuses.includes(id),id,()=>change({statuses:toggle(selection.statuses,id)}));
      }
    }
    const retry=toolbar.querySelector('[data-retry-sync]');
    if(syncError)retry.onclick=save;else retry.remove();
    host.append(toolbar);
    if(selection.statuses.includes('inactive')){
      const periods=cloneHtmlTemplate('organizer-date-toolbar-template'),years=periods.querySelector('.organizer-year-buttons');
      function jump(year){
        if(metadataBusy||!beforeChange())return;
        jumpYear=year;
        renderedSignature=null;
        for(const control of years.querySelectorAll('button'))control.setAttribute('aria-pressed',String(control.dataset.year===year));
        onJump(year);
      }
      for(const year of relevantYears.length>1?['all',...relevantYears]:[]){
        const control=filter(year==='all'?'All periods':year,jumpYear===year,'year:'+year,()=>jump(year));
        control.dataset.year=year;
        control.title=year==='all'?'Scroll to the top without changing filters':'Jump to classes ending around '+year+' without filtering';
        control.disabled=year!=='all'&&selection.range==='custom'&&(year<selection.from.slice(0,4)||year>selection.to.slice(0,4));
        years.append(control);
      }
      if(!years.childElementCount)years.remove();
      const rangeButton=periods.querySelector('[data-organizer-focus="date-range"]');
      const pop=periods.querySelector('.organizer-date-popover'),form=pop.querySelector('form');
      const from=form.querySelector('[name="from"]'),to=form.querySelector('[name="to"]'),note=form.querySelector('[role="status"]');
      const cancel=form.querySelector('[data-cancel]'),apply=form.querySelector('[type="submit"]');
      rangeButton.onclick=()=>{
        if(metadataBusy||!beforeChange())return;
        if(activePicker&&activePicker()===false)return;
        from.value=selection.from;to.value=selection.to;note.textContent='';validate();
        positionTagPopover(pop,rangeButton);
        const rect=rangeButton.getBoundingClientRect();
        const top=Math.max(12,Math.round(rect.bottom+6));
        const availableBelow=window.innerHeight-top-12;
        if(availableBelow<180&&rect.top>availableBelow){
          const height=pop.offsetHeight;
          pop.style.top=Math.max(12,Math.round(rect.top-height-6))+'px';
          pop.style.maxHeight=Math.max(160,Math.round(rect.top-18))+'px';
        }else{
          pop.style.top=top+'px';
          pop.style.maxHeight=Math.max(160,Math.round(availableBelow))+'px';
        }
        from.focus({preventScroll:true});
      };
      cancel.onclick=()=>{pop.hidePopover();rangeButton.focus({preventScroll:true});};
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
      host.append(periods);
    }
    if(selection.statuses.includes('inactive')&&selection.range==='custom'){
      const active=cloneHtmlTemplate('organizer-active-date-template'),clear=active.querySelector('button');
      clear.textContent=selection.from+' – '+selection.to+' ×';clear.onclick=()=>{if(change({range:'all',from:'',to:''}))onJump('all');};
      clear.setAttribute('aria-label','Clear date filter '+selection.from+' to '+selection.to);host.append(active);
    }
    const tagHead=cloneHtmlTemplate('organizer-tag-heading-template');
    const disclosure=tagHead.querySelector('[data-organizer-focus="tags-disclosure"]');
    disclosure.textContent='Tags '+(selection.tagsExpanded?'▾':'▸');disclosure.onclick=()=>change({tagsExpanded:!selection.tagsExpanded});
    disclosure.setAttribute('aria-expanded',String(selection.tagsExpanded));
    const clear=tagHead.querySelector('[data-clear-tags]');clear.dataset.organizerFocus='clear-tags';clear.onclick=()=>change({tagIds:[]});clear.disabled=!selection.tagIds.length;
    const reset=tagHead.querySelector('[data-reset]');reset.dataset.organizerFocus='reset';reset.onclick=()=>{if(metadataBusy||!beforeChange())return;onClearSearch();change({statuses:[],tagIds:[],favoritesOnly:false,range:'all',from:'',to:''});};
    host.append(tagHead);
    const tags=cloneHtmlTemplate('organizer-tags-template');
    for(const label of labels){
      const selected=selection.tagIds.includes(label.id);
      if(!selection.tagsExpanded&&!selected)continue;
      const count=countByLabelId.get(label.id)||0;
      const node=selection.tagsExpanded?tagFilterButton({tag:label.name,count,key:label.id,selected,onToggle:()=>change({tagIds:toggle(selection.tagIds,label.id)})}):button(label.name+' ×',()=>change({tagIds:toggle(selection.tagIds,label.id)}));
      if(!selection.tagsExpanded){node.className='secondary';node.setAttribute('aria-label','Remove tag filter '+label.name);}
      node.dataset.organizerFocus='tag:'+label.id;tags.append(node);
    }
    if(!selection.tagsExpanded&&!selection.tagIds.length)tags.append(document.createTextNode('All tags'));
    host.append(tags);
    renderedSignature=signature;renderedChildren=Array.from(host.children);
    if(focus){const target=[...host.querySelectorAll('[data-organizer-focus]')].find(el=>el.dataset.organizerFocus===focus);(target||host.querySelector('[data-organizer-focus="tags-disclosure"]'))?.focus({preventScroll:true});}
  }
  async function reloadLabels(){
    const remote=await operations.getOrganization();labels=remote.labels;memberships=remote.memberships;favorites=resolveFavorites(remote);
    rebuildIndexes();
    const next=organizerSelection(selection,labels,view);if(JSON.stringify(next)!==JSON.stringify(selection)){selection=next;save();}
    render();onChange();
  }
  function assigned(course){return labelsByClassId.get(course.id)||[];}
  function openTagPicker(course,anchor){
    if(metadataBusy||!beforeChange())return;
    if(activePicker&&activePicker()===false)return;
    const original=assigned(course);
    let draft=original.map(l=>l.name),busy=false;
    const scope=cloneHtmlTemplate('organizer-tag-scope-template');
    scope.replaceChildren(createTagPicker('class-tag',{noun:view.startsWith('library')?'library entry':'class',placeholder:'e.g. ASL 101',popover:'manual'}));
    (host.closest('dialog')||document.body).append(scope);
    const controls=tagPickerElements(scope,'class-tag'),{pop,input,note}=controls;
    if(view.startsWith('library'))note.textContent='Select a tag to add it. Select a checked tag to remove it.';
    function draw(){
      renderTagPickerControls(controls,{known:labels.map(l=>l.name),draft,disabled:busy,changed:JSON.stringify(draft)!==JSON.stringify(original.map(l=>l.name)),onChange:tags=>{draft=tags;draw();}});
      controls.cancel.disabled=busy;
    }
    function close(discard=false){
      if(busy){note.textContent='Saving tags… Please wait before closing.';return false;}
      if(discard&&JSON.stringify(draft)!==JSON.stringify(original.map(l=>l.name))&&!confirm('Discard unsaved tag changes?'))return false;
      if(pop.matches(':popover-open'))pop.hidePopover();
      scope.remove();activePicker=null;
      if(anchor.isConnected)anchor.focus({preventScroll:true});
      return true;
    }
    activePicker=()=>close(true);
    function add(raw){try{draft=addTagValues(draft,raw);input.value='';note.textContent='';draw();}catch(error){note.textContent=error.message;}}
    pop.onkeydown=event=>{if(event.key==='Escape'){event.preventDefault();close(true);}};
    bindTagPicker(controls,{onAdd:add,onCancel:()=>close(true),onSave:()=>void saveTags()});
    async function saveTags(){
      if(busy||metadataBusy||!beforeChange())return;
      busy=metadataBusy=true;draw();note.textContent='Saving tags… Please wait before closing.';
      try{
        const saved=await operations.setTags(course.id,[...draft]);
        if(saved===false){note.textContent='Could not save tags. Your edits are retained. Try again.';return;}
        busy=false;close();await reloadLabels();
      }
      catch(error){note.textContent=error.message;onError(error.message);}
      finally{busy=metadataBusy=false;if(scope.isConnected)draw();else onChange();}
    }
    draw();positionTagPopover(pop,anchor);
  }
  function resetToReveal(){return change({statuses:[],tagIds:[],favoritesOnly:false});}
  function mountTags(course,scope){
    const prefix='class-settings-tag',original=assigned(course);
    let draft=original.map(l=>l.name),baseline=[...draft],busy=false,disposed=false,command=null;
    scope.dataset.embeddedTags='true';scope.classList.add('class-organization-scope');
    scope.replaceChildren(createTagPicker(prefix,{noun:'class',placeholder:'e.g. ASL 101',inline:true}));
    const controls=tagPickerElements(scope,prefix),{input,note}=controls;
    const changed=()=>JSON.stringify(draft)!==JSON.stringify(baseline)||!!input.value.trim();
    function draw(){renderTagPickerControls(controls,{known:labels.map(l=>l.name),draft,disabled:busy||!!command,changed:JSON.stringify(draft)!==JSON.stringify(baseline),onChange:tags=>{draft=tags;draw();}});controls.cancel.disabled=busy||!!command;controls.cancel.textContent='Reset tags';if(command&&!busy){controls.save.disabled=false;controls.save.textContent='Retry save';}else controls.save.textContent='Save tags';}
    function add(raw){try{draft=addTagValues(draft,raw);input.value='';note.textContent='';draw();}catch(error){note.textContent=error.message;}}
    bindTagPicker(controls,{onAdd:add,onCancel:()=>{draft=[...baseline];input.value='';note.textContent='';draw();},onSave:()=>void saveTags()});
    async function saveTags(){
      if(busy||metadataBusy||disposed)return;
      if(input.value.trim()){note.textContent='Add the entered tag before saving.';return;}
      busy=metadataBusy=true;draw();
      if(!command)command=[...draft];
      try{
        await operations.setTags(course.id,command);
        await reloadLabels();command=null;
        const saved=assigned(course);baseline=saved.map(l=>l.name);draft=[...baseline];note.textContent='Tags saved.';
      }catch(error){if(error.status)command=null;note.textContent=error.message+' Your tag edits are retained.';}
      finally{busy=metadataBusy=false;if(!disposed){draw();onChange();}}
    }
    draw();
    return {focus(){input.focus();scope.scrollIntoView({block:'nearest'});},canLeave(){if(busy||command){note.textContent='Finish or retry saving tags first.';return false;}return !changed()||confirm('Discard unsaved tag changes?');},canSaveOther(){if(busy||command||changed()){note.textContent='Save or reset tag changes before saving other class settings.';scope.scrollIntoView({block:'nearest'});return false;}return true;},dispose(){disposed=true;scope.replaceChildren();}};
  }
  function associations(course,onEdit,{clickable=false,showEditButton=true}={}){
    const row=cloneHtmlTemplate('organizer-tag-associations-template');
    renderTagRow(row,assigned(course).map(l=>l.name),{disabled:metadataBusy,clickable,showEditButton,onEdit:anchor=>onEdit?onEdit():openTagPicker(course,anchor)});return row;
  }
  function favorite(course){
    const node=cloneHtmlTemplate('organizer-favorite-template');
    return configureFavoriteButton(node,{favorite:favorites.includes(course.id),disabled:metadataBusy,noun:'class',onToggle:async()=>{
      if(metadataBusy||!beforeChange())return;activePicker?.();metadataBusy=true;node.disabled=true;
      try{const result=await operations.setFavorite(course.id,!favorites.includes(course.id));
        favorites=result.favorite?[...new Set([...favorites,course.id])]:favorites.filter(id=>id!==course.id);render();
      }catch(error){onError(error.message);}finally{metadataBusy=false;node.disabled=false;onChange();}
    }});
  }
  function includeStatus(status){
    const {statuses}=selection;
    if(view!=='teaching'||hideStatuses||!statuses.length||statuses.includes(status))return false;
    return change({statuses:[...statuses,status]});
  }
  function showDraft(){
    if(view!=='teaching'||hideStatuses)return false;
    const alreadyDraft=selection.statuses.length===1&&selection.statuses[0]==='draft';
    return change({statuses:['draft']})&&!alreadyDraft;
  }
  return {load,assigned,rowRenderContext(course){return {account,view,tags:assigned(course),favorite:favorites.includes(course.id),metadataBusy};},dispose(){activePicker?.();renderedSignature=null;renderedChildren=[];host.replaceChildren();},associations,mountTags,favorite,resetToReveal,showDraft,includeStatus,sortFor:level=>selection.sort[level],setSort:(level,key)=>change({sort:{...selection.sort,[level]:nextSort(selection.sort[level],key)}}),sortItems:(items,level)=>sortBrowserItems(items,selection.sort[level],level),classes:()=>sortBrowserItems(organizedClasses(courses,selection,memberships,Date.now(),favorites,order),selection.sort.classes,'classes'),get view(){return view;},badge(course){const span=document.createElement('span');span.className='content-badge';const count=openAssignmentCount(course);span.textContent=classFilterStatus(course)==='inactive'?`${count} open assignment${count===1?'':'s'}`:'';return span;}};
}
