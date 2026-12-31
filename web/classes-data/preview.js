import {createLibraryCatalog} from './library-catalog.js';
import {openLibraryPicker} from '../class-library-ui.js';
import {createClassStore,teacherClassNamespace} from './workspace-store.js';
import {createClassesAdapter} from './classes-adapter.js';
import {request,createPreviewTransport,prepareClassSave} from './preview-transport.js';
import {CLASSES_OFFLINE_ACCOUNT_MARKER,resolveClassesShellSession} from './classes-shell-session.js';
import {studioConnectivity} from '../studio-connectivity.js';
import {registerClassesOffline} from './offline-shell.js';
import {refreshWithReleaseCheck} from '../release-guard.js';
import {createClassOrganizer} from '../class-organizer-ui.js';
import {classFilterStatus,sortBrowserItems,teacherGraceWarnings,teacherClassBoundary} from '../class-organization.js';
import {browserSortHeader,decorateMenuIcons,renderBrowserRows,jumpToClassYear} from '../class-browser.js';
import {searchTeachingClasses,findCurrentClassNameMatch} from '../cloud-portal-order.js';
import {classesOutlineSchedule} from '../schedule-summary.js';
import {formatDetachConfirmation} from '../../shared/classes-data/instructional-permissions.js';
import {protectedContentChanged} from '../../shared/classes-data/protected-instructions.js';
import {isCanonicalQuizAssignment} from '../../shared/classes-data/studio-records.js';
import {classifyDirectAssignmentEdit,formatSplitWarningCopy,formatSplitReminderCopy,formatBlockedSplitCopy} from '../../shared/classes-data/assignment-split-policy.js';
import {createRowMenu,createAddNodeMenu} from './hierarchy-ui.js';
import {ADD_TO_LIBRARY_LABEL,runAddToLibrary,addToLibraryChoice,detachNodeChoice,duplicateNodeChoice,deleteNodeChoice,openInstructionalNodeDialog,addClassFromLibraryAction,finalizeAdditiveInsertion} from './instructional-actions.js';
import {createTreeExpansionState,renderHierarchyBranchRow,renderHierarchyContentRow,renderHierarchyItemsPanel,renderHierarchyUnitCard,renderHierarchyRootPanel} from './instructional-tree.js';
import {isPendingStagedSplitReplacement,launchClassesAuthoringSource,resolveClassesAuthoringSource,resolveClassesNodePermissions,supportsEmbeddedClassesAuthoring} from './classes-authoring-source.js';
import {mountAuthoring} from '../studio-authoring.js';
import {scheduleAuthoringPreload} from '../studio-authoring-preload.js';
import {CloudflareStorage} from '../cloudflare-storage.js';
import {openStudentAccessDialog} from './views/student-access-dialog.js';
import {openStudentAccommodationsDialog} from './views/student-accommodations-dialog.js';
import {getNewClassSubmissionDefaults} from '../submission-settings.js';
import {mountBackgroundActivity} from '../background-activity-ui.js';
import {mountAccountMenu,signOutAccount} from '../account-menu.js';
import {bindStudioLink} from '../studio-tab.js';
import {hydrateWorkspaceHeader} from '../workspace-header.js';
import {startStudentClasses} from './student-classes-view.js';
import {cloneHtmlTemplate} from './views/controls.js';
import {classMatchSignature,renderSignature} from '../classes-render-reconcile.js';
import {copyTextWithFeedback,showToast,INVITATION_COPY_SUCCESS,INVITATION_COPY_ERROR} from '../clipboard-feedback.js';

const $=id=>document.getElementById(id);
const el=(tag,cls='',value='')=>{const n=document.createElement(tag);if(cls)n.className=cls;if(value)n.textContent=value;return n;};
const notice=message=>{$('notice').textContent=message;};
const saveStatus=el('div','classes-save-status');
saveStatus.setAttribute('role','status');saveStatus.setAttribute('aria-live','polite');
$('save').before(saveStatus);
const saveLabel=el('span'),saveTime=el('small');saveStatus.append(saveLabel,saveTime);
const error=message=>{$('error').textContent=message||'';$('error').hidden=!message;};
let studioStatusMessage='';
const reportStudioStatus=(message,info)=>{
  if(info?.isError){studioStatusMessage='';error(message);}
  else{error('');studioStatusMessage=message;notice(message);}
};
const accountMenu=$('account-menu-host')?mountAccountMenu($('account-menu-host'),{
  onStatus:reportStudioStatus,
  getAccountId:()=>account||null,
  onSignOut:async()=>{
    try{
      if('caches' in window){
        for(const key of await caches.keys())if(key.startsWith('clipresponse-classes2-shell-'))await caches.delete(key);
      }
    }catch{}
    await signOutAccount();
  }
}):null;
const periods=new Set(['current','past','future','archived','draft','inactive']);
let libraryCatalog;
const libraries=()=>libraryCatalog||(libraryCatalog=createLibraryCatalog({accountId:account,canExport:()=>Boolean(writes&&latest?.editable),
  authorize:async write=>{
    const status=await readStatusOrRedirect();
    return status?.account_id===account&&(!write||status.writes_available===true);
  }}));
function reportLibraryCopy(source,kind,options={},feedback={}){
  return runAddToLibrary({catalog:libraries(),source,kind,options,includeKindInStatus:true,onStatus:reportStudioStatus,...feedback});
}
let shellAccountMatches=true;
let adapter,latest=null,account,writes=false,offlineShellReady=false,busy=false,savingWorkspace=false,organizerReady=false,loadChain=Promise.resolve(),prefValue=null;
let authoringSession=null,authoringParentController=null,authoringMedia=null,cancelAuthoringPreload=null;
function getAuthoringMedia(){
  if(authoringMedia&&authoringMedia.user?.id===account)return authoringMedia;
  disposeAuthoringMedia();
  authoringMedia=new CloudflareStorage();
  authoringMedia.view='teaching';
  authoringMedia.setUser({id:account});
  return authoringMedia;
}
function disposeAuthoringMedia(){
  authoringMedia?.setUser(null);
  authoringMedia=null;
}
function closeEmbeddedAuthoring(){
  authoringParentController?.abort();
  authoringParentController=null;
  authoringSession?.dispose();
  authoringSession=null;
}
const treeState=createTreeExpansionState();
let renderNow=Date.now(),teacherBoundaryTimer=null;
const query=()=>$('class-search').value.trim();
const readOnlyHint='Editing is unavailable in this read-only Classes tab.';
const canEdit=()=>Boolean(writes&&latest?.editable&&!busy);
const courses=()=>latest?.dashboard?.classes_teaching||[];
const classState=id=>latest?.classStates?.[id]||null;
const button=(label,fn,cls='secondary',disabled=false)=>{const b=el('button',cls,label);b.type='button';b.disabled=disabled;b.onclick=fn;return b;};
const command=async (value,courseId=value.target_id)=>{
  if(!canEdit())throw Error('This workspace is read-only.');
  await adapter.edit(value);
  if(value.type==='lifecycle'){
    const course=courses().find(c=>c.id===courseId);
    if(course)organizer.includeStatus(classFilterStatus(course));
  }
};

let refreshQueued=false;
function refreshOrganizer(){
  if(!adapter||!latest?.dashboard)return Promise.resolve();
  if(refreshQueued)return loadChain;
  refreshQueued=true;
  loadChain=loadChain.catch(()=>{}).then(async()=>{
    refreshQueued=false;
    await organizer.load(account,'teaching',courses());organizerReady=true;renderRows();
  }).catch(e=>{refreshQueued=false;error(e.message);});
  return loadChain;
}
function visibleClassIds(){
  return searchTeachingClasses(organizer.classes(),periods,query(),c=>c.tag_names||[]).map(m=>m.course.id);
}
async function completeDraftClassAddition(insertedIds,baseMessage){
  await refreshOrganizer();
  if(insertedIds.length)organizer.includeStatus('draft');
  return finalizeAdditiveInsertion({
    insertedIds,
    itemLabel:'class',
    pluralLabel:'classes',
    baseMessage,
    getVisibleIds:visibleClassIds,
    onStatus:reportStudioStatus
  });
}
async function completeNestedNodeAddition({courseId,unitId=null,kind,baseMessage}){
  treeState.openRoots.add(courseId);
  if(unitId)treeState.openUnits.add(unitId);
  await refreshOrganizer();
  return finalizeAdditiveInsertion({
    insertedIds:[courseId],
    itemLabel:kind,
    pluralLabel:kind+'s',
    baseMessage,
    getVisibleIds:visibleClassIds,
    onStatus:reportStudioStatus
  });
}
function requireEditableClass(id){
  if(!courses().some(c=>c.id===id&&!c.read_only&&!c.archived_at))throw Error('Class is unavailable.');
}
const organizerOperations={
  getOrganization(){
    const data=adapter.organizer();
    return {...data,selection:prefValue||data.selection};
  },
  async saveSelection(value){
    prefValue=value;
    if(canEdit())await adapter.setOrganizerPreferences('teaching',value);
  },
  async setTags(id,tags){
    requireEditableClass(id);
    await command({type:'tags',target_id:id,tags});
  },
  async setFavorite(id,favorite){
    requireEditableClass(id);
    await command({type:'favorite',target_id:id,favorite});
    return {favorite};
  }
};
const organizer=createClassOrganizer({host:$('class-organizer'),operations:organizerOperations,onChange:()=>renderRows(),onClearSearch:()=>{$('class-search').value='';treeState.clearSearch();},onError:error,onJump:year=>jumpToClassYear($('teaching-classes'),year)});
async function run(fn){
  if(busy)return;
  error('');studioStatusMessage='';try{await fn();}catch(e){error(e.message);}finally{renderControls();refreshOrganizer();}
}
async function serverAction(fn,{saving=false}={}){busy=true;savingWorkspace=saving;renderControls();renderRows();try{await fn();}finally{busy=false;savingWorkspace=false;renderControls();renderRows();}}

function computeSaveStatusPresentation(s,writes,savingWorkspace){
  if(!s||s.readOnly||!writes)return {label:'',tone:'neutral'};
  if(savingWorkspace||s.sending||s.status==='sending')return {label:'Saving changes…',tone:'neutral'};
  if(s.conflictCount>0)return {label:`Conflict on ${s.conflictCount} class${s.conflictCount===1?'':'es'} · Local changes retained`,tone:'warning'};
  if(s.rejectedCount>0)return {label:`Save rejected on ${s.rejectedCount} class${s.rejectedCount===1?'':'es'}`,tone:'warning'};
  if(s.status==='pending-offline'||(s.dirty&&studioConnectivity.isOffline()))return {label:`Saved locally (${s.dirtyCount}) · Not synced`,tone:'warning'};
  if(s.pending)return {label:'Save not confirmed · Retry to verify',tone:'warning'};
  if(s.dirty)return {label:`${s.dirtyCount} unsaved class${s.dirtyCount===1?'':'es'}`,tone:'warning'};
  if(s.lastServerSave||s.dashboard)return {label:'All changes saved',tone:s.lastServerSave?'success':'neutral'};
  return {label:'',tone:'neutral'};
}

function renderSaveStatus(){
  const s=latest,last=s&&s.lastServerSave;
  const {label,tone}=computeSaveStatusPresentation(s,writes,savingWorkspace);
  saveLabel.textContent=label;saveStatus.dataset.tone=tone;saveStatus.hidden=!label;
  if(label&&last&&Number.isSafeInteger(last.accepted_at)){
    saveTime.replaceChildren(
      document.createTextNode('Last confirmed: '+new Date(last.accepted_at).toLocaleString()+' · '),
      el('span','classes-save-rev','Rev '+last.committed_revision)
    );
    saveTime.hidden=false;
  }else{
    saveTime.textContent='';
    saveTime.hidden=true;
  }
  const count=(s&&s.saveableCount)||0;
  const sending=savingWorkspace||(s&&s.sending);
  $('save').textContent=sending?'Saving…':count>0?`Save changes (${count})`:'Save changes';
}
function renderOfflineReadiness(){
  const label=$('offline-readiness');
  if(!label)return;
  label.hidden=false;
  label.textContent=offlineShellReady&&shellAccountMatches&&latest?.dashboard
    ? 'Ready for offline workspace editing (page and assets cached).'
    : 'Offline workspace not ready yet. Open this page online to cache its assets.';
}
function workspaceNoticeText(){
  if(studioStatusMessage)return studioStatusMessage;
  if(!latest)return null;
  if(!latest.dashboard&&latest.status==='offline')return 'Offline with no cached local workspace yet. Open Classes online once to sync.';
  const suffix=!writes?' · Experiment writes disabled':latest.readOnly?' · Read-only tab':'';
  return 'Workspace: '+latest.status+(latest.dirtyCount?` · ${latest.dirtyCount} unsaved`:'')+suffix;
}
function applyToolbarControlState({s,editableNow,offline}){
  const state=s||{};
  const saveableCount=state.saveableCount||0;
  const canDiscard=Boolean(state.canDiscard);
  const showSave=editableNow&&(offline||saveableCount>0);
  const showDiscard=editableNow&&(offline||canDiscard);
  for(const control of /** @type {HTMLButtonElement[]} */ ([$('add-class'),$('add-class-from-library')])){
    control.disabled=!canEdit();
    control.title=state.readOnly?readOnlyHint:'';
  }
  $('save').hidden=!showSave;
  /** @type {HTMLButtonElement} */ ($('save')).disabled=!showSave||busy||!(saveableCount>0)||offline;
  /** @type {HTMLButtonElement} */ ($('refresh')).disabled=busy||!state.dashboard;
  $('discard-reload').hidden=!showDiscard;
  /** @type {HTMLButtonElement} */ ($('discard-reload')).disabled=!showDiscard||busy||!canDiscard||offline;
  $('correct').hidden=!writes||!(state.rejectedCount>0);
}

function renderControls(){
  const s=latest;
  const topbar=document.querySelector('.portal-topbar');
  if(topbar)topbar.toggleAttribute('data-read-only',Boolean(s&&s.readOnly));
  renderSaveStatus();
  const offline=studioConnectivity.isOffline();
  const editableNow=Boolean(writes&&s&&!s.readOnly);
  applyToolbarControlState({s,editableNow,offline});
  const message=workspaceNoticeText();
  if(message!==null)notice(message);
}
function scheduleTeacherBoundary(){
  clearTimeout(teacherBoundaryTimer);teacherBoundaryTimer=null;
  const now=Date.now(),next=teacherClassBoundary(courses(),now);
  if(next!==null)teacherBoundaryTimer=setTimeout(()=>{
    if(adapter)receive(adapter.snapshot());
  },Math.min(2147483647,Math.max(1,next-now)));
}
function receive(s){
  latest=s;
  if(authoringSession&&!authoringSession.readOnly&&!canEdit())closeEmbeddedAuthoring();
  for(const dialog of document.querySelectorAll?.('dialog.classes-node-editor[open]')||[]){
    dialog.dispatchEvent(new Event('classes-edit-access-change'));
  }
  renderOfflineReadiness();$('dashboard').hidden=!s.dashboard;renderControls();refreshOrganizer();
  scheduleTeacherBoundary();
}
function marked(node,yes){if(yes)node.classList.add('class-search-match');}
function menu(label,choices,cls=''){
  return createRowMenu(label,choices,{cls,run,decorate:false});
}
function nodePermissions(kind,item,{course=null,unit=null,lockedActivity=false}={}){
  const owner=kind==='class'?item:course;
  return resolveClassesNodePermissions(kind,item,{
    course,
    unit,
    classState:owner?classState(owner.id):null,
    workspaceReadOnly:latest?.readOnly===true,
    workspaceEditable:canEdit(),
    lockedActivity
  });
}
async function confirmAndDetach(kind,item,perms){
  if(!perms?.actions?.canDetach)throw Error(perms?.reasons?.detach||'Cannot detach this item.');
  if(!confirm(formatDetachConfirmation(kind,item,{workspace:'classes'})))return;
  await command({type:'detach',target_id:item.id});
}
function runMenuAction(fn){
  try{
    const result=fn();
    if(result&&typeof result.then==='function')return run(()=>result);
  }catch(e){error(e.message);}
}
function addMenu(kind,parent,enabled){
  return createAddNodeMenu({
    kind,
    disabled:!enabled,
    reuseTestId:'reuse-'+kind,
    reuseDisabled:!enabled,
    onCreate:()=>editDialog({kind,parent,item:undefined,unit:undefined,course:undefined}),
    onReuse:()=>openLibraryPicker({catalog:libraries(),type:kind,onChoose:async(entry,mode)=>{
      const course=kind==='unit'?parent:courses().find(c=>c.units.some(u=>u.id===parent.id));
      const entity=await libraries().instantiate(entry,{mode,parentCourseId:course.id,parentOccurrenceId:parent.id});
      await command({type:'insert_from_library',target_id:parent.id,entity});
      const label=kind[0].toUpperCase()+kind.slice(1);
      await completeNestedNodeAddition({
        courseId:course.id,
        unitId:kind==='unit'?null:parent.id,
        kind,
        baseMessage:`${label} added successfully as a draft.`
      });
    }}),
    run:runMenuAction
  });
}
function assignmentActivityFor(courseId,assignmentId){
  const entry=latest?.assignmentActivity?.[courseId]?.[assignmentId];
  return {
    students_started:Number(entry?.students_started||0),
    students_submitted:Number(entry?.students_submitted||0)
  };
}
function startedAssignmentsInNode(kind,item,course){
  if(!course?.id||!item)return [];
  const list=[];
  const collectItem=entry=>{
    if(entry?.type==='assignment'||entry?.kind==='assignment'){
      const act=assignmentActivityFor(course.id,entry.id);
      if(act.students_started>0)list.push({item:entry,...act});
    }
  };
  if(kind==='assignment')collectItem(item);
  else if(kind==='unit')for(const child of item.content_items||item.items||[])collectItem(child);
  else if(kind==='class')for(const unit of item.units||[])for(const child of unit.content_items||unit.items||[])collectItem(child);
  return list;
}
function confirmUnpublishIfLocked(kind,item,course){
  const started=startedAssignmentsInNode(kind,item,course);
  if(!started.length)return true;
  if(kind==='assignment'){
    const {students_started,students_submitted}=started[0];
    return confirm(`"${item.title}" has ${students_started} student${students_started===1?'':'s'} who started (${students_submitted} submitted). Unpublishing switches it to Draft and hides it from those students. Continue?`);
  }
  return confirm(`"${item.title}" contains ${started.length} assignment${started.length===1?'':'s'} that students have already started. Unpublishing switches it to Draft and hides those assignments from students. Continue?`);
}
function hasProtectedAssignmentChanges(item,patch){
  if(!item||!patch||typeof patch!=='object')return false;
  const candidate={...structuredClone(item),...structuredClone(patch)};
  return protectedContentChanged(item,candidate);
}
function showProtectedSplitDialog({mode,copy}){
  const tpl=document.getElementById('protected-assignment-split-template');
  if(!tpl){
    if(mode==='blocked'){
      alert(`${copy.title}\n\n${copy.message}`);
      return Promise.resolve(false);
    }
    return Promise.resolve(confirm(`${copy.title}\n\n${copy.countsLine}\n\n${copy.impactLead} ${copy.impactEmphasis}\n\n${copy.retainedNote}\n\n${copy.manualGuidance}`));
  }
  const dialog=cloneHtmlTemplate('protected-assignment-split-template');
  dialog.querySelector('[data-split-title]').textContent=copy.title;
  const countsEl=dialog.querySelector('[data-split-counts]');
  const impactEl=dialog.querySelector('[data-split-impact]');
  const retainedEl=dialog.querySelector('[data-split-retained]');
  const manualEl=dialog.querySelector('[data-split-manual]');
  const cancelBtn=dialog.querySelector('[data-split-cancel]');
  const confirmBtn=dialog.querySelector('[data-split-confirm]');
  if(mode==='blocked'){
    countsEl.remove();
    impactEl.textContent=copy.message;
    retainedEl.remove();
    manualEl.remove();
    cancelBtn.remove();
    confirmBtn.textContent='OK';
  }else{
    countsEl.textContent=copy.countsLine;
    dialog.querySelector('[data-split-impact-lead]').textContent=copy.impactLead;
    dialog.querySelector('[data-split-impact-emphasis]').textContent=copy.impactEmphasis;
    retainedEl.textContent=copy.retainedNote;
    manualEl.textContent=copy.manualGuidance;
    cancelBtn.textContent=copy.cancelLabel||'Cancel';
    confirmBtn.textContent=copy.confirmLabel||'Edit as new version';
  }
  return new Promise(resolve=>{
    dialog.onclose=()=>{
      const confirmed=mode==='confirm'&&dialog.returnValue==='confirm';
      dialog.remove();
      resolve(confirmed);
    };
    document.body.append(dialog);
    dialog.showModal();
  });
}
async function reuseExistingAssignmentSession(existingSession,item,entryPoint){
  if(!existingSession||existingSession.itemId!==item.id)return null;
  if((existingSession.mode==='split'&&existingSession.confirmed)||existingSession.mode==='in_place'){
    return {allowed:true,session:existingSession};
  }
  if(existingSession.mode!=='blocked_closed'&&existingSession.mode!=='blocked_no_eligible')return null;
  if(entryPoint==='edit_in_studio'){
    await showProtectedSplitDialog({mode:'blocked',copy:existingSession.blockedCopy});
    return {allowed:false,session:existingSession};
  }
  return {allowed:true,session:existingSession};
}

async function classifyAndPromptProtectedSplit({course,unit,item,participation,entryPoint}){
  const classified=classifyDirectAssignmentEdit({course,unit,item,participation,now:adapter.now()});
  if(classified.mode==='in_place'){
    return {allowed:true,session:{itemId:item.id,mode:'in_place',confirmed:false,participation,partition:classified.partition}};
  }
  if(classified.mode==='blocked_closed'||classified.mode==='blocked_no_eligible'){
    const blockedCopy=formatBlockedSplitCopy(classified);
    if(entryPoint==='edit_in_studio'){
      await showProtectedSplitDialog({mode:'blocked',copy:blockedCopy});
      return {allowed:false,session:{itemId:item.id,mode:classified.mode,blockedCopy,participation,partition:classified.partition}};
    }
    return {allowed:true,session:{itemId:item.id,mode:classified.mode,blockedCopy,participation,partition:classified.partition}};
  }
  const confirmed=await showProtectedSplitDialog({mode:'confirm',copy:formatSplitWarningCopy(classified)});
  if(!confirmed)return {allowed:false,canceled:true,session:null};
  return {allowed:true,session:{itemId:item.id,mode:'split',confirmed:true,participation,partition:classified.partition}};
}

function shouldCheckProtectedAssignment({item,course,unit,perms,entryPoint}){
  const isAssignment=Boolean(item&&(item.kind==='assignment'||item.type==='assignment'));
  if(!isAssignment||!course||!unit||(perms&&perms.effectivelyLinked)||!canEdit()||course.read_only||course.archived_at){
    return false;
  }
  if(entryPoint==='edit_in_studio'&&!(perms&&perms.studio&&perms.studio.mode==='edit')){
    return false;
  }
  return true;
}

async function prepareProtectedAssignmentSession({course,unit,item,perms,entryPoint,existingSession=null}){
  if(!shouldCheckProtectedAssignment({item,course,unit,perms,entryPoint})){
    return {allowed:true,session:null};
  }
  const reused=await reuseExistingAssignmentSession(existingSession,item,entryPoint);
  if(reused)return reused;
  const cs=classState(course.id);
  const rev=cs&&cs.revision;
  if((rev??0)<1||isPendingStagedSplitReplacement(cs,item.id)){
    return {allowed:true,session:{itemId:item.id,mode:'in_place',confirmed:false}};
  }
  let participation;
  try{
    participation=await adapter.readParticipation(course.id,item.id);
  }catch(err){
    const reason=(err&&err.message)||'Go online to verify student participation before editing protected assignment instructions.';
    if(entryPoint==='edit_in_studio'){
      if(navigator.onLine===false)return {allowed:true,session:{itemId:item.id,mode:'awaiting_verification',reason}};
      error(reason);
      return {allowed:false,session:{itemId:item.id,mode:'unavailable',reason}};
    }
    return {allowed:true,session:{itemId:item.id,mode:'unavailable',reason}};
  }
  return classifyAndPromptProtectedSplit({course,unit,item,participation,entryPoint});
}
function lifecycle(kind,item,course,enabled,{unit=null,graceCount=0}={}){
  const host=cloneHtmlTemplate('hierarchy-lifecycle-template'),primary=host.querySelector('.lifecycle-primary-actions');
  const schedule=classesOutlineSchedule(kind,item,course,unit);
  const date=host.querySelector('.schedule-date-button');date.onclick=()=>editDialog({kind,item,course,unit});date.disabled=!enabled;
  date.querySelector('.classes-outline-date-range').textContent=schedule.label;
  const label=date.querySelector('.classes-outline-inheritance');
  if(schedule.inheritance){label.before(' ');label.textContent=schedule.inheritance;label.dataset.align=schedule.alignment;}else label.remove();
  date.title=[schedule.detail,schedule.explanation].filter(Boolean).join('\n');
  const visibleSchedule=[schedule.label,schedule.inheritance].filter(Boolean).join(' ');
  date.setAttribute('aria-label',(visibleSchedule?visibleSchedule+' — ':'')+'Edit schedule for '+item.title+', currently '+schedule.detail+(schedule.explanation?'. '+schedule.explanation:''));
  const publishedPath=[course,unit,item].every(node=>!node||node.publication_state==='published');
  const status=menu(item.publication_state==='published'?'Published ▾':'Draft ▾',[
    ['Publish',()=>command({type:'lifecycle',target_id:item.id,operation:'publish'},course.id),!enabled||publishedPath,undefined,'publish-node'],
    ['Draft',()=>{if(!confirmUnpublishIfLocked(kind,item,course))return;return command({type:'lifecycle',target_id:item.id,operation:'draft'});},!enabled||item.publication_state==='draft',undefined,'draft-node']
  ],'publication-status-menu');
  const target=status.querySelector('summary');target.className='browser-status-target';target.dataset.publicationState=item.publication_state;target.setAttribute('aria-label','Publication options for '+item.title+', currently '+item.publication_state);
  if(graceCount){
    const label=kind==='assignment'?'Still open':graceCount+' open';
    const explanation=kind==='assignment'?'Class ended; this assignment is still accepting submissions.':
      'Class ended; '+graceCount+' assignment'+(graceCount===1?' is':'s are')+' still accepting submissions.';
    target.dataset.graceOpen='true';target.title=explanation;
    target.append(el('span','classes-grace-warning',label));
    target.setAttribute('aria-label',target.getAttribute('aria-label')+'. '+explanation);
  }
  primary.append(status);
  if(kind==='class'||kind==='unit')primary.append(button('Publish All',()=>run(()=>command({type:'lifecycle',target_id:item.id,operation:'publish_all'},course.id)),'secondary',!enabled));
  if(kind==='assignment'&&item.close_origin==='manual_close')primary.append(button('Reopen submissions',()=>run(()=>command({type:'lifecycle',target_id:item.id,operation:'reopen'})),'secondary',!enabled));
  else primary.append(button('Close for Submission',()=>run(()=>command({type:'lifecycle',target_id:item.id,operation:'close'})),'secondary',!enabled));
  return host;
}
function assignmentAccessLabel(course,item,cs){
  const total=Number.isSafeInteger(cs?.memberCount)?cs.memberCount:0;
  const restrictedMap=latest?.assignmentAccess?.[course?.id];
  if(restrictedMap&&Object.hasOwn(restrictedMap,item.id)){
    const granted=Number(restrictedMap[item.id]||0);
    return {restricted:true,text:`${granted} of ${total} student${total===1?'':'s'}`};
  }
  return {
    restricted:false,
    text:total>0?`All ${total} student${total===1?'':'s'}`:'All students'
  };
}
function openClassAccess(course,{onState}={}){
  const cs=classState(course.id);
  const readOnlyClass=Boolean(course.read_only||course.archived_at);
  const blocked=Boolean(cs&&(cs.conflict||cs.rejected||cs.pending||cs.sending));
  const editableNow=canEdit()&&!readOnlyClass&&!blocked;
  const saved=(cs?.revision??0)>=1;
  const published=course.publication_state==='published';
  return openStudentAccessDialog({
    kind:'class',
    title:course.title||course.name,
    saved,
    editable:editableNow,
    published,
    memberCount:cs?.memberCount??0,
    loadAccess:()=>adapter.loadClassAccess(course.id),
    removeMember:async userId=>{
      const res=await adapter.removeMembers(course.id,{user_ids:[userId]});
      onState?.(res);
      return res;
    },
    restoreMember:async userId=>{
      const res=await adapter.restoreMembers(course.id,[userId]);
      onState?.(res);
      return res;
    },
    copyInvitation:()=>copyClassInvitation(course,{rethrow:true}),
    invitationDisabledReason:invitationDisabledReason(courses().find(c=>c.id===course.id)||course,classState(course.id)),
    onUpdated:state=>onState?.(state)
  });
}
function assignmentDialogState(item,course){
  const cs=classState(course.id);
  const readOnlyClass=Boolean(course.read_only||course.archived_at);
  const blocked=Boolean(cs&&(cs.conflict||cs.rejected||cs.pending||cs.sending));
  const editableNow=canEdit()&&!readOnlyClass&&!blocked;
  const saved=Boolean((cs?.revision??0)>=1&&(!Array.isArray(cs?.savedAssignmentIds)||cs.savedAssignmentIds.includes(item.id)));
  return {cs,editableNow,saved};
}
function openAssignmentAccess(item,course,{onState}={}){
  const {cs,editableNow,saved}=assignmentDialogState(item,course);
  return openStudentAccessDialog({
    kind:'assignment',
    title:item.title||item.name,
    subtitle:course.title||course.name||'',
    saved,
    editable:editableNow,
    published:item.publication_state==='published',
    memberCount:cs?.memberCount??0,
    loadAccess:()=>adapter.loadAssignmentAccess(course.id,item.id),
    updateAccess:async body=>{
      const res=await adapter.updateAssignmentAccess(course.id,item.id,body);
      onState?.(res);
      return res;
    },
    onUpdated:state=>onState?.(state)
  });
}
function openAssignmentAccommodations(item,course){
  const {editableNow,saved}=assignmentDialogState(item,course);
  return openStudentAccommodationsDialog({
    title:item.title||item.name,
    subtitle:course.title||course.name||'',
    saved,
    editable:editableNow,
    loadAccommodations:()=>adapter.loadAssignmentAccommodations(course.id,item.id),
    saveAccommodation:(userId,body)=>adapter.saveAssignmentAccommodation(course.id,item.id,userId,body)
  });
}
function invitationDisabledReason(course,cs){
  if(course?.publication_state!=='published')return 'Publish this class to enable student invitations.';
  if(navigator.onLine===false)return 'Go online to copy the invitation link.';
  if(!cs||cs.revision<1||cs.status!=='clean')return 'Wait until class changes are saved before copying the invitation link.';
  return '';
}
async function copyClassInvitation(course,{rethrow=false,notifyOnError=!rethrow}={}){
  const reason=invitationDisabledReason(courses().find(c=>c.id===course.id),classState(course.id));
  if(reason){
    if(notifyOnError)showToast(reason,{error:true});
    if(rethrow)throw Error(reason);
    return;
  }
  let invitation;
  try{invitation=await adapter.readInvitation(course.id);}
  catch(e){
    const msg=e.message||'Could not load the invitation link.';
    if(notifyOnError)showToast(msg,{error:true});
    if(rethrow)throw Error(msg);
    return;
  }
  const inviteUrl=invitation?.path?new URL(invitation.path,location.origin).href:invitation?.url;
  if(!inviteUrl){
    const msg='Could not load the invitation link.';
    if(notifyOnError)showToast(msg,{error:true});
    if(rethrow)throw Error(msg);
    return;
  }
  const result=await copyTextWithFeedback(inviteUrl,{
    successMessage:INVITATION_COPY_SUCCESS,
    errorMessage:INVITATION_COPY_ERROR,
    notify:showToast,
    notifyOnError,
    rethrow
  });
  if(result.ok)error('');
}
function options(kind,item,perms,cs=null,course=null){
  const choices=[];
  const inviteReason=kind==='class'?invitationDisabledReason(item,cs):'';
  if(kind==='class')choices.push(
    ['Student access',()=>openClassAccess(item),busy],
    ['Copy invitation link',()=>copyClassInvitation(item),Boolean(inviteReason),inviteReason],
    duplicateNodeChoice({kind:'class',disabled:!perms.actions.canDuplicate,onDuplicate:async()=>{
      const beforeIds=new Set(courses().map(c=>c.id));
      await command({type:'copy',target_id:item.id});
      const added=courses().filter(c=>!beforeIds.has(c.id)).map(c=>c.id);
      if(added.length)treeState.openRoots.add(added[0]);
      await completeDraftClassAddition(added,'Class copied as a draft.');
    }}),
    addToLibraryChoice({disabled:!perms.actions.canAddToLibrary,onAdd:async()=>{
      if(!canEdit())throw Error('Workspace is read-only.');
      await reportLibraryCopy(adapter.librarySource(item.id),'class');
    }}),
    ['Download class outline',()=>downloadOutline(item),false]
  );
  if(kind!=='class')choices.push(addToLibraryChoice({disabled:!perms.actions.canAddToLibrary,onAdd:async()=>{
    const owner=course||courses().find(c=>c.units.some(u=>u.id===item.id));
    const source=adapter.librarySource(owner.id);
    const node=source.units.find(u=>u.id===item.id)||source.units.flatMap(u=>u.items).find(i=>i.id===item.id);
    await reportLibraryCopy(node,kind);
  }}));
  if(perms.actions.showDetach)choices.push(detachNodeChoice({disabled:!perms.actions.canDetach,onDetach:()=>confirmAndDetach(kind,item,perms)}));
  const started=startedAssignmentsInNode(kind,item,course||item);
  const deletePrompt=started.length
    ? `"${item.title}" contains ${started.length} assignment${started.length===1?'':'s'} that students have started. Unlocked items will be removed, while started assignments and their parent ${kind} will be kept. Continue?`
    : 'Delete '+item.title+' and its descendants?';
  choices.push(deleteNodeChoice({kind,title:item.title,disabled:!perms.actions.canDelete,confirmMessage:deletePrompt,onDelete:()=>command({type:'delete',target_id:item.id})}));
  return menu('More options ⌄',choices);
}
function downloadOutline(course){
  const lines=[course.title];for(const unit of course.units||[]){lines.push('  '+unit.title);for(const item of unit.content_items||[])lines.push('    '+item.kind+': '+item.title);}
  const url=URL.createObjectURL(new Blob([lines.join('\n')],{type:'text/plain'})),a=el('a');a.href=url;a.download='class-outline.txt';a.click();URL.revokeObjectURL(url);
}
function classStatusBadge(cs){
  if(!cs||cs.status==='clean')return null;
  const labels={sending:'Saving…',conflict:'Conflict',rejected:'Save rejected',pending:'Retry save','pending-offline':'Saved locally',dirty:'Unsaved'};
  const badge=cloneHtmlTemplate('hierarchy-badge-template');badge.textContent=labels[cs.status]||'Unsaved';
  if(cs.status==='conflict'||cs.status==='rejected')badge.dataset.tone='error';
  else if(cs.status==='sending')badge.dataset.tone='neutral';
  return badge;
}
function accessButton(text,fn,{restricted=false,disabled=false,label=''}={}){
  const node=button('',fn,'classes-access-trigger'+(restricted?' is-restricted':''),disabled);
  node.append(cloneHtmlTemplate('hierarchy-icon-users-template'),el('span','',text));
  if(label)node.setAttribute('aria-label',text&&!label.toLowerCase().includes(text.toLowerCase())?`${text} — ${label}`:label);
  return node;
}
function appendClassOrganizerExtras(item,enabled,nameExtras,metaExtras){
  if(typeof organizer?.favorite==='function'){
    const favorite=organizer.favorite(item);favorite.disabled=!enabled;
    nameExtras.push(favorite);
  }
  if(typeof organizer?.associations==='function'){
    metaExtras.push(organizer.associations(item,null,{clickable:enabled,showEditButton:enabled}));
  }
}
/** @param {any} kind @param {any} item @param {any} course @param {any} [opts] */
function branchRow(kind,item,course,{expanded,toggle,cs=null,graceCount=0}={}){
  const perms=nodePermissions(kind,item,{course});
  const children=kind==='class'?'units':'lessons and assignments';
  const expanderTitle=(expanded?'Collapse to hide ':'Expand to show ')+children;
  const open=()=>{if(perms.actions.canOpenMetadataDialog)editDialog({kind,item,course});};
  const nameExtras=[],leadingActions=[],metaExtras=[];
  let studentsCell=null;
  if(kind==='class'){
    leadingActions.push(addMenu('unit',item,perms.actions.canAddChild));
    const badge=classStatusBadge(cs);
    if(badge)nameExtras.push(badge);
    const count=cs?.memberCount??item.members?.length??0;
    const students=accessButton(`${count} student${count===1?'':'s'}`,()=>run(()=>openClassAccess(item)),{disabled:busy,label:`Manage student access for ${item.title||item.name}`});
    students.dataset.accessFocusKey='class-access:'+item.id;
    if(!expanded)appendClassOrganizerExtras(item,perms.actions.canEditClassSettings,nameExtras,metaExtras);
    studentsCell=cloneHtmlTemplate('hierarchy-students-cell-template');
    studentsCell.append(students);
  }else{
    leadingActions.push(
      addMenu('assignment',item,perms.actions.canAddChild),
      addMenu('lesson',item,perms.actions.canAddChild)
    );
  }
  metaExtras.push(lifecycle(kind,item,course,perms.actions.canEditSchedule,{graceCount}));
  return renderHierarchyBranchRow({
    kind,
    node:item,
    expanded,
    onToggle:toggle,
    onOpen:open,
    onRename:()=>{if(perms.actions.canRename)editDialog({kind,item,course,renameOnly:true});},
    enabled:perms.actions.canOpenMetadataDialog,
    nameEnabled:perms.actions.canOpenMetadataDialog,
    renameEnabled:perms.actions.canRename,
    editDisabled:!perms.actions.canOpenMetadataDialog,
    linked:perms.activeLinkBoundary,
    linkedSource:perms.activeLinkBoundary?{kind,libraryId:item.library_id}:null,
    inheritedLock:perms.inheritedLock?perms.indicator:null,
    panelId:kind+'-panel-'+item.id,
    expanderTitle,
    expanderAriaLabel:expanderTitle+' for '+item.title,
    metaClass:kind==='class'?'class-row-metadata':'schedule-controls',
    nameExtras,
    leadingActions,
    trailingActions:[options(kind,item,perms,cs,course)],
    metaExtras,
    studentsCell
  });
}
const activeFocusElement=()=>document.activeElement instanceof HTMLElement?document.activeElement:null;
async function openEmbeddedAuthoring(resolved,returnFocus=null,splitSession=null){
  const root=document.querySelector('[data-authoring]');
  if(!root)throw Error('Embedded authoring view is unavailable.');
  closeEmbeddedAuthoring();
  const parentController=new AbortController();
  authoringParentController=parentController;
  const parentRegions=[document.querySelector('.portal-topbar'),document.querySelector('main.cloud-main')].filter(Boolean);
  const breadcrumb=[resolved.course.title,resolved.unit.title,resolved.item.title].filter(Boolean).join(' / ');
  let currentTarget={accountId:resolved.source.accountId,kind:resolved.kind,classId:resolved.course.id,unitId:resolved.unit.id,itemId:resolved.item.id};
  let activeSplitSession=splitSession;
  const readOnly=resolved.readOnly===true;
  const editor={
    getItem:()=>resolveClassesAuthoringSource({accountId:account,editable:canEdit(),dashboard:latest?.dashboard,classStates:latest?.classStates},{...currentTarget,requireEdit:true}).item,
    savePatch:async (patch,{active})=>{
      const result=await adapter.patchInstructionalContent(currentTarget,patch,{
        isActive:active,
        splitConfirmed:Boolean(activeSplitSession?.confirmed&&currentTarget.itemId===activeSplitSession.itemId),
        onReplacementRequired:({partition,retainedOnlyFormer})=>showProtectedSplitDialog({
          mode:'confirm',
          copy:formatSplitWarningCopy({partition,retainedOnlyFormer})
        })
      });
      if(result.replaced&&result.item?.id){
        currentTarget={...currentTarget,itemId:result.item.id};
        activeSplitSession={itemId:result.item.id,mode:'in_place',confirmed:false};
        const reminder=formatSplitReminderCopy({
          draftCount:result.splitSummary?.draftCount??0,
          committed:result.committed!==false
        });
        reportStudioStatus(reminder);
        const authoringStatus=root.querySelector('[data-authoring-status]');
        if(authoringStatus)authoringStatus.textContent=reminder;
      }
      return result.item;
    },
    media:readOnly?null:getAuthoringMedia(),
    canDelete:()=>Boolean(canEdit()&&account===resolved.source.accountId)
  };
  const addToLibrary=()=>{
    const node=adapter.librarySource(currentTarget.classId).units.flatMap(u=>u.items).find(i=>i.id===currentTarget.itemId);
    return reportLibraryCopy(node,currentTarget.kind,{},{notify:null});
  };
  const session=await mountAuthoring(root,{
    source:resolved.source,
    item:resolved.item,
    readOnly,
    isLocked:()=>false,
    canEdit:()=>Boolean(canEdit()&&account===resolved.source.accountId),
    parentSignal:parentController.signal,
    parentRegions,
    returnFocus,
    historyWindow:window,
    backLabel:'← Back to Classes',
    breadcrumb,
    editor:readOnly?null:editor,
    viewerMedia:()=>{
      const media=new CloudflareStorage();
      media.setUser({id:resolved.source.accountId},{playbackOnly:true});
      parentController.signal.addEventListener('abort',()=>media.setUser(null),{once:true});
      return media;
    },
    actions:{
      addToLibrary:readOnly?null:addToLibrary,
      back:()=>closeEmbeddedAuthoring()
    }
  });
  if(!session){
    if(authoringParentController===parentController)authoringParentController=null;
    throw Error('This item is already open for authoring in another tab.');
  }
  authoringSession={...session,readOnly};
  return authoringSession;
}
async function openInStudio({kind,item,unit,course,returnFocus,splitSession=null}){
  const perms=nodePermissions(kind,item,{course,unit});
  if(kind==='assignment'&&perms.studio.mode==='edit'){
    const prep=await prepareProtectedAssignmentSession({course,unit,item,perms,entryPoint:'edit_in_studio',existingSession:splitSession});
    if(!prep.allowed)return null;
    splitSession=prep.session;
  }
  return launchClassesAuthoringSource({accountId:account,kind,classId:course.id,unitId:unit.id,itemId:item.id},{
    current:()=>({accountId:account,editable:canEdit(),readOnly:latest?.readOnly===true,dashboard:latest?.dashboard,classStates:latest?.classStates}),
    online:()=>navigator.onLine!==false,
    save:null,
    launch:null,
    mount:resolved=>openEmbeddedAuthoring(resolved,returnFocus,splitSession),
    shouldMount:supportsEmbeddedClassesAuthoring
  });
}
function makeContentStudioButton({item,unit,course,perms}){
  const label=perms.studio.label;
  const studioBtn=button(label,()=>run(()=>openInStudio({kind:item.kind,item,unit,course,returnFocus:studioBtn})),'secondary classes-edit-in-studio',!perms.studio.enabled);
  studioBtn.setAttribute('aria-label',label+': '+(item.title||item.name));
  const reason=!perms.studio.enabled?perms.studio.reason:'';
  if(reason){
    studioBtn.title=reason;
    studioBtn.setAttribute('aria-description',reason);
  }
  return studioBtn;
}
function makeContentLibraryAction(item,course,perms){
  if(perms.actions.showDetach){
    return button('Detach',()=>run(()=>confirmAndDetach(item.kind,item,perms)),'secondary',!perms.actions.canDetach);
  }
  if(perms.effectivelyLinked)return null;
  const libraryAction=button(ADD_TO_LIBRARY_LABEL,()=>run(async()=>{
    if(!canEdit())return;
    const source=adapter.librarySource(course.id).units.flatMap(u=>u.items).find(i=>i.id===item.id);
    await reportLibraryCopy(source,item.kind);
  }),'secondary',!perms.actions.canAddToLibrary);
  libraryAction.setAttribute('data-testid','add-to-library');
  return libraryAction;
}
function contentRow(item,unit,course,match,graceCount=0){
  const cs=classState(course.id);
  const act=item.kind==='assignment'?assignmentActivityFor(course.id,item.id):null;
  const isLockedAssignment=Boolean(act&&act.students_started>0);
  const perms=nodePermissions(item.kind,item,{course,unit,lockedActivity:isLockedAssignment});
  const open=()=>{if(perms.actions.canOpenMetadataDialog)editDialog({kind:item.kind,item,unit,course});};
  const nameExtras=[];
  if(act){
    const activityRow=cloneHtmlTemplate('hierarchy-activity-template');
    const pill=activityRow.querySelector('.classes-activity-meta')||activityRow;
    pill.classList.toggle('is-locked',isLockedAssignment);
    if(isLockedAssignment)pill.append(cloneHtmlTemplate('hierarchy-icon-lock-template'));
    pill.append(document.createTextNode(`${act.students_started} started · ${act.students_submitted} submitted`));
    pill.title=isLockedAssignment
      ? 'Students have started this assignment. Protected content edits create a new draft for unstarted students.'
      : 'No students have started this assignment yet.';
    nameExtras.push(activityRow);
  }
  let studentsCell=null;
  if(item.kind==='assignment'){
    const accessInfo=assignmentAccessLabel(course,item,cs);
    const accessBtn=accessButton(accessInfo.text,()=>run(()=>openAssignmentAccess(item,course)),{
      restricted:accessInfo.restricted,
      disabled:busy,
      label:`Manage student access for ${item.title||item.name}, currently ${accessInfo.text}`
    });
    studentsCell=cloneHtmlTemplate('hierarchy-students-cell-template');
    accessBtn.dataset.accessFocusKey='assignment-access:'+item.id;
    studentsCell.append(accessBtn);
  }
  // The shared decorator moves the real status and date controls, not clones.
  // View in Studio has its own permission and stays available in saved-only tabs.
  const moreActions=[];
  const libAction=makeContentLibraryAction(item,course,perms);
  if(libAction)moreActions.push(libAction);
  if(item.kind==='assignment')moreActions.push(button('Student access',()=>run(()=>openAssignmentAccess(item,course)),'secondary',busy));
  const delBtn=button(
    isLockedAssignment?'Delete assignment (locked)':'Delete '+item.kind,
    ()=>run(()=>{if(confirm('Delete '+item.title+'?'))return command({type:'delete',target_id:item.id});}),
    'secondary',
    !perms.actions.canDelete
  );
  if(isLockedAssignment)delBtn.title='Cannot delete an assignment after students have started working on it.';
  moreActions.push(delBtn);
  return renderHierarchyContentRow({
    item,
    kind:item.kind,
    onOpen:open,
    onRename:()=>{if(perms.actions.canRename)editDialog({kind:item.kind,item,unit,course,renameOnly:true});},
    enabled:perms.actions.canOpenMetadataDialog,
    nameEnabled:perms.actions.canOpenMetadataDialog,
    renameEnabled:perms.actions.canRename,
    linked:perms.activeLinkBoundary,
    linkedSource:perms.activeLinkBoundary?{kind:item.kind,libraryId:item.library_id}:null,
    inheritedLock:perms.inheritedLock?perms.indicator:null,
    searchMatch:Boolean(match?.items.has(item.id)),
    nameExtras,
    studentsCell,
    lifecycleEl:lifecycle(item.kind,item,course,perms.actions.canEditSchedule,{unit,graceCount}),
    studioButton:perms.studio.visible?makeContentStudioButton({item,unit,course,perms}):null,
    moreActions
  });
}
function renderClassAlert(c,cs){
  if(!cs||cs.status==='clean'&&!cs.libraryWarning||cs.status==='sending')return null;
  const box=cloneHtmlTemplate('hierarchy-class-alert-template');
  const msgText=cs.libraryWarning?cs.libraryWarning:cs.conflict
    ? (cs.conflict.message||'A newer version of this class was saved elsewhere. Local changes are preserved.')
    : cs.rejected
      ? (cs.rejected.message||'This class could not be saved.')
      : cs.status==='pending-offline'
        ? 'Changes saved locally while offline.'
        : 'Unsaved changes for this class.';
  box.querySelector('span').textContent=msgText;
  const actions=box.querySelector('.classes-class-alert-actions');
  if(!cs.conflict&&!cs.rejected&&(cs.dirty||cs.pending)){
    actions.append(button('Save class',()=>run(()=>serverAction(()=>adapter.save(c.id),{saving:true})),'primary',busy||navigator.onLine===false));
  }
  if(cs.rejected){
    actions.append(button('Correct rejected save',()=>run(()=>serverAction(()=>adapter.correctRejected(c.id))),'secondary',busy));
  }
  if(cs.canDiscard){
    actions.append(button('Discard local changes and load latest',()=>run(()=>{
      if(!confirm('Discard unsaved changes for '+c.title+' and load the latest saved version? This cannot be undone.'))return;
      return serverAction(()=>adapter.discardAndReload(c.id));
    }),'secondary',busy||navigator.onLine===false));
  }
  return box;
}
function renderExpandedClassUnits({course:c,match,searching,unitCounts,openIds}){
  const activeSort=organizer.sortFor('classes');
  const sortedUnits=sortBrowserItems(c.units,activeSort,'units');
  return renderHierarchyRootPanel({
    panelId:'class-panel-'+c.id,
    fullTitle:c.title,
    units:sortedUnits,
    renderUnit:u=>{
      const m=match.units.get(u.id);
      const open=treeState.isUnitExpanded(u.id,searching,!!m?.items.size);
      const toggleUnit=()=>{treeState.toggleUnit(u.id,searching,open);renderRows();};
      const ur=branchRow('unit',u,c,{expanded:open,toggle:toggleUnit,graceCount:unitCounts.get(u.id)||0});
      marked(ur,m?.title);
      return renderHierarchyUnitCard({
        branchRow:ur,
        expanded:open,
        renderPanel:()=>renderHierarchyItemsPanel({
          items:sortBrowserItems(u.content_items,activeSort,'content'),
          panelId:'unit-panel-'+u.id,
          renderItem:item=>contentRow(item,u,c,m,openIds.has(item.id)?1:0)
        })
      });
    }
  });
}
function applyReadOnlyHints(card){
  if(!latest.readOnly)return;
  for(const control of card.querySelectorAll('button:disabled')){
    if(!control.classList.contains('classes-edit-in-studio'))control.title=control.title?readOnlyHint+' '+control.title:readOnlyHint;
  }
}
function renderClass(match){
  const c=match.course,searching=!!query(),expanded=treeState.isRootExpanded(c.id,searching,match.units.size>0);
  const warnings=teacherGraceWarnings(c,renderNow),unitCounts=new Map(),openIds=new Set();
  for(const {unitId,itemId} of warnings){
    unitCounts.set(unitId,(unitCounts.get(unitId)||0)+1);openIds.add(itemId);
  }
  const cs=classState(c.id);
  const readOnlyClass=Boolean(c.read_only||c.archived_at);
  const card=cloneHtmlTemplate('hierarchy-class-card-template');card.classList.toggle('is-archived',readOnlyClass);
  const alert=renderClassAlert(c,cs);
  if(alert)card.append(alert);
  const toggle=()=>{treeState.toggleRoot(c.id,searching,expanded);renderRows();};
  const row=branchRow('class',c,c,{expanded,toggle,cs,graceCount:warnings.length});marked(row,match.title);card.append(row);
  if(expanded)card.append(renderExpandedClassUnits({course:c,match,searching,unitCounts,openIds}));
  applyReadOnlyHints(card);
  return card;
}
function renderRows(){
  if(!organizerReady||!latest?.dashboard)return;
  renderNow=Date.now();
  const host=$('teaching-classes'),searching=!!query(),sort=organizer.sortFor('classes');
  const results=searchTeachingClasses(organizer.classes(),periods,query(),c=>c.tag_names||[]);
  const signatureFor=match=>{
    const c=match.course;
    return classMatchSignature(match,{searching,expanded:treeState.isRootExpanded(c.id,searching,match.units.size>0),
      unitExpanded:(u,m)=>treeState.isUnitExpanded(u.id,searching,!!m?.items.size),
      context:[account,sort,canEdit(),latest.readOnly,busy,navigator.onLine!==false,classState(c.id),latest?.assignmentActivity?.[c.id]||null,latest?.assignmentAccess?.[c.id]||null,organizer.rowRenderContext(c),teacherGraceWarnings(c,renderNow)]});
  };
  renderBrowserRows(host,results,renderClass,{preserveScheduleLabels:true,scope:account,signatureFor,
    renderHeader:()=>browserSortHeader(organizer,'classes'),headerKey:renderSignature(sort),
    emptyMessage:query()?'No matching classes.':'No classes in this view. Create a class or clear filters.'});
  if(latest.readOnly){
    for(const menu of host.querySelectorAll('.teaching-class .row-menu')){
      const summary=menu.querySelector(':scope > summary');
      if(summary.getAttribute('aria-disabled')==='true')continue;
      summary.setAttribute('aria-disabled','true');
      summary.setAttribute('tabindex','-1');
      const title=summary.getAttribute('title');
      summary.setAttribute('title',title?readOnlyHint+' '+title:readOnlyHint);
      summary.addEventListener('click',event=>event.preventDefault());
      menu.removeAttribute('open');
      menu.querySelector(':scope > .row-menu-options').setAttribute('inert','');
    }
  }
  /** @type {Array<[HTMLElement, boolean]>} */
  const titleVisibility=[];
  for(const card of host.querySelectorAll('.teaching-class')){
    const title=card.querySelector('.class-accordion-row .accordion-name-button'),full=card.querySelector('.hierarchy-full-title');
    if(title&&full instanceof HTMLElement)titleVisibility.push([full,title.clientWidth===0||title.scrollWidth<=title.clientWidth]);
  }
  for(const [full,hidden] of titleVisibility){if(full.hidden!==hidden)full.hidden=hidden;}
  const status=$('class-search-status'),label=query()?results.length+' matching classes':'';
  if(status.textContent!==label)status.textContent=label;
}
function isStudioContent(kind,item,renameOnly){
  return Boolean(item&&!renameOnly&&(kind==='lesson'||kind==='assignment'));
}
function buildStudioDialogOption({kind,item,unit,course,renameOnly,returnFocus,perms,splitSession=null}){
  if(!isStudioContent(kind,item,renameOnly)||!unit||!course||!perms?.studio?.visible)return {};
  const blockedReason=splitSession?.blockedCopy?.message||splitSession?.reason||'';
  return {
    onEditInStudio:()=>run(()=>openInStudio({kind,item,unit,course,returnFocus,splitSession})),
    editInStudioDisabledReason:()=>blockedReason||nodePermissions(kind,item,{course,unit}).studio.reason,
    studioLabel:perms.studio.label,
    studioReadOnly:perms.studio.mode==='view'
  };
}
function classDialogOptions(kind,item,cs){
  if(kind!=='class'||!item)return undefined;
  return {
    saved:(cs?.revision??0)>=1,
    memberCount:cs?.memberCount??0,
    onOpenAccess:onState=>{openClassAccess(item,{onState});}
  };
}
function assignmentDialogOptions(kind,item,course,renameOnly){
  if(kind!=='assignment'||!item||!course||renameOnly)return undefined;
  return {
    summaryText:()=>assignmentAccessLabel(course,item,classState(course.id)).text,
    onOpenAccess:updateSummary=>{
      openAssignmentAccess(item,course,{
        onState:()=>{updateSummary?.(assignmentAccessLabel(course,item,classState(course.id)).text);}
      });
    }
  };
}
function assignmentAccommodationsDialogOptions(kind,item,course,renameOnly){
  if(kind!=='assignment'||!item||!course||renameOnly||isCanonicalQuizAssignment(item))return undefined;
  return {
    onOpenAccommodations:()=>{openAssignmentAccommodations(item,course);}
  };
}
function dialogClassState(kind,item,course){
  if(kind==='class'&&item)return classState(item.id);
  if(kind==='assignment'&&course)return classState(course.id);
  return null;
}
function resolveItemUnit(kind,unit,course,item){
  if((kind!=='assignment'&&kind!=='lesson')||!item||unit)return unit;
  return course?.units?.find(u=>(u.items||u.content_items||[]).some(i=>i.id===item?.id));
}
async function createNodeFromDialog({kind,name,parent}){
  const beforeIds=kind==='class'?new Set(courses().map(c=>c.id)):null;
  const defaults=kind==='class'&&navigator.onLine!==false?await getNewClassSubmissionDefaults():{};
  await command({type:'create',kind,...(parent?{target_id:parent.id}:{}),entity:{title:name,...defaults}});
  if(kind==='class'){
    const added=courses().filter(c=>!beforeIds.has(c.id)).map(c=>c.id);
    await completeDraftClassAddition(added,'Class added successfully as a draft.');
    return;
  }
  if(!parent)return;
  const ownerCourse=kind==='unit'?parent:courses().find(c=>c.units.some(u=>u.id===parent.id));
  const label=kind[0].toUpperCase()+kind.slice(1);
  await completeNestedNodeAddition({
    courseId:ownerCourse?.id||parent.id,
    unitId:kind==='unit'?null:parent.id,
    kind,
    baseMessage:`${label} added successfully as a draft.`
  });
}
/** @param {any} options */
async function submitNodeDialogEdit({kind,item,parent,course,unit,renameOnly,splitSession,name,patch,dateReset}){
  if(!canEdit())throw Error('This workspace is read-only.');
  const excludeId=item?item.id:undefined;
  if(kind==='class'&&findCurrentClassNameMatch(courses(),name,{excludeId,lifecycleActive:true})&&!confirm('A current class already has this name. Continue?'))return false;
  if(!item){
    await createNodeFromDialog({kind,name,parent});
    return true;
  }
  if(renameOnly&&name!==item.title){
    await command({type:'rename',target_id:item.id,title:name});
    return true;
  }
  if(!dateReset&&!Object.keys(patch).length)return true;
  if(kind==='assignment'&&hasProtectedAssignmentChanges(item,patch)){
    const result=await adapter.patchInstructionalContent(
      {accountId:account,kind:'assignment',classId:course.id,unitId:unit.id,itemId:item.id},
      patch,
      {
        splitConfirmed:Boolean(splitSession&&splitSession.confirmed&&splitSession.itemId===item.id),
        onReplacementRequired:({partition,retainedOnlyFormer})=>showProtectedSplitDialog({
          mode:'confirm',
          copy:formatSplitWarningCopy({partition,retainedOnlyFormer})
        })
      }
    );
    if(result.replaced){
      const summary=result.splitSummary;
      reportStudioStatus(formatSplitReminderCopy({
        draftCount:(summary&&summary.draftCount)??0,
        committed:result.committed!==false
      }));
    }
  }else{
    await command({type:'patch',target_id:item.id,fields:patch,dateReset});
  }
  return true;
}

function resolveDialogAccess({kind,item,unit,course,renameOnly}){
  if(!canEdit()||(course&&(course.read_only||course.archived_at)))return null;
  const resolvedUnit=resolveItemUnit(kind,unit,course,item);
  const {lockedActivity,perms}=dialogPermissions(kind,item,course,resolvedUnit);
  if(item&&renameOnly&&!perms.actions.canRename)return null;
  if(item&&!perms.actions.canOpenMetadataDialog)return null;
  return {unit:resolvedUnit,lockedActivity,perms};
}

/** @param {any} opts */
async function editDialog({kind,item,unit,parent,course,renameOnly=false}){
  const access=resolveDialogAccess({kind,item,unit,course,renameOnly});
  if(!access)return;
  unit=access.unit;
  const {lockedActivity,perms}=access;
  const returnFocus=activeFocusElement();
  let splitSession=null;
  if(kind==='assignment'&&item&&!renameOnly){
    const prep=await prepareProtectedAssignmentSession({course,unit,item,perms,entryPoint:'edit_dialog'});
    if(!prep.allowed)return;
    splitSession=prep.session;
  }
  const cs=dialogClassState(kind,item,course);
  const classOptions=classDialogOptions(kind,item,cs);
  const assignmentAccessOptions=assignmentDialogOptions(kind,item,course,renameOnly);
  const assignmentAccommodationsOptions=assignmentAccommodationsDialogOptions(kind,item,course,renameOnly);
  const splitNotice=(splitSession&&splitSession.blockedCopy)||null;
  const {onEditInStudio=null,editInStudioDisabledReason=null,studioLabel=null,studioReadOnly=false}=buildStudioDialogOption({kind,item,unit,course,renameOnly,returnFocus,perms,splitSession});
  openInstructionalNodeDialog({
    kind,item,course,unit,renameOnly,classOptions,assignmentAccessOptions,assignmentAccommodationsOptions,
    lockedActivity,splitNotice,canEdit,onEditInStudio,editInStudioDisabledReason,studioLabel,studioReadOnly,
    onDone:({name,patch,dateReset})=>submitNodeDialogEdit({kind,item,parent,course,unit,renameOnly,splitSession,name,patch,dateReset})
  });
}
async function readStatusOrRedirect(options={}){
  try{
    return await request('/status',options);
  }catch(e){
    if(e?.status===401){
      location.assign('/login?next='+encodeURIComponent('/classes'+location.search));
      return null;
    }
    throw e;
  }
}
let studentMode=false;
let stopWatchingAccount=null;
function resolveClassesMode(user){
  const explicit=new URLSearchParams(location.search).get('view');
  if(explicit==='participating')return 'participating';
  if(explicit==='teaching')return 'teaching';
  return user?.studio_view==='participating'?'participating':'teaching';
}
function readEmbeddedShellUser(){
  account=/** @type {HTMLMetaElement | null} */ (document.querySelector('meta[name="classes-account"]'))?.content||'';
  const rawUser=/** @type {HTMLMetaElement | null} */ (document.querySelector('meta[name="classes-user"]'))?.content||'';
  if(!rawUser)return null;
  try{return JSON.parse(rawUser);}catch{return null;}
}
function applyOnlineShellStatus(initialStatus,cachedShell){
  shellAccountMatches=!cachedShell||account===initialStatus.account_id;
  account=initialStatus.account_id;
  const parsedUser=initialStatus.user||null;
  if(cachedShell){
    document.querySelector('meta[name="classes-account"]')?.setAttribute('content',account);
    document.querySelector('meta[name="classes-user"]')?.setAttribute('content',JSON.stringify(parsedUser));
  }
  return parsedUser;
}
async function resolveShellSession(){
  const parsedUser=readEmbeddedShellUser();
  const cachedShell=Boolean(globalThis.navigator?.serviceWorker?.controller?.scriptURL?.endsWith('/classes-offline-sw.js'));
  const resolved=await resolveClassesShellSession({
    account,
    parsedUser,
    cachedShell,
    marker:CLASSES_OFFLINE_ACCOUNT_MARKER,
    readStatus:readStatusOrRedirect,
    onNotice:notice,
    onApplyOnlineStatus:applyOnlineShellStatus
  });
  if(!resolved)return null;
  account=resolved.account;
  shellAccountMatches=resolved.shellAccountMatches;
  return {parsedUser:resolved.parsedUser,initialStatus:resolved.initialStatus};
}
function watchClassesAccount(accountId){
  stopWatchingAccount?.();
  stopWatchingAccount=studioConnectivity.watchAccount(accountId);
  const expired=()=>{
    try{localStorage.removeItem(CLASSES_OFFLINE_ACCOUNT_MARKER);}catch{ /* Offline storage may be unavailable. */ }
    closeEmbeddedAuthoring();
    disposeAuthoringMedia();
    location.reload();
  };
  const storageChanged=event=>{
    if((event.key===CLASSES_OFFLINE_ACCOUNT_MARKER||event.key===null)&&event.newValue!==String(accountId)){
      closeEmbeddedAuthoring();
      disposeAuthoringMedia();
      location.reload();
    }
  };
  window.addEventListener('still-sign-in-required',expired,{once:true});
  window.addEventListener('storage',storageChanged);
  const prevStop=stopWatchingAccount;
  stopWatchingAccount=()=>{
    prevStop?.();
    window.removeEventListener('still-sign-in-required',expired);
    window.removeEventListener('storage',storageChanged);
  };
}
async function start(){
  // Authenticated account identity is embedded in the shell so IndexedDB and
  // the account menu hydrate before any workspace API request.
  // A worker can also serve HTML cached under a previous session; resolve identity
  // before opening that account’s Activity, IndexedDB or editor lock.
  const resolvedSession=await resolveShellSession();
  if(!resolvedSession)return;
  let {parsedUser,initialStatus}=resolvedSession;
  watchClassesAccount(account);
  mountBackgroundActivity($('background-activity'),{accountId:account});
  if(resolveClassesMode(parsedUser)==='participating'){
    studentMode=true;
    organizer.dispose();
    await startStudentClasses({
      accountId:account,
      user:parsedUser,
      accountMenu,
      onError:error,
      setNotice:notice,
      saveStatusEl:saveStatus,
      saveLabelEl:saveLabel,
      saveTimeEl:saveTime,
      offlineReadinessEl:$('offline-readiness'),
      isOfflineShellReady:()=>offlineShellReady
    });
    return;
  }
  if(parsedUser&&accountMenu){
    accountMenu.setUser(parsedUser,{teacher:true});
  }
  writes=true;
  $('tools').hidden=false;
  const beforeFresh=async()=>{
    const status=initialStatus||await readStatusOrRedirect();initialStatus=null;
    if(!status)return false;
    if(status.user&&accountMenu)accountMenu.setUser(status.user,{teacher:true});
    if(status.account_id!==account){
      writes=false;closeEmbeddedAuthoring();disposeAuthoringMedia();renderControls();renderRows();throw Error('Signed-in account changed. Reload online to open your workspace.');
    }
    writes=status.writes_available===true;
    return true;
  };
  adapter?.close();
  const namespace=teacherClassNamespace({accountId:account,origin:location.origin});
  adapter=createClassesAdapter({
    namespace,
    store:createClassStore(namespace),
    transport:createPreviewTransport(account),
    prepareSave:prepareClassSave,
    backgroundAutosave:true,
    mediaStorage:getAuthoringMedia(),
    onChange:receive,
    onError:e=>error(e.message)
  });
  await adapter.load({beforeFresh});
  cancelAuthoringPreload?.();
  cancelAuthoringPreload=scheduleAuthoringPreload({enabled:canEdit(),win:window});
}
$('add-class').onclick=()=>editDialog({kind:'class'});
$('add-class-from-library').onclick=()=>canEdit()&&run(()=>openLibraryPicker({catalog:libraries(),type:'class',onChoose:async (entry,mode)=>{
  if(!canEdit())throw Error('Workspace is read-only.');
  const title=prompt('Name of new class',entry.title);
  if(title===null)return false;
  return addClassFromLibraryAction({
    entry,
    mode,
    title,
    canEdit,
    getDefaults:()=>studioConnectivity.isOffline()?Promise.resolve({}):getNewClassSubmissionDefaults(),
    instantiate:(source,opts)=>libraries().instantiate(source,opts),
    command,
    onAdded:async course=>{
      treeState.openRoots.add(course.id);
      await completeDraftClassAddition([course.id],'Class added successfully as a draft.');
    }
  });
}}));
$('save').onclick=()=>run(()=>serverAction(()=>adapter.save(),{saving:true}));
$('refresh').onclick=()=>run(()=>serverAction(()=>refreshWithReleaseCheck(()=>adapter.refresh())));
$('discard-reload').onclick=()=>run(()=>{
  if((latest?.dirty||latest?.pending)&&!confirm('Discard all unsaved class changes and reload the latest saved versions from the server? This cannot be undone.'))return;
  return serverAction(()=>adapter.discardAndReload());
});
$('correct').onclick=()=>run(()=>serverAction(()=>adapter.correctRejected()));
$('class-search').oninput=()=>{if(studentMode)return;treeState.clearSearch();renderRows();};
document.addEventListener('click',e=>{for(const d of document.querySelectorAll('.row-menu[open]'))if(!d.contains(e.target))d.open=false;});
const onConnectivityChange=()=>{if(!studentMode){renderControls();renderRows();}};
window.addEventListener('offline',onConnectivityChange);
window.addEventListener('still-studio-connectivity-change',onConnectivityChange);
window.addEventListener('still-studio-online',()=>{
  if(studentMode)return;
  renderControls();
  if(!adapter||!latest?.dashboard)return;
  run(()=>serverAction(async()=>{
    if(latest?.saveableCount>0)await adapter.save();
    await adapter.refresh();
  }));
});
window.addEventListener('beforeunload',e=>{
  if(!studentMode&&(latest?.dirty||latest?.pending)){e.preventDefault();e.returnValue='';}
});
window.addEventListener('pagehide',()=>{stopWatchingAccount?.();stopWatchingAccount=null;if(!studentMode){cancelAuthoringPreload?.();closeEmbeddedAuthoring();disposeAuthoringMedia();clearTimeout(teacherBoundaryTimer);organizer.dispose();libraryCatalog?.close();adapter?.close();}});
hydrateWorkspaceHeader(document.querySelector('.portal-topbar'),{workspace:'classes'});
decorateMenuIcons(document.querySelector('.portal-topbar'));
bindStudioLink($('classes-back'),{preserveTarget:true,allowSameTabFallback:false,getAccountId:()=>account||null,onStatus:reportStudioStatus});
bindStudioLink(document.querySelector('.portal-topbar a.brand'),{getUrl:()=>$('classes-back')?.getAttribute('href')||'/studio',preserveTarget:true,allowSameTabFallback:false,getAccountId:()=>account||null,onStatus:reportStudioStatus});
run(start);
registerClassesOffline(ready=>{offlineShellReady=ready;if(!studentMode)renderOfflineReadiness();});

function dialogPermissions(kind,item,course,unit) {
  const lockedActivity=kind==='assignment'&&item&&course?assignmentActivityFor(course.id,item.id):null;
  const perms=item?nodePermissions(kind,item,{course,unit,lockedActivity:Number(lockedActivity?.students_started||0)>0}):null;
  return {lockedActivity,perms};
}
