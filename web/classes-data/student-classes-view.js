import {openClassArchiveExport} from '../class-archive-api.js';
import {refreshWithReleaseCheck} from '../release-guard.js';
import {studioConnectivity} from '../studio-connectivity.js';
// Student Classes view: read-only published/inactive class tree with personal tags & favorites.
// Shares the per-class student IndexedDB cache (student-studio-store.js) with Student Studio
// and persists personal tags/favorites separately (student-preferences-store.js).
import {createStudentStudioStore, STUDENT_SYNC_MAX_AGE_MS} from './student-studio-store.js';
import {projectStudentStudioData} from './student-studio-projection.js';
import {createStudentPreferencesStore,studentOrganizerData} from './student-preferences-store.js';
import {createClassOrganizer} from '../class-organizer-ui.js';
import {sortBrowserItems} from '../class-organization.js';
import {browserSortHeader,contentKindIcon,renderBrowserRows,jumpToClassYear,studentOutlineCells} from '../class-browser.js';
import {searchTeachingClasses,branchExpanded,setBranchExpanded} from '../cloud-portal-order.js';
import {classesScheduleRange} from '../schedule-summary.js';
import {scheduleStatus,nextScheduleBoundary} from '../../shared/classes-data/scheduling.js';
import {openStudioTab} from '../studio-tab.js';
import {cloneHtmlTemplate} from './views/controls.js';
import {classMatchSignature,renderSignature} from '../classes-render-reconcile.js';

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
    else params.set('unit_lesson',item.id);
  }
  params.set('from','classes');
  return '/studio?'+params.toString();
}

export function studentItemStatusBadge(item,course,now=Date.now()){
  const assignment=item.kind==='assignment'||item.is_assignment;
  const start=Math.max(course?.starts_at??-Infinity,item.effective_starts_at??item.release_at??item.starts_at??-Infinity);
  const status=scheduleStatus({start,due:assignment?item.ends_at:null,cutoff:assignment?item.closes_at:item.ends_at},now);
  return {label:{upcoming:'Upcoming',closed:'Closed',late:'Late',open:'Open'}[status],tone:{upcoming:'neutral',closed:'muted',late:'neutral',open:'open'}[status]};
}

export function studentClassesNextBoundary(courses,now=Date.now()){
  const dates=[];
  for(const course of courses||[]){
    dates.push(course.starts_at,course.ends_at);
    for(const unit of course.units||[]){
      dates.push(unit.starts_at,unit.ends_at);
      for(const item of [...(unit.lessons||[]),...(unit.assignments||[])])dates.push(item.starts_at,item.release_at,item.ends_at,item.closes_at);
    }
  }
  return nextScheduleBoundary(dates,now);
}

function configureStudentPageChrome({user,accountMenu,onManageTags,onRefresh}){
  document.body.classList.add('classes-student-mode');
  document.title='My Classes · ClipResponse';
  const heading=document.querySelector('.classes-title h1');
  if(heading)heading.textContent='My Classes';
  const section=document.querySelector('.classes-section');
  if(section)section.setAttribute('aria-label','Your classes');
  const backLink=$('classes-back');
  if(backLink instanceof HTMLAnchorElement){
    backLink.href='/studio?view=participating';
    backLink.setAttribute('aria-label','Close My Classes and return to Student Studio');
    backLink.title='Return to Student Studio';
  }
  if(user&&accountMenu){
    accountMenu.setUser(user,{teacher:false});
  }
  for(const id of ['add-class','add-class-from-library','save','discard-reload','correct','tools']){
    const node=$(id);
    if(node)node.hidden=true;
  }
  const teachingMenu=document.querySelector('.teaching-menu');
  if(teachingMenu instanceof HTMLElement)teachingMenu.hidden=true;
  const toolbar=$('classes-header-controls');
  const manageTagsBtn=button('Manage tags',onManageTags,'secondary classes-student-btn',false);
  manageTagsBtn.id='student-manage-tags';
  const refreshBtn=button('Refresh',onRefresh,'secondary classes-student-btn',false);
  refreshBtn.id='student-refresh';
  if(toolbar)toolbar.append(manageTagsBtn,refreshBtn);
  const conflictHost=el('div','classes-student-conflict-host');
  conflictHost.hidden=true;
  const dashboard=$('dashboard');
  if(dashboard)dashboard.prepend(conflictHost);
  return {conflictHost,dashboard,manageTagsBtn,refreshBtn};
}

export async function startStudentClasses({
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
  const {conflictHost,dashboard,manageTagsBtn,refreshBtn}=configureStudentPageChrome({
    user,
    accountMenu,
    onManageTags:()=>openTagManager(),
    onRefresh:()=>void refreshWithReleaseCheck(()=>refreshAll())
  });

  const openClasses=new Set(),openUnits=new Set(),searchClasses=new Map(),searchUnits=new Map();
  let projectedCourses=[],prefState=null,uiSelection=null,organizerReady=false,busy=false,loadChain=Promise.resolve();
  let latestClassSnapshot=null,boundaryTimer=null,disposed=false;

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
    else if(s.status==='pending-offline'||(s.dirty&&studioConnectivity.isOffline())){label='Tags saved locally · Offline';tone='warning';}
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
    const box=el('div','classes-class-alert');
    box.setAttribute('role','alert');
    const msg=el('span','',prefState.conflict.message||'Your tags and favorites were updated on another device. Local edits are preserved.');
    const actions=el('div','classes-class-alert-actions');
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

  function requireEditablePreferences(id){
    if(!projectedCourses.some(c=>c.id===id))throw new Error('Class is unavailable.');
    if(!canEditPrefs())throw new Error('Resolve the tag conflict before making further changes.');
  }
  const organizerOperations={
    getOrganization(){return studentOrganizerData(prefState?.preferences,uiSelection);},
    saveSelection(value){uiSelection=value;},
    async setTags(id,tags){
      requireEditablePreferences(id);
      await prefsStore.setClassTags(id,tags,{immediate:false});
    },
    async setFavorite(id,favorite){
      requireEditablePreferences(id);
      await prefsStore.setFavorite(id,favorite,{immediate:false});
      return {favorite};
    }
  };

  const organizer=createClassOrganizer({
    host:$('class-organizer'),
    operations:organizerOperations,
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

  let refreshQueued=false;
  function refreshOrganizer(){
    if(refreshQueued)return;
    refreshQueued=true;
    loadChain=loadChain.catch(()=>{}).then(async()=>{
      refreshQueued=false;
      await organizer.load(accountId,'participating',coursesWithTagNames());
      organizerReady=true;
      renderRows();
    }).catch(e=>onError(e?.message||'Could not update class organization.'));
  }

  function marked(node,yes){if(yes)node.classList.add('class-search-match');}

  function studentSchedule(kind,item,course){
    const label=classesScheduleRange(kind,item,course.schedule_timezone);
    const date=cloneHtmlTemplate('hierarchy-student-date-template');date.textContent=label==='Set dates'
      ? (kind==='assignment'?'No due date':kind==='class'?'No scheduled dates':'No end date')
      : label;return date;
  }

  const openStudentStudio=url=>openStudioTab(url,{
    accountId,
    onStatus:(message,info)=>{
      if(info?.isError)onError(message);
      else{onError('');setNotice(message);}
    }
  });

  function studentClassRow(course,expanded,toggle){
    const row=cloneHtmlTemplate('hierarchy-branch-row-template');row.classList.add('class-accordion-row');
    row.dataset.accordionId=course.id;
    const expander=row.querySelector('.accordion-toggle');expander.onclick=toggle;
    expander.dataset.classFocusKey='class:'+course.id;
    expander.setAttribute('aria-expanded',String(expanded));
    if(expanded)expander.setAttribute('aria-controls','class-panel-'+course.id);
    expander.title=(expanded?'Collapse to hide ':'Expand to show ')+'units';
    expander.setAttribute('aria-label',expander.title+' for '+course.title);

    const name=cloneHtmlTemplate('hierarchy-student-name-template');row.querySelector('.accordion-name').replaceWith(name);
    name.prepend(expander,contentKindIcon('class'));
    const titleBtn=name.querySelector('button.classes-student-title');titleBtn.textContent=course.title||course.name;titleBtn.onclick=toggle;
    titleBtn.setAttribute('aria-label',(expanded?'Collapse ':'Expand ')+(course.title||course.name));

    if(course.status==='future'){
      const badge=cloneHtmlTemplate('hierarchy-badge-template');badge.textContent='Upcoming';
      badge.dataset.tone='neutral';
      name.append(badge);
    }else if(course.status==='past'){
      const badge=cloneHtmlTemplate('hierarchy-badge-template');badge.textContent='Inactive';
      badge.dataset.tone='neutral';
      name.append(badge);
    }

    const favBtn=organizer.favorite(course);
    favBtn.disabled=!canEditPrefs();
    name.append(favBtn);

    const meta=row.querySelector('.class-row-metadata');
    meta.append(organizer.associations(course,null,{clickable:canEditPrefs(),showEditButton:true}));

    const actions=row.querySelector('.hierarchy-row-actions');
    const viewBtn=button('View in Studio',()=>openStudentStudio(studentStudioUrl({course})),'primary',false);
    viewBtn.setAttribute('aria-label','View '+(course.title||course.name)+' in Studio');
    actions.append(viewBtn,button('Export your work',()=>openClassArchiveExport({course,ownerId:String(accountId),getAccountId:()=>disposed?'':String(accountId)}),'secondary'));

    return studentOutlineCells(row,{name,schedule:studentSchedule('class',course,course),
      status:cloneHtmlTemplate('hierarchy-published-template'),actions,metadata:meta});
  }

  function studentUnitRow(unit,course,expanded,toggle){
    const row=cloneHtmlTemplate('hierarchy-branch-row-template');row.classList.add('unit-accordion-row');
    row.dataset.accordionId=unit.id;
    const expander=row.querySelector('.accordion-toggle');expander.onclick=toggle;
    expander.dataset.classFocusKey='unit:'+unit.id;
    expander.setAttribute('aria-expanded',String(expanded));
    if(expanded)expander.setAttribute('aria-controls','unit-panel-'+unit.id);
    expander.title=(expanded?'Collapse to hide ':'Expand to show ')+'lessons and assignments';
    expander.setAttribute('aria-label',expander.title+' for '+unit.title);

    const name=cloneHtmlTemplate('hierarchy-student-name-template');row.querySelector('.accordion-name').replaceWith(name);
    name.prepend(expander,contentKindIcon('unit'));
    const titleBtn=name.querySelector('button.classes-student-title');titleBtn.textContent=unit.title;titleBtn.onclick=toggle;

    row.querySelector('.class-row-metadata').remove();
    const actions=row.querySelector('.hierarchy-row-actions');
    const viewBtn=button('View in Studio',()=>openStudentStudio(studentStudioUrl({course,unit})),'secondary',false);
    viewBtn.setAttribute('aria-label','View '+unit.title+' in Studio');
    actions.append(viewBtn);

    return studentOutlineCells(row,{name,schedule:studentSchedule('unit',unit,course),
      status:cloneHtmlTemplate('hierarchy-published-template'),actions});
  }

  function studentContentRow(item,unit,course,match,now){
    const group=cloneHtmlTemplate('hierarchy-content-row-template'),row=group.firstElementChild;row.classList.add('classes-student-content-row');
    const name=row.querySelector('.content-outline-name');
    name.append(contentKindIcon(item.kind));
    const titleSpan=cloneHtmlTemplate('hierarchy-student-item-title-template');titleSpan.textContent=item.title;
    name.append(titleSpan);

    const statusInfo=studentItemStatusBadge(item,course,now);
    const pill=cloneHtmlTemplate('hierarchy-student-status-template');pill.textContent=statusInfo.label;
    pill.dataset.tone=statusInfo.tone;

    const actions=cloneHtmlTemplate('hierarchy-actions-template');
    const viewBtn=button('View in Studio',()=>openStudentStudio(studentStudioUrl({course,unit,item})),'secondary',false);
    viewBtn.setAttribute('aria-label','View '+item.title+' in Studio');
    actions.append(viewBtn);

    studentOutlineCells(row,{name,schedule:studentSchedule(item.kind,item,course),status:pill,actions});
    marked(row,match?.items.has(item.id));
    return group;
  }

  let renderNow=Date.now();
  function renderClassCard(match){
    const c=match.course;
    const searching=!!query();
    const expanded=branchExpanded(openClasses,searchClasses,c.id,searching,match.units.size>0);
    const card=cloneHtmlTemplate('hierarchy-class-card-template');card.classList.add('student-class','classes-student-class');card.classList.toggle('is-archived',c.status==='past');
    const toggle=()=>{setBranchExpanded(openClasses,searchClasses,c.id,searching,!expanded);renderRows();};
    const row=studentClassRow(c,expanded,toggle);
    marked(row,match.title);
    card.append(row);

    if(expanded){
      const panel=cloneHtmlTemplate('hierarchy-class-panel-template');
      panel.id='class-panel-'+c.id;
      const units=panel.querySelector('.teaching-units');
      const activeSort=organizer.sortFor('classes');
      for(const u of sortBrowserItems(c.units||[],activeSort,'units')){
        const m=match.units.get(u.id);
        const open=branchExpanded(openUnits,searchUnits,u.id,searching,!!m?.items.size);
        const box=cloneHtmlTemplate('hierarchy-unit-card-template');
        const toggleUnit=()=>{setBranchExpanded(openUnits,searchUnits,u.id,searching,!open);renderRows();};
        const ur=studentUnitRow(u,c,open,toggleUnit);
        marked(ur,m?.title);
        box.append(ur);
        if(open){
          const contents=cloneHtmlTemplate('hierarchy-unit-panel-template');
          contents.id='unit-panel-'+u.id;
          const list=contents.querySelector('.ordered-teaching-content');
          for(const item of sortBrowserItems(u.content_items||[],activeSort,'content')){
            list.append(studentContentRow(item,u,c,m,renderNow));
          }
          if(!(u.content_items||[]).length){
            list.append(el('p','empty-card','No published lessons or assignments in this unit yet.'));
          }
          box.append(contents);
        }
        units.append(box);
      }
      if(!(c.units||[]).length){
        units.append(el('p','empty-card','No published units in this class yet.'));
      }
      card.append(panel);
    }
    return card;
  }

  function renderRows(){
    const host=$('teaching-classes');
    if(!organizerReady||!host)return;
    renderNow=Date.now();
    const searching=!!query(),sort=organizer.sortFor('classes');
    const results=searchTeachingClasses(organizer.classes(),periods,query(),c=>c.tag_names||[]);
    const signatureFor=match=>{
      const c=match.course,expanded=branchExpanded(openClasses,searchClasses,c.id,searching,match.units.size>0);
      const unitExpanded=(u,m)=>branchExpanded(openUnits,searchUnits,u.id,searching,!!m?.items.size);
      const itemStates=expanded?(c.units||[]).filter(u=>unitExpanded(u,match.units.get(u.id))).map(u=>
        [u.id,(u.content_items||[]).map(item=>[item.id,studentItemStatusBadge(item,c,renderNow)])]):[];
      return classMatchSignature(match,{searching,expanded,unitExpanded,context:[accountId,sort,canEditPrefs(),organizer.rowRenderContext(c),itemStates]});
    };
    renderBrowserRows(host,results,renderClassCard,{studentOutline:true,scope:accountId,signatureFor,
      renderHeader:()=>browserSortHeader(organizer,'classes'),headerKey:renderSignature(sort),
      emptyMessage:query()?'No matching classes.':projectedCourses.length
        ?'No classes match your current filters. Clear filters to see all enrolled classes.'
        :'You are not enrolled in any published classes yet.'});
    const statusEl=$('class-search-status'),label=query()?`${results.length} matching class${results.length===1?'':'es'}`:'';
    if(statusEl&&statusEl.textContent!==label)statusEl.textContent=label;
  }

  function openTagManager(){
    if(!canEditPrefs()){
      onError('Resolve the tag conflict before managing personal tags.');
      return;
    }
    const dialog=el('dialog','classes-tag-manager-dialog');
    dialog.setAttribute('aria-label','Manage personal tags');

    const header=el('div','classes-tag-manager-header');
    header.append(el('h2','','Manage personal tags'));
    const closeBtn=button('Close',()=>dialog.close(),'secondary',false);
    header.append(closeBtn);

    const statusMsg=el('p','form-note');
    statusMsg.setAttribute('role','status');
    statusMsg.setAttribute('aria-live','polite');

    const createForm=el('form','classes-tag-create-form');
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

    const listHost=el('div','classes-tag-manager-list');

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
        const row=el('div','classes-tag-manager-row');
        const info=el('div','classes-tag-manager-info');
        info.append(el('strong','',tagName),el('span','form-note',`${usageCount} class${usageCount===1?'':'es'}`));
        const rowActions=el('div','classes-tag-manager-actions');

        const renameBtn=button('Rename',()=>{
          row.replaceChildren();
          const form=el('form','classes-tag-rename-form');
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
    if(disposed)return;
    latestClassSnapshot=snapshot;
    clearTimeout(boundaryTimer);
    const now=Date.now();
    const projected=projectStudentStudioData(snapshot?.courses||[],snapshot?.assets||[],now);
    projectedCourses=projected.classes_participating||[];
    const next=studentClassesNextBoundary(projectedCourses,now);
    if(next!==null)boundaryTimer=setTimeout(()=>applyClasses(latestClassSnapshot),Math.min(2147483647,Math.max(1,next-now)));
    if(dashboard)dashboard.hidden=false;
    renderOfflineReadiness();
    refreshOrganizer();
  }

  const SYNC_FOREGROUND_MAX_AGE_MS=15_000;
  async function refreshAll({maxAgeMs=0,silent=false}={}){
    if(busy)return;
    busy=true;
    if(!silent)onError('');
    renderPreferenceStatus();
    try{
      if(studioConnectivity.isOffline()){
        setNotice('Offline · Showing cached classes and local tags.');
        return;
      }
      if(!silent)setNotice('Syncing your classes and personal tags…');
      const [syncedClasses]=await Promise.all([
        classStore.sync({maxAgeMs}),
        prefsStore.sync()
      ]);
      applyClasses(syncedClasses);
      setNotice(`Showing ${projectedCourses.length} enrolled class${projectedCourses.length===1?'':'es'}.`);
    }catch(e){
      if(!silent){
        onError(e?.message||'Could not sync classes.');
        setNotice('Showing locally cached classes.');
      }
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
  const onConnectivityChange=()=>{
    if(studioConnectivity.isOffline()){onOffline();return;}
    renderPreferenceStatus();
    renderConflictBanner();
  };
  const onOnline=()=>{
    renderPreferenceStatus();
    renderConflictBanner();
    void refreshAll();
  };
  const unsubscribeClasses=classStore.subscribe?.(event=>{
    if(!event.changed)return;
    void classStore.hydrate().then(applyClasses).catch(error=>onError(error.message));
  });
  const onFocus=()=>{
    if(document.hidden||studioConnectivity.isOffline())return;
    void refreshAll({maxAgeMs:SYNC_FOREGROUND_MAX_AGE_MS,silent:true});
  };
  const onVisibility=()=>{
    if(document.visibilityState==='hidden')void prefsStore.flush();
    else{
      void classStore.hydrate().then(applyClasses).catch(error=>onError(error.message));
      if(!studioConnectivity.isOffline())void refreshAll({maxAgeMs:SYNC_FOREGROUND_MAX_AGE_MS,silent:true});
    }
  };
  const detachListeners=()=>{
    window.removeEventListener('offline',onOffline);
    window.removeEventListener('still-studio-connectivity-change',onConnectivityChange);
    window.removeEventListener('still-studio-online',onOnline);
    window.removeEventListener('focus',onFocus);
    document.removeEventListener('visibilitychange',onVisibility);
    window.removeEventListener('pagehide',onPageHide);
  };
  const onPageHide=()=>{
    if(disposed)return;
    disposed=true;clearTimeout(boundaryTimer);
    detachListeners();
    void prefsStore.flush();
    organizer.dispose();
    unsubscribeClasses?.();
    classStore.close();
    prefsStore.close();
  };
  window.addEventListener('offline',onOffline);
  window.addEventListener('still-studio-connectivity-change',onConnectivityChange);
  window.addEventListener('still-studio-online',onOnline);
  window.addEventListener('focus',onFocus);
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

  if(studioConnectivity.isOffline()){
    setNotice(projectedCourses.length||cachedClasses.lastSyncedAt
      ? `Offline · Showing ${projectedCourses.length} cached class${projectedCourses.length===1?'':'es'}.`
      : 'Offline with no cached classes yet. Open My Classes online once to sync.');
  }else{
    await refreshAll({maxAgeMs:STUDENT_SYNC_MAX_AGE_MS});
  }

  return {
    refresh:refreshAll,
    close(){
      onPageHide();
    }
  };
}
