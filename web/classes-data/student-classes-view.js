// Student Classes2 view: read-only published/inactive class tree with personal tags & favorites.
// Shares the per-class student IndexedDB cache (student-studio-store.js) with Student Studio
// and persists personal tags/favorites separately (student-preferences-store.js).
import {createStudentStudioStore} from './student-studio-store.js';
import {projectStudentStudioData} from './student-studio-projection.js';
import {createStudentPreferencesStore,studentOrganizerData} from './student-preferences-store.js';
import {createClassOrganizer} from '../class-organizer-ui.js';
import {sortBrowserItems} from '../class-organization.js';
import {browserSortHeader,contentKindIcon,renderBrowserRows,jumpToClassYear} from '../class-browser.js';
import {searchTeachingClasses,branchExpanded,setBranchExpanded} from '../cloud-portal-order.js';
import {classes2ScheduleRange} from '../schedule-summary.js';
import {openStudioTab} from '../studio-tab.js';

const $=id=>document.getElementById(id);
const el=(tag,cls='',value='')=>{const n=document.createElement(tag);if(cls)n.className=cls;if(value)n.textContent=value;return n;};
const button=(label,fn,cls='secondary',disabled=false)=>{const b=el('button',cls,label);b.type='button';b.disabled=disabled;b.onclick=fn;return b;};
const periods=new Set(['current','past','future','archived','inactive']);

export function studentStudioUrl({course,unit=null,item=null}={}){
  if(!course?.id)return '/studio?view=participating';
  const params=new URLSearchParams({view:'participating',class:course.id});
  if(unit?.id)params.set('unit',unit.id);
  if(item?.id){
    if(item.kind==='assignment'||item.is_assignment)params.set('assignment',item.id);
    else params.set('lesson',item.id);
  }
  params.set('from','classes2');
  return '/studio?'+params.toString();
}

export function studentItemStatusBadge(item,course,now=Date.now()){
  if(course?.status==='future')return {label:'Upcoming',tone:'neutral'};
  if(item.kind==='assignment'||item.is_assignment){
    if(item.scheduled||(item.release_at!=null&&item.release_at>now))return {label:'Upcoming',tone:'neutral'};
    if(item.closed||(item.closes_at!=null&&now>=item.closes_at))return {label:'Closed',tone:'muted'};
    return {label:'Open',tone:'open'};
  }
  const start=item.effective_starts_at??item.starts_at??0;
  if(start>now)return {label:'Upcoming',tone:'neutral'};
  if(item.ends_at!=null&&now>=item.ends_at)return {label:'Closed',tone:'muted'};
  return {label:'Open',tone:'open'};
}

export async function startStudentClasses2({
  accountId,
  user=null,
  accountMenu=null,
  onError=()=>{},
  setNotice=()=>{},
  saveStatusEl=null,
  saveLabelEl=null,
  saveTimeEl=null,
  offlineReadinessEl=null,
  isOfflineShellReady=()=>false,
  studioStore=null,
  preferencesStore=null
}){
  document.body.classList.add('classes2-student-mode');
  document.title='My Classes · ClipResponse';
  const heading=document.querySelector('.classes-title h1');
  if(heading)heading.textContent='My Classes';
  const section=document.querySelector('.classes-section');
  if(section)section.setAttribute('aria-label','Your classes');
  const backLink=$('classes-back');
  if(backLink){
    backLink.href='/studio?view=participating';
    backLink.setAttribute('aria-label','Close My Classes and return to Student Studio');
    backLink.title='Return to Student Studio';
  }
  if(user&&accountMenu){
    accountMenu.setUser(user,{teacher:false});
  }

  // Hide teacher-only controls cleanly.
  for(const id of ['add-class','save','discard-reload','correct','tools']){
    const node=$(id);
    if(node)node.hidden=true;
  }
  const teachingMenu=document.querySelector('.teaching-menu');
  if(teachingMenu)teachingMenu.hidden=true;

  const toolbar=$('classes-header-controls');
  const manageTagsBtn=button('Manage tags',()=>openTagManager(),'secondary classes2-student-btn',false);
  manageTagsBtn.id='student-manage-tags';
  const refreshBtn=button('Refresh',()=>void refreshAll(),'secondary classes2-student-btn',false);
  refreshBtn.id='student-refresh';
  if(toolbar)toolbar.append(manageTagsBtn,refreshBtn);

  const conflictHost=el('div','classes2-student-conflict-host');
  conflictHost.hidden=true;
  const dashboard=$('dashboard');
  if(dashboard)dashboard.prepend(conflictHost);

  const openClasses=new Set(),openUnits=new Set(),searchClasses=new Map(),searchUnits=new Map();
  let projectedCourses=[],prefState=null,uiSelection=null,uiSelectionRev=0,organizerReady=false,busy=false,loadChain=Promise.resolve();

  const classStore=studioStore||createStudentStudioStore({accountId,origin:location.origin});
  const prefsStore=preferencesStore||createStudentPreferencesStore({
    accountId,
    origin:location.origin,
    onChange:next=>{
      prefState=next;
      renderPreferenceStatus();
      renderConflictBanner();
      refreshOrganizer();
    },
    onError:err=>onError(err?.message||'Could not save personal tags.')
  });

  const query=()=>$('class-search')?.value?.trim()||'';
  const canEditPrefs=()=>Boolean(prefState&&!prefState.conflict);

  function coursesWithTagNames(){
    const tags=prefState?.preferences?.tags||{};
    const classTags=prefState?.preferences?.classTags||{};
    return projectedCourses.map(course=>({
      ...course,
      tag_names:(classTags[course.id]||[]).map(id=>tags[id]).filter(Boolean)
    }));
  }

  function renderOfflineReadiness(){
    if(!offlineReadinessEl)return;
    offlineReadinessEl.hidden=false;
    offlineReadinessEl.textContent=isOfflineShellReady()
      ? 'Ready for offline browsing and personal tag edits (page and assets cached).'
      : 'Offline mode not ready yet. Open this page online once to cache its assets.';
  }

  function renderPreferenceStatus(){
    if(!saveStatusEl||!saveLabelEl)return;
    const s=prefState;
    let label='',tone='neutral';
    if(!s){label='';}
    else if(s.status==='saving'){label='Saving tags…';}
    else if(s.conflict){label='Tag conflict · Local changes kept';tone='warning';}
    else if(s.status==='pending-offline'||(s.dirty&&navigator.onLine===false)){label='Tags saved locally · Offline';tone='warning';}
    else if(s.status==='error'&&s.dirty){label='Tag save pending · Retry when online';tone='warning';}
    else if(s.dirty){label='Saving tags…';}
    else if(s.status==='saved'||s.revision>0){label='Tags saved';tone='success';}
    saveLabelEl.textContent=label;
    saveStatusEl.dataset.tone=tone;
    saveStatusEl.hidden=!label;
    if(saveTimeEl){
      saveTimeEl.textContent=label&&Number.isSafeInteger(s?.updatedAt)
        ? 'Updated '+new Date(s.updatedAt).toLocaleString()
        : '';
      saveTimeEl.hidden=!saveTimeEl.textContent;
    }
    manageTagsBtn.disabled=busy||Boolean(s?.conflict);
    refreshBtn.disabled=busy||navigator.onLine===false;
  }

  function renderConflictBanner(){
    conflictHost.replaceChildren();
    if(!prefState?.conflict){
      conflictHost.hidden=true;
      return;
    }
    conflictHost.hidden=false;
    const box=el('div','classes2-class-alert');
    box.setAttribute('role','alert');
    const msg=el('span','',prefState.conflict.message||'Your tags and favorites were updated on another device. Local edits are preserved.');
    const actions=el('div','classes2-class-alert-actions');
    const reloadBtn=button('Discard local changes and load latest',async()=>{
      if(!confirm('Discard your unsaved tag and favorite changes and load the latest version from the server?'))return;
      busy=true;renderPreferenceStatus();
      try{
        onError('');
        await prefsStore.discardAndReload();
        setNotice('Loaded the latest personal tags and favorites.');
      }catch(e){
        onError(e?.message||'Could not load latest tags.');
      }finally{
        busy=false;renderPreferenceStatus();
      }
    },'primary',busy||navigator.onLine===false);
    actions.append(reloadBtn);
    box.append(msg,actions);
    conflictHost.append(box);
  }

  async function studentOrganizerRequest(path,options={}){
    const method=options.method||'GET',body=options.body?JSON.parse(options.body):{};
    if(path==='/api/class-labels'&&method==='GET'){
      return studentOrganizerData(prefState?.preferences,uiSelection);
    }
    if(path==='/api/class-organizer-preferences/participating'){
      if(method==='GET')return {revision:uiSelectionRev,value:uiSelection||studentOrganizerData(prefState?.preferences,null).selection};
      if(method==='PUT'){
        uiSelection=body.value;
        return {revision:++uiSelectionRev,value:uiSelection};
      }
    }
    const match=/^\/api\/class-labels\/classes\/([^/]+)\/(tags|favorite)$/.exec(path);
    if(match&&method==='PUT'){
      const id=decodeURIComponent(match[1]);
      if(!projectedCourses.some(c=>c.id===id))throw new Error('Class is unavailable.');
      if(!canEditPrefs())throw new Error('Resolve the tag conflict before making further changes.');
      if(match[2]==='tags'){
        await prefsStore.setClassTags(id,body.tags||[],{immediate:false});
        return {tags:body.tags||[]};
      }
      await prefsStore.setFavorite(id,Boolean(body.favorite),{immediate:false});
      return {favorite:Boolean(body.favorite)};
    }
    throw new Error('Unsupported Student Classes 2 operation.');
  }

  const organizer=createClassOrganizer({
    host:$('class-organizer'),
    request:studentOrganizerRequest,
    publishedLabel:'Published',
    onChange:()=>renderRows(),
    onClearSearch:()=>{
      if($('class-search'))$('class-search').value='';
      searchClasses.clear();
      searchUnits.clear();
    },
    onError,
    onJump:year=>jumpToClassYear($('teaching-classes'),year)
  });

  function refreshOrganizer(){
    loadChain=loadChain.catch(()=>{}).then(async()=>{
      await organizer.load(accountId,'participating',coursesWithTagNames());
      organizerReady=true;
      renderRows();
    }).catch(e=>onError(e?.message||'Could not update class organization.'));
  }

  function marked(node,yes){if(yes)node.classList.add('class-search-match');}

  function studentClassRow(course,expanded,toggle){
    const row=el('div','accordion-row class-accordion-row');
    row.dataset.accordionId=course.id;
    const expander=button('',toggle,'accordion-toggle');
    const chevron=el('span','chevron','›');
    chevron.setAttribute('aria-hidden','true');
    expander.append(chevron);
    expander.dataset.classFocusKey='class:'+course.id;
    expander.setAttribute('aria-expanded',String(expanded));
    if(expanded)expander.setAttribute('aria-controls','class-panel-'+course.id);
    expander.title=(expanded?'Collapse to hide ':'Expand to show ')+'units';
    expander.setAttribute('aria-label',expander.title+' for '+course.title);

    const name=el('div','accordion-name');
    name.append(contentKindIcon('class'));
    const titleBtn=button(course.title||course.name,toggle,'secondary accordion-name-button classes2-student-title',false);
    titleBtn.setAttribute('aria-label',(expanded?'Collapse ':'Expand ')+(course.title||course.name));
    name.append(titleBtn);

    if(course.status==='future'){
      const badge=el('span','classes2-class-badge','Upcoming');
      badge.dataset.tone='neutral';
      name.append(badge);
    }else if(course.status==='past'){
      const badge=el('span','classes2-class-badge','Inactive');
      badge.dataset.tone='neutral';
      name.append(badge);
    }

    const favBtn=organizer.favorite(course);
    favBtn.disabled=!canEditPrefs();
    name.append(favBtn);

    const meta=el('div','class-row-metadata');
    meta.append(organizer.associations(course,null,{clickable:canEditPrefs(),showEditButton:true}));
    const dateLabel=classes2ScheduleRange('class',course,course.schedule_timezone);
    if(dateLabel){
      meta.append(el('span','classes2-student-date',dateLabel));
    }

    const actions=el('div','hierarchy-row-actions');
    const viewBtn=button('View in Studio',()=>openStudioTab(studentStudioUrl({course})),'primary',false);
    viewBtn.setAttribute('aria-label','View '+(course.title||course.name)+' in Studio');
    actions.append(viewBtn);

    row.append(expander,name,meta,actions);
    return row;
  }

  function studentUnitRow(unit,course,expanded,toggle){
    const row=el('div','accordion-row unit-accordion-row');
    row.dataset.accordionId=unit.id;
    const expander=button('',toggle,'accordion-toggle');
    const chevron=el('span','chevron','›');
    chevron.setAttribute('aria-hidden','true');
    expander.append(chevron);
    expander.dataset.classFocusKey='unit:'+unit.id;
    expander.setAttribute('aria-expanded',String(expanded));
    if(expanded)expander.setAttribute('aria-controls','unit-panel-'+unit.id);
    expander.title=(expanded?'Collapse to hide ':'Expand to show ')+'lessons and assignments';
    expander.setAttribute('aria-label',expander.title+' for '+unit.title);

    const name=el('div','accordion-name');
    name.append(contentKindIcon('unit'));
    const titleBtn=button(unit.title,toggle,'secondary accordion-name-button classes2-student-title',false);
    name.append(titleBtn);

    const meta=el('div','schedule-controls');
    const dateLabel=classes2ScheduleRange('unit',unit,course.schedule_timezone);
    if(dateLabel)meta.append(el('span','classes2-student-date',dateLabel));

    const actions=el('div','hierarchy-row-actions');
    const viewBtn=button('View in Studio',()=>openStudioTab(studentStudioUrl({course,unit})),'secondary',false);
    viewBtn.setAttribute('aria-label','View '+unit.title+' in Studio');
    actions.append(viewBtn);

    row.append(expander,name,meta,actions);
    return row;
  }

  function studentContentRow(item,unit,course,match){
    const group=el('div','ordered-content-group');
    const row=el('div','ordered-content-row classes2-student-content-row');
    const name=el('div','content-outline-name');
    name.append(contentKindIcon(item.kind));
    const titleSpan=el('span','classes2-student-item-title',item.title);
    name.append(titleSpan);

    const statusInfo=studentItemStatusBadge(item,course);
    if(statusInfo){
      const pill=el('span','classes2-student-status',statusInfo.label);
      pill.dataset.tone=statusInfo.tone;
      name.append(pill);
    }

    const meta=el('div','schedule-controls');
    const dateLabel=classes2ScheduleRange(item.kind,item,course.schedule_timezone);
    if(dateLabel)meta.append(el('span','classes2-student-date',dateLabel));

    const actions=el('div','hierarchy-row-actions');
    const viewBtn=button('View in Studio',()=>openStudioTab(studentStudioUrl({course,unit,item})),'secondary',false);
    viewBtn.setAttribute('aria-label','View '+item.title+' in Studio');
    actions.append(viewBtn);

    row.append(name,meta,actions);
    marked(row,match?.items.has(item.id));
    group.append(row);
    return group;
  }

  function renderClassCard(match){
    const c=match.course;
    const searching=!!query();
    const expanded=branchExpanded(openClasses,searchClasses,c.id,searching,match.units.size>0);
    const card=el('article','cloud-class teaching-class classes2-student-class'+(c.status==='past'?' is-archived':''));
    const toggle=()=>{setBranchExpanded(openClasses,searchClasses,c.id,searching,!expanded);renderRows();};
    const row=studentClassRow(c,expanded,toggle);
    marked(row,match.title);
    card.append(row);

    if(expanded){
      const panel=el('div','class-expanded-panel');
      panel.id='class-panel-'+c.id;
      const units=el('div','teaching-units');
      const activeSort=organizer.sortFor('classes');
      for(const u of sortBrowserItems(c.units||[],activeSort,'units')){
        const m=match.units.get(u.id);
        const open=branchExpanded(openUnits,searchUnits,u.id,searching,!!m?.items.size);
        const box=el('section','teaching-unit');
        const toggleUnit=()=>{setBranchExpanded(openUnits,searchUnits,u.id,searching,!open);renderRows();};
        const ur=studentUnitRow(u,c,open,toggleUnit);
        marked(ur,m?.title);
        box.append(ur);
        if(open){
          const contents=el('div','unit-expanded-panel');
          contents.id='unit-panel-'+u.id;
          const list=el('div','ordered-teaching-content');
          for(const item of sortBrowserItems(u.content_items||[],activeSort,'content')){
            list.append(studentContentRow(item,u,c,m));
          }
          if(!(u.content_items||[]).length){
            list.append(el('p','empty-card','No published lessons or assignments in this unit yet.'));
          }
          contents.append(list);
          box.append(contents);
        }
        units.append(box);
      }
      if(!(c.units||[]).length){
        units.append(el('p','empty-card','No published units in this class yet.'));
      }
      panel.append(units);
      card.append(panel);
    }
    return card;
  }

  function renderRows(){
    const host=$('teaching-classes');
    if(!organizerReady||!host)return;
    const results=searchTeachingClasses(organizer.classes(),periods,query(),c=>c.tag_names||[]);
    renderBrowserRows(host,results,renderClassCard,{preserveScheduleLabels:true});
    if(results.length)host.prepend(browserSortHeader(organizer,'classes'));
    if(!results.length){
      host.append(el('p','empty-card',query()
        ? 'No matching classes.'
        : projectedCourses.length
          ? 'No classes match your current filters. Clear filters to see all enrolled classes.'
          : 'You are not enrolled in any published classes yet.'));
    }
    const statusEl=$('class-search-status');
    if(statusEl)statusEl.textContent=query()?`${results.length} matching class${results.length===1?'':'es'}`:'';
  }

  function openTagManager(){
    if(!canEditPrefs()){
      onError('Resolve the tag conflict before managing personal tags.');
      return;
    }
    const dialog=el('dialog','classes2-tag-manager-dialog');
    dialog.setAttribute('aria-label','Manage personal tags');

    const header=el('div','classes2-tag-manager-header');
    header.append(el('h2','','Manage personal tags'));
    const closeBtn=button('Close',()=>dialog.close(),'secondary',false);
    header.append(closeBtn);

    const statusMsg=el('p','form-note');
    statusMsg.setAttribute('role','status');
    statusMsg.setAttribute('aria-live','polite');

    const createForm=el('form','classes2-tag-create-form');
    const createLabel=el('label','','New tag name');
    const createInput=el('input');
    createInput.type='text';
    createInput.placeholder='e.g. University, Review later';
    createInput.maxLength=80;
    createInput.required=true;
    createLabel.append(createInput);
    const createBtn=button('Add tag',()=>{},'primary',false);
    createBtn.type='submit';
    createForm.append(createLabel,createBtn);

    const listHost=el('div','classes2-tag-manager-list');

    function renderTagList(){
      listHost.replaceChildren();
      const prefs=prefsStore.snapshot().preferences;
      const entries=Object.entries(prefs.tags).sort((a,b)=>a[1].localeCompare(b[1]));
      if(!entries.length){
        listHost.append(el('p','form-note','No personal tags yet. Add a tag above to organize your classes.'));
        return;
      }
      for(const [tagId,tagName] of entries){
        const usageCount=Object.values(prefs.classTags).filter(ids=>ids.includes(tagId)).length;
        const row=el('div','classes2-tag-manager-row');
        const info=el('div','classes2-tag-manager-info');
        info.append(el('strong','',tagName),el('span','form-note',`${usageCount} class${usageCount===1?'':'es'}`));
        const rowActions=el('div','classes2-tag-manager-actions');

        const renameBtn=button('Rename',()=>{
          row.replaceChildren();
          const form=el('form','classes2-tag-rename-form');
          const input=el('input');
          input.type='text';
          input.value=tagName;
          input.maxLength=80;
          input.setAttribute('aria-label','New name for '+tagName);
          const saveBtn=button('Save',()=>{},'primary',false);
          saveBtn.type='submit';
          const cancelBtn=button('Cancel',()=>renderTagList(),'secondary',false);
          form.onsubmit=async event=>{
            event.preventDefault();
            statusMsg.textContent='';
            try{
              await prefsStore.renameTag(tagId,input.value,{immediate:true});
              statusMsg.textContent=`Renamed tag to "${input.value.trim()}".`;
              renderTagList();
            }catch(e){
              statusMsg.textContent=e.message;
            }
          };
          form.append(input,saveBtn,cancelBtn);
          row.append(form);
          input.focus();
          input.select();
        },'secondary',false);

        const deleteBtn=button('Delete',async()=>{
          const promptText=usageCount>0
            ? `Delete tag "${tagName}"? It will be removed from ${usageCount} class${usageCount===1?'':'es'}.`
            : `Delete tag "${tagName}"?`;
          if(!confirm(promptText))return;
          statusMsg.textContent='';
          try{
            await prefsStore.deleteTag(tagId,{immediate:true});
            statusMsg.textContent=`Deleted tag "${tagName}".`;
            renderTagList();
          }catch(e){
            statusMsg.textContent=e.message;
          }
        },'secondary',false);

        rowActions.append(renameBtn,deleteBtn);
        row.append(info,rowActions);
        listHost.append(row);
      }
    }

    createForm.onsubmit=async event=>{
      event.preventDefault();
      statusMsg.textContent='';
      try{
        const created=await prefsStore.createTag(createInput.value,{immediate:true});
        createInput.value='';
        statusMsg.textContent=`Added tag "${created.name}".`;
        renderTagList();
      }catch(e){
        statusMsg.textContent=e.message;
      }
    };

    dialog.append(header,createForm,statusMsg,listHost);
    dialog.addEventListener('close',()=>dialog.remove());
    document.body.append(dialog);
    renderTagList();
    if(typeof dialog.showModal==='function')dialog.showModal();
    else dialog.setAttribute('open','');
    createInput.focus();
  }

  function applyClasses(snapshot){
    const projected=projectStudentStudioData(snapshot?.courses||[],snapshot?.assets||[]);
    projectedCourses=projected.classes_participating||[];
    if(dashboard)dashboard.hidden=false;
    renderOfflineReadiness();
    refreshOrganizer();
  }

  async function refreshAll(){
    if(busy)return;
    busy=true;
    onError('');
    renderPreferenceStatus();
    try{
      if(navigator.onLine===false){
        setNotice('Offline · Showing cached classes and local tags.');
        return;
      }
      setNotice('Syncing your classes and personal tags…');
      const [syncedClasses]=await Promise.all([
        classStore.sync(),
        prefsStore.sync()
      ]);
      applyClasses(syncedClasses);
      setNotice(`Showing ${projectedCourses.length} enrolled class${projectedCourses.length===1?'':'es'}.`);
    }catch(e){
      onError(e?.message||'Could not sync classes.');
      setNotice('Showing locally cached classes.');
    }finally{
      busy=false;
      renderPreferenceStatus();
    }
  }

  // Wire search and lifecycle events.
  const searchInput=$('class-search');
  if(searchInput){
    searchInput.oninput=()=>{searchClasses.clear();searchUnits.clear();renderRows();};
  }
  const onOffline=()=>{
    renderPreferenceStatus();
    renderConflictBanner();
    setNotice('Offline · Showing cached classes. Tag edits save locally and sync when reconnected.');
  };
  const onOnline=()=>{
    renderPreferenceStatus();
    renderConflictBanner();
    void refreshAll();
  };
  const onVisibility=()=>{
    if(document.visibilityState==='hidden')void prefsStore.flush();
  };
  const onPageHide=()=>{
    void prefsStore.flush();
    organizer.dispose();
    classStore.close();
    prefsStore.close();
  };
  window.addEventListener('offline',onOffline);
  window.addEventListener('online',onOnline);
  document.addEventListener('visibilitychange',onVisibility);
  window.addEventListener('pagehide',onPageHide);

  // Local-first startup: hydrate IndexedDB first, then sync when online.
  setNotice('Opening cached classes…');
  const [cachedClasses,cachedPrefs]=await Promise.all([
    classStore.hydrate(),
    prefsStore.hydrate()
  ]);
  prefState=cachedPrefs;
  renderPreferenceStatus();
  renderConflictBanner();
  applyClasses(cachedClasses);

  if(navigator.onLine===false){
    setNotice(projectedCourses.length
      ? `Offline · Showing ${projectedCourses.length} cached class${projectedCourses.length===1?'':'es'}.`
      : 'Offline with no cached classes yet. Open My Classes online once to sync.');
  }else{
    await refreshAll();
  }

  return {
    refresh:refreshAll,
    close(){
      window.removeEventListener('offline',onOffline);
      window.removeEventListener('online',onOnline);
      document.removeEventListener('visibilitychange',onVisibility);
      window.removeEventListener('pagehide',onPageHide);
      onPageHide();
    }
  };
}
