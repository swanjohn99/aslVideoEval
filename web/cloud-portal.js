import {assignmentDefaults,createAssignmentDraftControls} from './assignment-draft-controls.js';
import {mountAccountMenu,persistAccountMode} from './account-menu.js';
import {libraryUrl,libraryType,legacyLibraryType} from './library-route.js';
import {getAccountStatus,openSubmissionSettingsDialog} from './submission-settings.js';
import {scheduleDate,scheduleTimestamp,displayScheduleDate,submissionDeadlineLabel} from './schedule-dates.js';
import {createPeriodForm} from './schedule-period-fields.js';
import {attachPlaybackSpeedControls} from './playback-speed.js';
import {runGuardedLifecycleApp} from './lifecycle-app-gate.js';
import {CloudflareStorage, probeVideo} from './cloudflare-storage.js';
import {orderClassesNewestFirst,readClassPeriods,searchTeachingClasses,branchExpanded,setBranchExpanded,findCurrentClassNameMatch} from './cloud-portal-order.js';
import {canCreateAssignmentQuiz} from './assignment-quiz-controls.js';
import {createUploaderPlayerActions,updateUploaderPlayerActions,refreshUploaderPlayerLock,checkPlayerReplacementLock} from './uploader-player-actions.js';
import {parseLmsPackage} from './lms-import.js';
import {createTeachingLibrary} from './teaching-library.js?v=20261127-visible-select';
import {createUnitLessonEditor} from './unit-lesson-editor.js?v=20261203-name-first';
import {createLessonContentEditor,cloneLessonContentMarkup,libraryLessonContent,mountInlineLessonEditor} from './lesson-content-editor.js?v=20261127-add-dialog-imports';
import {hasTeachingDescription} from './teaching-description.js';
import {hasAssignmentLessonContent,lessonHasVideo,flattenLessonText} from './assignment-lesson.js';
import {createUnitLibrary} from './unit-library.js';
import {createClassOrganizer} from './class-organizer-ui.js';
import {browserResults,renderBrowserRows,studentClassRow,jumpToClassYear,browserSortHeader,decorateMenuIcons,decorateTeacherContentRow,contentKindIcon} from './class-browser.js';
import {createStudentPreferenceClient,nextOrganizationChange} from './student-class-preferences.js';
import {contentLifecycleControls,lifecycleScheduleText,mountEmbeddedSchedule} from './content-lifecycle-controls.js';

const $ = id => document.getElementById(id);
const assignmentLessonRoot=cloneLessonContentMarkup($('unit-lesson-preview'),$('assignment-lesson-host'));
const assignmentPreviewUploaderActions = createUploaderPlayerActions({
  checkReplacementLock: destination => checkPlayerReplacementLock(path => request(path),destination),
  isOffline: () => typeof navigator !== 'undefined' && navigator.onLine === false
});
const assignmentPlayerDestination = () => {
  const form=$('text-form');
  return form.elements.action.value === 'assignment' && form.dataset.editId
    ? {kind:'assignment',resourceId:form.dataset.editId} : null;
};
// Keep the existing destination-lock adapter for the editor's authoring controls,
// without mounting its redundant uploader buttons in the playback UI.
const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const fields = form => Object.fromEntries(new FormData(form).entries());
let status, data;
const videoStorage = new CloudflareStorage();
let assignmentVideoFile = null;
let assignmentMediaId = null, assignmentMediaJobId = null;
let selectedLibraryVideo = null, teachingLibraryAccount = null;
let assignmentLessonContent = null;
let assignmentDescriptionNodes = [];
let assignmentOriginalContent = null;
let assignmentAuthoredDraft=assignmentDefaults(),assignmentSource=null,assignmentRevision=null;
const assignmentSourceNotice=document.createElement('div');
$('assignment-lesson-host').before(assignmentSourceNotice);
const assignmentTypeHost=document.createElement('div');assignmentTypeHost.className='assignment-type-host';$('assignment-lesson-host').before(assignmentTypeHost);
const assignmentDraftControls=createAssignmentDraftControls({host:$('assignment-extras'),getDraft:()=>assignmentAuthoredDraft,typeHost:assignmentTypeHost,
  videoTime:()=>$('assignment-video-preview').currentTime,
  onLayout:type=>{const extras=$('assignment-extras'),content=$('assignment-lesson-host');if(type==='quiz')content.after(extras);else $('assignment-lesson-title').closest('label').after(extras);},
  isLocked:()=>assignmentSource?.mode==='link'||$('text-form').dataset.replacementNotAllowed==='true',
  hasVideo:()=>!!($('text-form').dataset.videoAssetId||selectedLibraryVideo?.asset_id||selectedLibraryVideo?.job_id||assignmentMediaJobId||(assignmentVideoFile&&assignmentVideoValidated)),
  onChange:()=>{applyAssignmentSettings();}});
function applyAssignmentSettings(){
  const d=assignmentAuthoredDraft;timedAssignmentEnabled=d.extra_time_seconds!==null;
  $('assignment-extra-time').value=d.extra_time_seconds??0;$('assignment-max-attempts').value=d.max_attempts;
  $('assignment-continuous-recording').checked=!!d.continuous_recording_only;
  $('assignment-text-required').checked=!!d.text_response_required;$('assignment-video-required').checked=!!d.video_response_required;
  $('text-form').dataset.hasQuiz=d.questions.length?'true':'';
}
function renderAssignmentSource(){
  const linked=assignmentSource?.mode==='link',locked=$('text-form').dataset.replacementNotAllowed==='true';
  assignmentSourceNotice.replaceChildren();
  if(assignmentSource?.library_id){
    const label=document.createElement('p');label.textContent=(linked?'Linked to Library: ':'Copied from Library: ')+assignmentSource.library_id;assignmentSourceNotice.append(label);
    if(linked){const edit=document.createElement('a');edit.href=libraryUrl('assignment');edit.textContent='Edit original in Assignment Library';assignmentSourceNotice.append(edit);}
    if(linked&&!locked){const copy=document.createElement('button');copy.type='button';copy.className='secondary';copy.textContent='Create a copy';copy.onclick=()=>{assignmentSource={...assignmentSource,mode:'copy'};renderAssignmentSource();};assignmentSourceNotice.append(copy);}
  }
  assignmentLessonContent?.setLocked(linked||locked);assignmentDraftControls.render();
}

let timedAssignmentEnabled = false;
let quizRedirectPending = false;
let assignmentVideoValidated = false;
let assignmentValidationToken = 0;
let availabilityRefreshTimer=null;
function scheduleAvailabilityRefresh(){clearTimeout(availabilityRefreshTimer);const now=Date.now(),times=[];for(const course of [...(data?.classes_teaching||[]),...(data?.classes_participating||[])]){times.push(course.starts_at,course.ends_at,course.student_organization?.next_change_at);for(const unit of course.units||[]){times.push(unit.starts_at,unit.ends_at);for(const lesson of unit.lessons||[])times.push(lesson.starts_at,lesson.ends_at);for(const assignment of unit.assignments||[])times.push(assignment.release_at,assignment.closes_at,assignment.response_policy?.next_change_at);}}const next=times.map(Number).filter(value=>Number.isFinite(value)&&value>now).sort((a,b)=>a-b)[0];if(next)availabilityRefreshTimer=setTimeout(()=>void refresh().catch(error=>console.warn('Availability refresh failed:',error.message)),Math.min(next-now+250,2147483647));}
// UI adapter for the same D1 destination lock used by student submissions.
// This interface has no automatic lock setter in the present PR.
function setAssignmentVideoLock(locked) {
  const form = $('text-form');
  const newlyLocked = !!locked && form.dataset.replacementNotAllowed !== 'true';
  form.dataset.replacementNotAllowed = String(!!locked);
  $('assignment-lock-notice').hidden = !locked;
  let create=$('locked-create-replacement');
  if(!create){create=actionButton('Create replacement',async()=>{const id=form.dataset.editId;if(!id)return;try{await request('/api/assignments/'+encodeURIComponent(id)+'/replacements',{method:'POST',body:JSON.stringify({client_request_id:crypto.randomUUID()})});await refresh();message('Replacement draft created. Close this editor to open it.');}catch(error){message(error.message,true);}});create.id='locked-create-replacement';$('assignment-lock-notice').after(create);}
  create.hidden=!locked||assignmentSource?.mode==='link';

  assignmentLessonContent?.setLocked(!!locked||assignmentSource?.mode==='link');
  renderAssignmentSource();
  // A background lock must never erase the teacher's unsaved authored draft.
  if (newlyLocked) message('Participation locked this content. Your edits are retained; create a versioned replacement to use them.',true);
  updateUploaderPlayerActions(assignmentPreviewUploaderActions, {
    isUploader: !!(data?.user?.id && (assignmentVideoFile || selectedLibraryVideo || form.dataset.videoAssetId)),
    hasVideo: !!(assignmentVideoFile || selectedLibraryVideo || form.dataset.videoAssetId),closed:!!locked,
    destination:assignmentPlayerDestination()
  });
  // Saving an existing teacher video as a reusable Library reference does
  // not replace the locked assignment's video and must remain possible.
  $('assignment-video-save-library').disabled = !(
    assignmentVideoFile || selectedLibraryVideo?.asset_id || selectedLibraryVideo?.job_id ||
    form.dataset.videoAssetId || hasTeachingDescription(assignmentDescriptionNodes)
  );
}
function restoreLockedAssignmentContent(saved = assignmentOriginalContent) {
  if (!saved) return;
  const form = $('text-form');
  // Discard unaccepted changes when a permanent lock wins. Pending media already
  // accepted by D1 can still finish under the existing media workflow fence.
  assignmentValidationToken++;
  assignmentVideoFile = null; selectedLibraryVideo = null;
  assignmentMediaId = assignmentMediaJobId = null; assignmentVideoValidated = false;
  form.elements.name.value = saved.title;
  assignmentDescriptionNodes = structuredClone(saved.description);
  form.elements.description.value = saved.instructions;
  form.dataset.videoAssetId = saved.assetId || '';
  assignmentLessonContent.select({id:form.dataset.localIdentity,title:saved.title,
    description:assignmentDescriptionNodes,assetId:saved.assetId});
  assignmentLessonContent.restoreDescription(form.dataset.localIdentity,assignmentDescriptionNodes);
  showAssignmentPreview(null,saved.assetId || '');
}
async function refreshAssignmentVideoLock() {
  const form = $('text-form'), assignmentId = form.dataset.editId;
  if (form.elements.action.value !== 'assignment' || !assignmentId) return false;
  if (form.dataset.replacementNotAllowed === 'true') return true;
  const identity = form.dataset.localIdentity;
  // Share the player's in-flight D1 lookup with the native authoring controls.
  const state = await refreshUploaderPlayerLock(assignmentPreviewUploaderActions,{force:true});
  if (state.status === 'unavailable') throw new Error('Could not verify the current assignment video lock.');
  if (state.status === 'stale') return false;
  if (form.dataset.editId !== assignmentId || form.dataset.localIdentity !== identity || form.elements.action.value !== 'assignment' || (!$('text-dialog').open && !returnToLibraryEditor)) return false;
  if (state.locked) setAssignmentVideoLock(true);
  return form.dataset.replacementNotAllowed === 'true';
}
const attachmentKey = () => 'still-pending-media-attachments-v1:' + (videoStorage.user?.id || '');
function pendingAttachments() {
  try {return JSON.parse(localStorage.getItem(attachmentKey()) || '[]');} catch {return [];}
}
function retainAttachments(items) {
  try {
    if (items.length) localStorage.setItem(attachmentKey(),JSON.stringify(items));
    else localStorage.removeItem(attachmentKey());
  } catch (error) {console.warn('Could not retain pending media attachments:',error.message);}
}
async function resumePreparedAttachment(bindingId) {
  const binding = pendingAttachments().find(item => item.id === bindingId);
  if (!binding) return null;
  const synced = await videoStorage.mediaSession.awaitSynced(binding.job_id);
  if (!pendingAttachments().some(item => item.id === binding.id)) return null;
  const assetId = synced?.asset_id || synced?.asset?.id || synced?.receipt?.asset_id;
  if (!assetId) throw new Error('The saved video has no server asset.');
  let result;
  try {
    result=await request('/api/media/attachments',{method:'POST',body:JSON.stringify({
      client_request_id:binding.id,asset_id:assetId,...binding.destination,
    })});
  } catch(error) {
    if(error.code !== 'REPLACEMENT_NOT_ALLOWED') throw error;
    // A rejected attachment is not an accepted assignment workflow. Never retry it.
    retainAttachments(pendingAttachments().filter(item => item.id !== binding.id));
    return null;
  }
  retainAttachments(pendingAttachments().filter(item => item.id !== binding.id));
  return result;
}
function resumePreparedAttachments() {
  for (const binding of pendingAttachments()) void resumePreparedAttachment(binding.id)
    .catch(error => console.warn('Private media attachment will retry:',error.message));
}
function updateTimedControls() {
  const form=$('text-form');
  const savedAssetId = form.dataset.videoAssetId;
  const hasVideo = assignmentVideoFile ? assignmentVideoValidated : lessonHasVideo({assetId:savedAssetId,library:selectedLibraryVideo});
  const toggle = $('assignment-timed-toggle');
  toggle.disabled = !hasVideo && !timedAssignmentEnabled;
  toggle.textContent = timedAssignmentEnabled ? 'Timed assignment' : 'Turn into a Timed Assignment';
  $('assignment-regular-toggle').setAttribute('aria-pressed',String(!timedAssignmentEnabled));
  toggle.setAttribute('aria-pressed', String(timedAssignmentEnabled));
  toggle.setAttribute('aria-expanded', String(timedAssignmentEnabled));
  $('assignment-extra-time-label').hidden = !timedAssignmentEnabled;
  $('assignment-extra-time').disabled = !timedAssignmentEnabled;
  $('assignment-attempts-label').hidden = !timedAssignmentEnabled;
  const continuousEligible = $('text-form').elements.action.value === 'assignment' && !$('text-form').dataset.hasQuiz;
  $('assignment-continuous-label').hidden = !continuousEligible;
  $('assignment-continuous-note').hidden = !continuousEligible;
  $('assignment-continuous-recording').disabled = !continuousEligible;
  updateResponseRequirementControls(form,timedAssignmentEnabled);
  $('assignment-max-attempts').disabled = !timedAssignmentEnabled;
  const canCreateQuiz = canCreateAssignmentQuiz({
    isAssignment: $('text-form').elements.action.value === 'assignment',
    isTimed: timedAssignmentEnabled,
    savedAssetId: selectedLibraryVideo ? (selectedLibraryVideo.asset_id || '') : savedAssetId,
    candidateFile: assignmentVideoFile,
    candidateValidated: assignmentVideoValidated,
  });
  $('create-quiz').disabled = !canCreateQuiz;
  $('create-quiz').title = canCreateQuiz ? 'Save this assignment and open the quiz editor.'
    : timedAssignmentEnabled ? 'Video quizzes are unavailable for timed assignments.'
    : 'Finish recording or choosing a valid video to create a quiz.';
  $('assignment-quiz-note').textContent = timedAssignmentEnabled
    ? 'Video quizzes are unavailable for timed assignments.'
    : assignmentVideoFile && !assignmentVideoValidated ? 'Checking video before enabling the quiz…'
    : !hasVideo ? 'Record or upload a video to enable Create quiz.'
    : assignmentVideoFile ? 'Video ready. Create quiz will save and upload it before opening the editor.'
    : 'Attached video is ready for quiz questions.';
  for(const id of ['assignment-response-requirements','assignment-continuous-label','assignment-continuous-note','assignment-evaluation-controls','assignment-quiz-controls'])$(id).hidden=true;
  $('assignment-timing-note').textContent = timedAssignmentEnabled
    ? 'Time allowed: video duration plus the extra seconds entered.'
    : !hasVideo ? 'Add a video to enable timed assignments.' : 'Students can submit a regular video response.';
}
function updateResponseRequirementControls(form,timedAssignmentEnabled) {
  const quiz=form.dataset.hasQuiz==='true',locked=form.dataset.replacementNotAllowed==='true';
  $('assignment-text-required').disabled=locked;
  $('assignment-video-required-label').hidden=quiz;
  if(timedAssignmentEnabled)$('assignment-video-required').checked=true;
  $('assignment-video-required').disabled=timedAssignmentEnabled||quiz||locked;
  $('assignment-response-note').textContent=quiz
    ? 'Quiz checkpoints are required; an overall written response is optional.'
    : timedAssignmentEnabled ? 'Timed assignments always require a recorded response.'
    : 'Students submit every required response component together.';
}
function showAssignmentPreview(file = null, assetId = '', filename = '') {
  // One shared lesson preview for Unit and Assignment. Only IndexedDB-backed
  // asset references are passed to the player: the Blob is never duplicated.
  const form=$('text-form');
  const effectiveAsset=assetId || selectedLibraryVideo?.asset_id || '';
  assignmentLessonContent?.refreshMedia({
    id:form.dataset.localIdentity,
    assetId:effectiveAsset.startsWith('local:') ? null : effectiveAsset,
    localId:effectiveAsset.startsWith('local:') ? effectiveAsset : (selectedLibraryVideo?.local_id || null),
    pendingJobId:assignmentMediaJobId || selectedLibraryVideo?.job_id || null
  });
  updateUploaderPlayerActions(assignmentPreviewUploaderActions,{
    isUploader:!!(data?.user?.id && (file || effectiveAsset || assignmentMediaJobId)),
    hasVideo:!!(file || effectiveAsset || assignmentMediaJobId),
    closed:form.dataset.replacementNotAllowed==='true',
    destination:assignmentPlayerDestination()
  });
  if(form.elements.action.value==='assignment'){updateTimedControls();assignmentDraftControls.render();}
}

async function queueUnitVideo(file, unitId) {
  return attachPreparedVideo(file, {kind:'unit_feedback',unit_id:unitId,
    title:(file.name || 'Unit video').replace(/\.[^.]+$/, '').slice(0,200),
    filename:file.name || 'unit-video.webm'});
}

async function queueAssignmentVideo(file, assignmentId) {
  return attachPreparedVideo(file, {kind:'assignment',assignment_id:assignmentId,
    filename:file.name || 'assignment-video.webm'});
}

async function attachPreparedVideo(file, destination) {
  if (!assignmentMediaId) throw new Error('The video has not been saved on this device.');
  return queueMediaBinding(assignmentMediaJobId, destination);
}
function queueMediaBinding(jobId, destination) {
  if (!jobId) throw new Error('The private video upload is not queued.');
  const id = crypto.randomUUID();
  const binding = {id,job_id:jobId,destination:{...destination,content_revision_id:assignmentRevision,
    ...(destination.kind === 'assignment' ? {expected_asset_id:$('text-form').dataset.videoAssetId || null} : {})}};
  // One saved Library video may be attached to several units/assignments
  // while its single R2 upload is still pending. Deduplicate the destination,
  // never the shared upload job ID.
  retainAttachments([...pendingAttachments().filter(item =>
    !(item.destination.kind === destination.kind &&
      (item.destination.assignment_id || item.destination.unit_id) === (destination.assignment_id || destination.unit_id))),binding]);
  void resumePreparedAttachment(id).catch(error => console.warn('Private media attachment will retry:',error.message));
  return {jobId,bindingId:id};
}

async function attachSelectedLibraryVideo(destination, {waitForUpload = false} = {}) {
  const item = selectedLibraryVideo;
  if (!item) return;
  const payload = {...destination, ...(destination.kind === 'assignment'
    ? {expected_asset_id:$('text-form').dataset.videoAssetId || null} : {})};
  if (item.asset_id) {
    await request('/api/media/attachments',{method:'POST',
      body:JSON.stringify({...payload,asset_id:item.asset_id,client_request_id:crypto.randomUUID()})});
  } else if (item.job_id) {
    const receipt = queueMediaBinding(item.job_id,destination);
    if (waitForUpload) await resumePreparedAttachment(receipt.bindingId);
  } else throw new Error('The selected Library video has no locally saved media.');
}
async function uploadAssignmentVideo(file, assignmentId) {
  const receipt = await queueAssignmentVideo(file,assignmentId);
  $('assignment-video-status').textContent = 'Waiting for the saved video to finish synchronizing…';
  await resumePreparedAttachment(receipt.bindingId);
}


async function request(path, options = {}) {
  const reset=path.match(/^\/api\/assignments\/([^/]+)\/evaluation-attempts\/([^/]+)$/);
  if(reset && options.method==='DELETE') {
    path=`/api/teacher/assignments/${reset[1]}/attempts/${reset[2]}/reset`;
    options={...options,method:'POST',body:JSON.stringify({protocol_version:2,client_request_id:crypto.randomUUID()})};
  }
  const response = await fetch(path, {credentials: 'same-origin', ...options, headers: {'Content-Type': 'application/json', ...(options.headers || {})}});
  let result = {};
  try { result = await response.json(); } catch {}
  if (!response.ok) {
    const error=new Error(result.error?.message || result.error || `Request failed (${response.status}).`);
    error.code=result.error?.code || result.code;error.status=response.status;
    error.conflicting_ids=result.error?.conflicting_ids || result.conflicting_ids || [];
    throw error;
  }
  return result;
}
function message(text, error = false) {
  const modalError=$('assignment-edit-error');
  if(error&&modalError&&$('text-dialog').open&&$('text-dialog').classList.contains('hierarchy-content-modal')){modalError.hidden=false;modalError.textContent=text;modalError.scrollIntoView({block:'nearest'});}
  const box = $('message'); box.hidden = false; box.textContent = text; box.className = error ? 'error' : '';
  clearTimeout(message.timer); message.timer = setTimeout(() => { box.hidden = true; }, 7000);
}
const classesPageTitle = document.title;
let returnToLibraryEditor = false, skipNextEditorClose = false;
let inlineAssignmentHost = null, inlineAssignmentMount = null;
let inlineAssignmentBaseline = null, modalAssignmentBaseline = null;
let inlineCreationHost = null, inlineCreationMount = null, inlineCreationBaseline = null;
function creationDraftSnapshot(){
  const form=$('text-form');
  return JSON.stringify([form.elements.name.value,$('class-video-retention').value,
    $('class-scheduled').getAttribute('aria-pressed'),form.dataset.scheduleTimezone,form.dataset.deadlineTime,
    classCreationSchedule?.begin.input.value||'',classCreationSchedule?.period.mode.value||'',classCreationSchedule?.period.duration.value||'',unitCreationSchedule?.begin.input.value||'',unitCreationSchedule?.period.mode.value||'',unitCreationSchedule?.period.duration.value||'',classCreationSchedule?.period.endInput.value||'',unitCreationSchedule?.period.endInput.value||'']);
}
function assignmentDraftSnapshot(){
  const form=$('text-form');
  return JSON.stringify({
    source:assignmentSource,settings:assignmentAuthoredDraft,
    title:form.elements.name.value,
    description:assignmentDescriptionNodes,
    video:form.dataset.videoAssetId||null,
    selected:selectedLibraryVideo?.asset_id||selectedLibraryVideo?.job_id||null,
    upload:assignmentMediaJobId||assignmentVideoFile?.name||null,
    timed:timedAssignmentEnabled,
    extra:$('assignment-extra-time').value,
    attempts:$('assignment-max-attempts').value,
    continuous:$('assignment-continuous-recording').checked,
    text:$('assignment-text-required').checked,
    videoRequired:$('assignment-video-required').checked
  });
}
let returnToUnitLessonEditor = false, pickingUnitLesson = false;

function enterTeachingLibrary({type, selecting, navigate}) {
  if (selecting && $('text-dialog').open && !inlineAssignmentHost) {
    returnToLibraryEditor = true;
    skipNextEditorClose = true;
    $('text-dialog').close();
  }
  if (selecting && $('unit-lessons-dialog').open && !unitLessonEditor.isInline()) {
    returnToUnitLessonEditor = true;
    $('unit-lessons-dialog').close();
  }
  $('dashboard').hidden = true;
  $('classes-header-controls').hidden = true;
  document.querySelector('.teaching-menu').open = false;
  document.body.classList.add('teaching-library-route');
  document.title = (type === 'unit' ? 'Lesson Library' : 'Assignment Library') + ' · ClipResponse';
  if (navigate && location.pathname+location.search !== libraryUrl(type))
    history.pushState({clipresponseTeachingLibrary:type}, '', libraryUrl(type));
  window.scrollTo(0,0);
}
function leaveTeachingLibrary({navigate,selectingEntry=false}) {
  document.body.classList.remove('teaching-library-route');
  if (data?.user) { $('dashboard').hidden = false; $('classes-header-controls').hidden = false; }
  document.title = classesPageTitle;
  if (returnToLibraryEditor) {
    returnToLibraryEditor = false;
    $('text-dialog').showModal();
  }
  if (!selectingEntry && unitLessonEditor.isInline()) pickingUnitLesson=false;
  if (returnToUnitLessonEditor) {
    returnToUnitLessonEditor = false;
    // The Library closes before delivering the chosen entry. Keep the target
    // until onChoose runs, but clear it on an ordinary cancel/back.
    if(!selectingEntry)pickingUnitLesson = false;
    $('unit-lessons-dialog').showModal();
  }
  if (navigate) {
    if (history.state?.clipresponseTeachingLibrary) history.back();
    else history.replaceState(history.state, '', '/classes');
  }
}
const teachingLibrary = createTeachingLibrary({
  request, storage:videoStorage, notify:message, onChoose:useTeachingLibraryVideo,
  onOpen:enterTeachingLibrary, onClose:leaveTeachingLibrary
});
let unitLibraryReturnUrl=null;
const unitLibrary=createUnitLibrary({request,notify:message,onInsert:()=>refresh(),
  onOpen:()=>{
    if(!unitLibraryReturnUrl){
      unitLibraryReturnUrl=location.pathname+location.search+location.hash;
      history.replaceState(history.state,'',libraryUrl('composition'));
    }
  },
  onClose:()=>{
    if(unitLibraryReturnUrl){
      history.replaceState(history.state,'',unitLibraryReturnUrl);unitLibraryReturnUrl=null;
    }
  }
});
const unitLessonEditor = createUnitLessonEditor({
  request,storage:videoStorage,notify:message,
  pickLibrary:type=>{
    pickingUnitLesson=true;
    teachingLibrary.open(type,{select:true});
  },
  saveToLibrary:entry=>teachingLibrary.saveFromEditor(entry),
  onSaved:()=>refresh(),onInlineClose:()=>renderDashboard()
});
function syncTeachingLibraryRoute() {
  if (!data?.user) return;
  if(location.pathname==='/library') {
    // Browser Forward to a previous picker cannot restore its in-memory target.
    // Load the independent library rather than attach to a stale class editor.
    location.replace(libraryUrl(libraryType(location.search)));return;
  }
  const type=legacyLibraryType(location.hash);
  if(type){location.replace(libraryUrl(type));return;}
  teachingLibrary.close({navigate:false});
}
window.addEventListener('popstate',syncTeachingLibraryRoute);
window.addEventListener('hashchange',syncTeachingLibraryRoute);
function useTeachingLibraryVideo(entry) {
  if(pickingUnitLesson){
    pickingUnitLesson=false;unitLessonEditor.importLibraryEntry(entry);return;
  }
  const form=$('text-form');
  if(!form.dataset.localIdentity || (!returnToLibraryEditor && !$('text-dialog').open))return;
  const imported=libraryLessonContent(entry);
  const assetId=imported.assetId || imported.localId || '';
  if(form.dataset.replacementNotAllowed==='true')return;
  if(form.elements.action.value==='assignment'){
    form.elements.name.value=imported.title;$('assignment-lesson-title').value=imported.title;
    assignmentDescriptionNodes=structuredClone(imported.description);
    assignmentLessonContent.restoreDescription(form.dataset.localIdentity,assignmentDescriptionNodes);
    form.elements.description.value=flattenLessonText(assignmentDescriptionNodes).slice(0,10000);
    assignmentSource=entry.content_revision_id?{mode:entry.reuse_mode||'copy',library_id:entry.id,revision_id:entry.content_revision_id}:null;
    assignmentAuthoredDraft={...assignmentDefaults(),...(entry.library_type==='assignment'?structuredClone(entry.assignment||{}):{})};
    selectedLibraryVideo=entry;assignmentVideoFile=null;assignmentVideoValidated=false;assignmentMediaId=assignmentMediaJobId=null;
    form.dataset.videoAssetId=imported.assetId||'';
    applyAssignmentSettings();renderAssignmentSource();showAssignmentPreview(null,assetId,entry.title);
  }
  setAssignmentVideoLock(form.dataset.replacementNotAllowed==='true');
  updateTimedControls();
  if(inlineAssignmentHost&&!form.dataset.editId)
    requestAnimationFrame(()=>$('assignment-lesson-title').focus({preventScroll:true}));
}
function authMessage(text, error = false) { const box = $('auth-message'); box.textContent = text; box.className = error ? 'status error' : 'status'; }
const accountMenu = mountAccountMenu($('account-menu-host'),{onSwitchMode:async view=>{if(dismissInlineEditor(false))await persistAccountMode(view);}});
function showAuth() {
  $('auth').hidden = false; $('dashboard').hidden = true; $('teaching-library-page').hidden = true;
  document.body.classList.remove('teaching-library-route', 'cloud-classes-mode'); $('account-actions').hidden = true;
  $('classes-header-controls').hidden = true;
  accountMenu.setUser(null);
  document.body.classList.add('landing-mode'); $('landing-nav').hidden = false;
  // Explicitly pass the requested destination to both providers; safeNext
  // validates it server-side, in addition to the existing login-next cookie.
  const next=new URLSearchParams(location.search).get('next');
  for(const provider of ['google','microsoft']){
    const target='/api/auth/'+provider+'/start';
    $(provider+'-sign-in').href=next?target+'?'+new URLSearchParams({next}):target;
  }
  $('google-sign-in').hidden = !status?.google_configured;
  $('microsoft-sign-in').hidden = !status?.microsoft_configured;
  if (!status?.google_configured && !status?.microsoft_configured) authMessage('Sign-in is not configured yet. Please check back soon.');
}
async function prepareAssignmentVideo(file, source) {
  const token = ++assignmentValidationToken;
  if ($('text-form').elements.action.value === 'assignment') {
    try {if(await refreshAssignmentVideoLock()) return false;}
    catch(error) {console.warn('Could not refresh video lock:',error.message);}
  }
  selectedLibraryVideo = null;
  assignmentVideoFile = file;
  assignmentVideoValidated = false;
  if (!file || !file.size || file.size > 2 * 1024 ** 3)
    throw new Error('Choose a video no larger than 2 GB.');
  // Validate bytes locally BEFORE D1 accepts a teacher replacement.
  // Otherwise an unusable file could invalidate the previous instructional asset.
  let measured;
  try {
    measured = await probeVideo(file);
    if (!(measured.duration > 0 && measured.width > 0 && measured.height > 0))
      throw new Error('The selected video does not contain usable media.');
  } catch (error) {
    if (token === assignmentValidationToken) {
      assignmentVideoFile = null;
      assignmentVideoValidated = false;
      assignmentMediaId = assignmentMediaJobId = null;
      showAssignmentPreview(null,$('text-form').dataset.videoAssetId);
      $('assignment-video-status').textContent = 'Video not ready: ' + error.message;
      updateTimedControls();
    }
    throw error;
  }
  if (token !== assignmentValidationToken || !$('text-dialog').open) return false;
  // Existing assignment: OK/record Save queues the logical destination.
  // New assignment: stage privately until the parent assignment gets its ID.
  const assignmentId = $('text-form').elements.action.value === 'assignment'
    ? $('text-form').dataset.editId : '';
  const saved = await videoStorage.saveVideo(file,{
    kind:'reference',
    filename:file.name || 'video.webm',
    metadata:{private_parent_form:$('text-form').dataset.localIdentity}
  });
  if (token !== assignmentValidationToken || !$('text-dialog').open) return false;
  assignmentMediaId = String(saved.id).slice(6);
  assignmentMediaJobId = saved.job_id;
  assignmentVideoValidated = true;
  showAssignmentPreview(null,'local:' + assignmentMediaId,file.name);
  $('assignment-video-status').textContent = 'Video ready.';
  updateTimedControls();
  return true;
}

function openText(action, parent, title, assignment = false, current = null, inlineHost = null) {
  if (!dismissInlineEditor(false)) return;
  const form = $('text-form');
  const dialog = $('text-dialog');
  if (dialog.open) return;
  if (assignment && inlineHost?.isConnected) {
    inlineAssignmentHost = inlineHost;
    inlineAssignmentMount = mountInlineLessonEditor(dialog,inlineHost);
  } else if (inlineHost?.isConnected) {
    inlineCreationHost = inlineHost;
    inlineCreationMount = mountInlineLessonEditor(dialog,inlineHost);
  }
  const unit = action === 'unit';
  const hasVideoControls = assignment;
  form.reset();
  form.dataset.replacementNotAllowed = 'false';
  $('assignment-lock-notice').hidden = true;
  assignmentOriginalContent = null;
  assignmentSource=current?.source?structuredClone(current.source):null;
  assignmentRevision=current?.content_revision_id||null;
  assignmentAuthoredDraft={...assignmentDefaults(),...structuredClone(current?.content?.assignment||{})};
  if(current?.content)current={...current,name:current.content.title,description_rich:current.content.description,video_asset_id:current.content.asset_id,...current.content.assignment};
  assignmentLessonContent.setLocked(false);
  assignmentLessonContent.setLibraryImportVisible(false);
  form.dataset.localIdentity = current?.id || crypto.randomUUID();
  quizRedirectPending = false;
  selectedLibraryVideo = null;
  assignmentValidationToken++;
  assignmentVideoValidated = false;
  form.elements.action.value = action;
  form.elements.parent.value = parent || '';
  form.dataset.editId = current?.id || '';
  const deleteAssignment=$('assignment-delete');
  deleteAssignment.hidden=!(assignment && current?.id);
  deleteAssignment.disabled=!!current?.has_submissions&&!data?.content_lifecycle_active;
  deleteAssignment.title=deleteAssignment.disabled?'Cannot delete an assignment that has student submissions.':'';
  $('assignment-delete-error').hidden=true;
  $('assignment-delete-error').textContent='';
  $('assignment-edit-error').hidden=true;$('assignment-edit-error').textContent='';
  form.elements.name.value = current?.name ?? current?.value ?? '';
  $('text-title').textContent = title;
  $('text-title').hidden = !!inlineAssignmentHost;
  dialog.classList.toggle('hierarchy-content-modal',!!(assignment&&current?.id&&!inlineAssignmentHost));
  $('assignment-dialog-close').hidden=!(assignment&&current?.id&&!inlineAssignmentHost);
  dialog.classList.toggle('hierarchy-creation-editor',!!inlineCreationHost);
  dialog.setAttribute('aria-labelledby','text-title');
  $('creation-collapse').hidden=!inlineCreationHost;
  $('text-name-label').textContent=action==='class'?'Class name':unit?'Unit name':action==='assignment'?'Assignment name':'Name';
  form.elements.name.placeholder=inlineCreationHost?`Enter a ${action} name`:'';
  const submit=form.querySelector('.actions button:last-child');
  submit.textContent=inlineCreationHost?`Create ${action}`:'Save';
  submit.disabled=!!inlineCreationHost;
  $('creation-status').hidden=!inlineCreationHost;
  $('creation-status').textContent=`New ${action} · Nothing saved`;
  $('creation-error').hidden=true;$('creation-error').textContent='';
  $('name-label').hidden = false;
  $('description-label').hidden = true;
  $('name-label').hidden = assignment;
  $('text-dialog').classList.toggle('lesson-authoring-dialog',hasVideoControls);
  form.classList.remove('unit-video-mode');
  $('class-video-retention-label').hidden = action !== 'class';
  $('class-creation-settings').hidden=action!=='class';
  $('class-creation-settings').open=false;
  $('class-creation-help').textContent=data?.content_lifecycle_active
    ? 'New classes stay in Draft until published. Dates organize navigation and provide assignment deadline guidance.'
    : 'Ongoing classes stay under Current. Dates organize navigation and provide assignment deadline guidance.';
  $('class-period-fields').hidden=action!=='class'||!!current?.id;
  const scheduled=action==='class'&&current?.starts_at!=null&&current?.ends_at!=null;
  form.dataset.timingRevision=String(current?.timing_revision||0);
  $('class-ongoing').setAttribute('aria-pressed',String(!scheduled));$('class-scheduled').setAttribute('aria-pressed',String(scheduled));
  $('class-ongoing').classList.toggle('secondary',scheduled);$('class-scheduled').classList.toggle('secondary',!scheduled);
  form.dataset.scheduleTimezone='';
  form.dataset.deadlineTime='';
  const creationFields=$('class-schedule-dates');creationFields.replaceChildren();classCreationSchedule=null;
  const unitFields=$('unit-creation-dates');unitFields.replaceChildren();unitCreationSchedule=null;unitFields.hidden=true;
  if(unit&&!current?.id){const course=data?.classes_teaching?.find(row=>row.id===parent);if(course?.submission_settings_configured){
    unitCreationSchedule=createPeriodForm({kind:'unit',creating:true,timezone:course.schedule_timezone,deadlineTime:course.submission_deadline_time,parentStart:course.starts_at,parentEnd:course.ends_at});
    unitCreationSchedule.period.mode.value='none';unitCreationSchedule.period.refresh();unitFields.append(unitCreationSchedule.group);unitFields.hidden=false;
    const note=document.createElement('p');note.className='form-note';note.textContent='Optional unit dates. Blank start inherits availability; choose whole weeks for an independent end date.';unitFields.append(note);
  }}
  $('class-creation-timezone').textContent='Set submission deadline';
  if(action==='class'&&!current?.id&&data?.user?.default_schedule_timezone&&data.user.default_submission_deadline_time)updateCreationDeadlineSettings(data.user.default_schedule_timezone,data.user.default_submission_deadline_time);
  creationFields.hidden=!scheduled;if(classCreationSchedule)classCreationSchedule.setDisabled(!scheduled);
  $('class-video-retention').value = String(current?.video_retention_days || 60);
  form.elements.name.required = true;
  form.elements.description.required = false;
  assignmentDescriptionNodes=assignment
    ? (Array.isArray(current?.description_rich)&&hasTeachingDescription(current.description_rich)
      ? structuredClone(current.description_rich)
      : current?.description ? [{type:'p',children:[{type:'text',text:current.description}]}] : [])
    : [];
  form.elements.description.value = current?.description || '';
  if (assignment) assignmentOriginalContent = {title:form.elements.name.value,
    description:structuredClone(assignmentDescriptionNodes),instructions:form.elements.description.value,
    assetId:current?.video_asset_id || null};
  assignmentLessonContent.select(hasVideoControls?{
    id:form.dataset.localIdentity,
    title:assignment?(current?.name??current?.value??''):'',
    description:assignmentDescriptionNodes,
    assetId:assignment?(current?.video_asset_id||null):null
  }:null);
  assignmentVideoFile = null;
  assignmentMediaId = null; assignmentMediaJobId = null;
  form.dataset.videoAssetId = assignment ? (current?.video_asset_id || '') : '';
  timedAssignmentEnabled = assignment && current?.extra_time_seconds != null;
  form.dataset.hasQuiz = assignment && Number(current?.quiz_question_count || 0) > 0 ? 'true' : '';
  $('assignment-continuous-recording').checked = !!current?.continuous_recording_only;
  $('assignment-text-required').checked=!!current?.text_response_required;
  $('assignment-video-required').checked=current?.video_response_required===undefined?true:!!current.video_response_required;
  $('assignment-video-actions').hidden = !hasVideoControls;
  $('assignment-extras').hidden = !assignment;
  $('assignment-quiz-controls').hidden = !assignment;
  $('assignment-evaluation-controls').hidden = !assignment;
  $('assignment-video-status').textContent = assignment && current?.video_asset_id
    ? 'Video attached. Recording, uploading, or choosing a Library video replaces it.'
    : '';
  $('assignment-extra-time').value = current?.extra_time_seconds ?? '0';
  $('assignment-max-attempts').value = current?.max_attempts ?? 1;
  showAssignmentPreview(null, assignment ? current?.video_asset_id : '', current?.video_filename);
  // Apply the destination lock after the new selection and media are initialized.
  setAssignmentVideoLock(!!(assignment && current?.replacement_not_allowed));
  if (inlineAssignmentMount) inlineAssignmentMount.show();
  else if (inlineCreationMount) inlineCreationMount.show();
  else dialog.showModal();
  if(assignment){applyAssignmentSettings();renderAssignmentSource();
    $('assignment-evaluation-controls').hidden=true;$('assignment-quiz-controls').hidden=true;
  }
  assignmentEmbeddedSchedule?.dispose();assignmentEmbeddedSchedule=null;
  const scheduleHost=$('assignment-edit-schedule'),disclosure=$('assignment-schedule-disclosure');scheduleHost.replaceChildren();disclosure.hidden=true;disclosure.open=false;disclosure.querySelector('summary').textContent='Schedule';
  if(assignment&&current?.id&&data?.content_lifecycle_active){
    const course=data.classes_teaching.find(row=>row.units.some(unit=>unit.id===parent));
    if(course){disclosure.hidden=false;disclosure.querySelector('summary').textContent='Schedule · '+lifecycleScheduleText({...current,kind:'assignment'},course.schedule_timezone||'UTC');assignmentEmbeddedSchedule=mountEmbeddedSchedule({host:scheduleHost,kind:'assignment',id:current.id,course,request,onChange:()=>refresh()});}
  }
  inlineAssignmentBaseline=inlineAssignmentHost?assignmentDraftSnapshot():null;
  modalAssignmentBaseline=assignment&&current?.id&&!inlineAssignmentHost?assignmentDraftSnapshot():null;
  inlineCreationBaseline=inlineCreationHost?creationDraftSnapshot():null;
  if(inlineCreationHost)form.elements.name.focus({preventScroll:true});
  if (assignment && !current?.id)
    requestAnimationFrame(()=>{
      if(!document.body.classList.contains('teaching-library-route'))
        $('assignment-lesson-title').focus({preventScroll:true});
    });
  if (assignment && current?.id) {
    void refreshAssignmentVideoLock().catch(error => console.warn('Could not refresh video lock:',error.message));
  }
}
function empty(text) { const node = document.createElement('p'); node.className = 'empty-card'; node.textContent = text; return node; }
function assignmentRows(course, unit, view, rowTag = 'div') {
  const fragment = document.createDocumentFragment();
  for (const assignment of unit.assignments) {
    if (view === 'teaching') {
      const item=document.createElement('div');item.className='teaching-content-item';
      const edit=actionButton(assignment.title,()=>openText('assignment',unit.id,'Edit assignment',true,{
        ...assignment,id:assignment.id,name:assignment.title,description:assignment.instructions,
        description_rich:assignment.description_rich,video_asset_id:assignment.video_asset_id,
        extra_time_seconds:assignment.extra_time_seconds,max_attempts:assignment.max_attempts,
        continuous_recording_only:assignment.continuous_recording_only,quiz_question_count:assignment.quiz_question_count,
        video_filename:assignment.video_filename,replacement_not_allowed:assignment.replacement_not_allowed,
        has_submissions:assignment.has_submissions,release_at:assignment.release_at,
        closes_at:assignment.closes_at,timing_revision:assignment.timing_revision
      }));
      edit.classList.add('teaching-content-button');
      edit.title='Edit assignment: '+assignment.title;
      if(!item.library_id&&(item.can_create_replacement??(item.replacement_not_allowed&&!item.replacement_children?.some(child=>!child.release_at)))){row.append(actionButton('Create replacement',async()=>{try{await request('/api/assignments/'+encodeURIComponent(item.id)+'/replacements',{method:'POST',body:JSON.stringify({client_request_id:crypto.randomUUID()})});await refresh();}catch(error){message(error.message,true);}}));}
      const sync=document.createElement('span');sync.className='form-note assignment-upload-status';
      sync.dataset.assignmentUploadId=assignment.id;
      item.append(edit,sync);fragment.append(item);
      continue;
    }
    const row = document.createElement(rowTag); row.className = 'assignment-row';
    const detail = document.createElement('div'); detail.innerHTML = `<strong>${escapeHTML(assignment.title)}</strong><p>${escapeHTML(assignment.instructions || '')}</p>`;
    if (assignment.extra_time_seconds !== null && !assignment.video_asset_id) {
      const note = document.createElement('p'); note.className = 'form-note';
      note.textContent = 'Teacher video is still synchronizing. Timed evaluation is not available yet.';
      detail.append(note);
    }
    const link = document.createElement('a'); link.className = 'button'; link.textContent = assignment.submission ? 'Open submission' : 'Open assignment';
    link.href = `/studio?view=${view}&assignment=${encodeURIComponent(assignment.id)}`;
    row.append(detail); if (view === 'participating' && assignment.video_asset_id && assignment.extra_time_seconds === null && !assignment.quiz_question_count) {const video=document.createElement('video');video.controls=true;video.preload='metadata';video.style.cssText='width:100%;max-width:520px;display:block;margin:8px 0';void videoStorage.cachedPlaybackUrl(assignment.video_asset_id).then(url => {
      if (video.isConnected) video.src = url;
    }).catch(error => console.warn('Could not load cached assignment preview:', error.message));row.append(video);attachPlaybackSpeedControls(video);} if (view === 'participating' && assignment.quiz_question_count) link.textContent = 'Take quiz'; if (view === 'participating' && assignment.extra_time_seconds !== null) link.textContent = !assignment.video_asset_id ? 'Video pending' : assignment.evaluation_attempt ? (assignment.evaluation_attempt.status === 'submitted' ? 'Evaluation submitted' : 'Evaluation started') : 'Start evaluation'; row.append(link); fragment.append(row);
  }
  return fragment;
}
function lessonRows(course,unit,view){
  const list=document.createElement('div');list.className=view==='teaching'?'teaching-content-buttons':'lesson-rows';
  for(const lesson of unit.lessons||[]){
    if(view==='teaching'){
      const edit=actionButton(lesson.title||'Lesson',()=>openLessonSettings(unit,lesson));
      edit.classList.add('teaching-content-button');edit.title='Edit lesson: '+(lesson.title||'Lesson');
      list.append(edit);continue;
    }
    const row=document.createElement('div');row.className='assignment-row';
    const link=document.createElement('a');link.className='button';link.textContent=lesson.title||'Lesson';
    link.href=`/studio?view=${encodeURIComponent(view)}&class=${encodeURIComponent(course.id)}&unit=${encodeURIComponent(unit.id)}&unit_lesson=${encodeURIComponent(lesson.id)}`;
    row.append(link);
    list.append(row);
  }
  if(!unit.lessons?.length)list.append(empty('No lessons in this unit yet.'));
  return list;
}
function actionButton(label, handler) { const button=document.createElement('button'); button.type='button'; button.className='secondary'; button.textContent=label; button.onclick=handler; return button; }
function unitFeedbackLink(course, unit, teaching = false) {
  const link = document.createElement('a'); link.className = 'button secondary unit-feedback-link';
  link.href = `/studio?view=${encodeURIComponent(course.relationship || (teaching ? 'teaching' : 'participating'))}&class=${encodeURIComponent(course.id)}&unit=${encodeURIComponent(unit.id)}`;
  link.textContent = `${teaching ? 'Post / discuss unit videos' : 'Watch / discuss unit videos'} (${unit.feedback_video_count || 0})`;
  return link;
}
function deleteButton(kind,id,locked) {
 const button=actionButton('Delete',async()=>{ const label={classes:'class',units:'unit',assignments:'assignment'}[kind];
 try {if(!await deleteClassContent(label,id))return;await refresh();message('Deleted.');}catch(error){message(error.message,true);} });
 button.classList.add('danger'); button.disabled=locked&&!data?.content_lifecycle_active; if(button.disabled)button.title='Cannot delete: archived content or student submissions are preserved in this branch.'; return button;
}
async function deleteClassContent(kind,id){
  if(!data?.content_lifecycle_active){if(!confirm(`Delete this ${kind}?`))return false;await request(`/api/${kind==='class'?'classes':kind+'s'}/${encodeURIComponent(id)}`,{method:'DELETE'});return true;}
  const path=`/api/content/${kind}/${encodeURIComponent(id)}/lifecycle`,snapshot=await request(path);
  const summary=Object.entries(snapshot.subtree_summary).filter(([,count])=>count).map(([type,count])=>`${count} ${type}${count===1?'':'s'}`).join(', ');
  if(!confirm(`Delete ${summary}? Online access ends immediately, including saved links. Required submissions, feedback, locks, and authored history are retained. There is no Restore.`))return false;
  await request(path,{method:'POST',body:JSON.stringify({contract_version:1,client_request_id:crypto.randomUUID(),action:'delete',expected_revision:snapshot.item.lifecycle_revision,expected_hierarchy_revision:snapshot.hierarchy_revision})});return true;
}
const teachingUI={openClassId:null,openUnits:new Set(),searchClassId:undefined,searchUnits:new Map(),query:'',periods:readClassPeriods(null),periodsLoadedFor:null,settingsClass:null,settingsRemoveIds:new Set(),classNameDrafts:new Map(),unitNameDrafts:new Map(),contentNameDrafts:new Map()};
const searchingClasses=()=>Boolean(teachingUI.query.trim());
const organizerOpenClasses=new Set();
const studentClassesView=new URLSearchParams(location.search).get('view')==='participating';
const studentPreferenceClient=createStudentPreferenceClient();
async function changeStudentPreference(course,patch){try{const result=await studentPreferenceClient.mutate(course,patch);await refresh();return result;}catch(error){message(error.message,true);renderDashboard();throw error;}}
const organizer=createClassOrganizer({host:$('class-organizer'),request,onChange:()=>{clearSearchExpansion();renderDashboard();},onClearSearch:()=>{updateClassSearch('');$('class-search').value='';},beforeChange:()=>dismissInlineEditor(false),onError:text=>message(text,true),onStudentPreference:changeStudentPreference,onJump:year=>jumpToClassYear($('teaching-classes'),year)});
function clearSearchExpansion(){teachingUI.searchClassId=undefined;teachingUI.searchUnits.clear();}
function updateClassSearch(value){teachingUI.query=value;clearSearchExpansion();}
function saveClassPeriods(){try{localStorage.setItem(`clipresponse-class-periods:${data.user.id}`,JSON.stringify([...teachingUI.periods]));}catch{}}
function markSearchMatch(element,matched){if(matched){element.classList.add('class-search-match');const note=document.createElement('span');note.className='sr-only';note.textContent='Search match';element.append(note);}}
function focusKey(element,key){element.dataset.classFocusKey=key;return element;}
function restoreClassFocus(key){if(!key)return;const target=[...$('teaching-classes').querySelectorAll('[data-class-focus-key]')].find(element=>element.dataset.classFocusKey===key);target?.focus({preventScroll:true});return target;}
function scrollExpandedClass(target){
  const row=target?.closest('.class-accordion-row');
  if(!row)return;
  const header=document.querySelector('.portal-topbar');
  row.style.scrollMarginTop=`${Math.max(0,header?.getBoundingClientRect().bottom??0)+8}px`;
  row.scrollIntoView({block:'start',inline:'nearest',behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
}

function confirmClassName(name,excludeId=null,action='save'){
  const match=findCurrentClassNameMatch(data?.classes_teaching||[],name,{excludeId,lifecycleActive:!!data?.content_lifecycle_active});
  return !match||window.confirm(`You already own a current class named “${match.name}”. Having two classes with the same name may cause confusion. Do you want to ${action} anyway?`);
}

function beginInlineRename(label,value,save,{onInput=()=>{},onSave=()=>{},onCancel=()=>{},beforeSave=()=>true,baseline=value}={}){
  const form=document.createElement('form');form.className='inline-rename';
  const input=document.createElement('input');input.value=value;input.maxLength=200;input.setAttribute('aria-label',label+' name');input.required=true;
  const submit=document.createElement('button');submit.type='submit';submit.className='primary';submit.textContent='Save';
  const cancel=actionButton('Cancel',()=>{input.value=baseline;onCancel();sync();});
  let saving=false;
  const sync=()=>{const changed=input.value.trim()!==baseline.trim();submit.hidden=!changed;cancel.hidden=false;submit.disabled=saving||!input.value.trim();cancel.disabled=saving;};
  input.oninput=()=>{onInput(input.value);sync();};
  input.onkeydown=event=>{if(event.key==='Escape'&&!saving){event.preventDefault();cancel.click();}};
  form.append(input,submit,cancel);sync();
  form.onsubmit=async event=>{event.preventDefault();if(saving||!input.value.trim()||input.value.trim()===baseline.trim()||!beforeSave(input.value.trim()))return;saving=true;input.disabled=true;sync();try{await save(input.value.trim());baseline=input.value.trim();onSave();message(label+' name updated.');await refresh();}catch(error){message(error.message,true);}finally{saving=false;input.disabled=false;sync();}};
  return form;
}

function scheduleSpec(kind,course,unit,item){
  const entity=item||unit||course,range=kind==='class'||kind==='assignment';
  const ancestorStarts=[course.starts_at,unit?.starts_at].filter(value=>value!=null);
  const parentStart=kind==='class'?null:kind==='unit'?course.starts_at:ancestorStarts.length?Math.max(...ancestorStarts):null;
  const parentEnd=kind==='class'?null:course.ends_at;
  const start=kind==='assignment'?entity.schedule_starts_at:entity.starts_at;
  const end=kind==='class'?course.ends_at:kind==='assignment'?entity.schedule_ends_at:null;
  return {kind,entity,course,unit,range,parentStart,parentEnd,start,end,timezone:course.schedule_timezone,deadlineTime:course.submission_deadline_time,
    effectiveStart:start??parentStart,effectiveEnd:end??parentEnd};
}
function scheduleControls(kind,course,unit=null,item=null,classRow=false){
  if(data?.content_lifecycle_active)return contentLifecycleControls({kind,item:kind==='class'?course:kind==='unit'?unit:item,course,
    compact:true,request,beforeChange:()=>dismissInlineEditor(false),onChange:()=>refresh(),onError:text=>message(text,true),showSchedule:kind!=='class',showStatus:kind!=='class',additionalSecondaryActions:classRow&&kind==='class'?classMenuActions(course):[],
    onSchedule:kind==='unit'?()=>openUnitSettings(course,unit,'schedule'):kind==='assignment'?control=>{
      if(!$('text-dialog').open)openAssignmentSettings(unit,item);
      if($('text-dialog').open&&$('text-form').dataset.editId===item.id){$('assignment-schedule-disclosure').open=true;requestAnimationFrame(()=>assignmentEmbeddedSchedule?.focus());}
    }:kind==='lesson'?()=>openLessonSettings(unit,item,true):null});
  const spec=scheduleSpec(kind,course,unit,item),wrap=document.createElement('div');wrap.className='schedule-controls';
  wrap.classList.add('schedule-'+kind);wrap.dataset.scheduleKind=kind;wrap.dataset.scheduleEntity=spec.entity.id;wrap.dataset.scheduleCourse=course.id;wrap.dataset.scheduleUnit=unit?.id||'';
  wrap.onclick=event=>event.stopPropagation();
  const {entity,range,effectiveStart,effectiveEnd}=spec;
  if(kind==='class'){
    const ongoing=actionButton('Ongoing',async()=>{if(!course.starts_at&&!course.ends_at)return;
      if(!confirm('Remove the class schedule? Inherited child dates will also change.'))return;
      try{await request('/api/classes/'+course.id+'/configuration',{method:'PUT',body:JSON.stringify({starts_at:null,ends_at:null,timing_revision:course.timing_revision})});teachingUI.periods.add('current');await refresh();}catch(e){message(e.message,true);}
    });ongoing.className=course.starts_at?'secondary':'primary';ongoing.setAttribute('aria-pressed',String(!course.starts_at));wrap.append(ongoing);
  }
  const startLabel=displayScheduleDate(effectiveStart,spec.timezone),endLabel=displayScheduleDate(effectiveEnd,spec.timezone,true);
  const label=range?(startLabel||endLabel?((startLabel?startLabel.slice(0,6)+startLabel.slice(-2):'Set start')+' to '+(endLabel||'Set end')):kind==='class'?'Scheduled':'Schedule'):(startLabel||'Ongoing');
  const button=actionButton(label,()=>openScheduleDialog(spec,false,wrap));button.classList.add('schedule-date-button');button.classList.toggle('custom-schedule',!!(startLabel||endLabel));
  if(kind==='unit')button.onclick=()=>openUnitSettings(course,unit);
  if(kind==='class'&&startLabel&&endLabel){button.classList.remove('secondary','custom-schedule');button.classList.add('primary');}
  wrap.append(button);
  if(kind==='class'){
    const timezoneLabel=actionButton(course.submission_settings_configured?submissionDeadlineLabel(course.submission_deadline_time,course.schedule_timezone):'Set submission deadline',event=>{event.stopPropagation();openSubmissionSettings(course);});
    timezoneLabel.classList.add('class-timezone');timezoneLabel.setAttribute('aria-haspopup','dialog');wrap.append(timezoneLabel);
  }
  if(kind==='assignment'){
    const released=!!entity.released,release=actionButton(released?'Released':'Release',()=>openScheduleDialog(spec,true));
    release.className=(released?'secondary released-schedule':'primary')+' schedule-release-button';release.disabled=released;wrap.append(release);
  }
  return wrap;
}
function refreshVisibleScheduleControls(){
  const form=$('text-form');
  const selected=data?.classes_teaching?.flatMap(c=>c.units.flatMap(u=>u.assignments)).find(a=>a.id===form.dataset.editId);
  if(selected?.replacement_not_allowed&&form.dataset.replacementNotAllowed!=='true'){
    // Keep foreground edits available while disabling submission of locked content.
    form.dataset.replacementNotAllowed='true';setAssignmentVideoLock(true);
  }

  for(const existing of document.querySelectorAll('.schedule-controls[data-schedule-entity]')){
    const {scheduleKind:kind,scheduleEntity:id,scheduleCourse:courseId,scheduleUnit:unitId}=existing.dataset;
    const course=data?.classes_teaching?.find(row=>row.id===courseId);
    if(!course)continue;
    const unit=course.units?.find(row=>row.id===unitId);
    const item=unit?.content_items?.flatMap(row=>[row,...(row.replacement_children||[])]).find(row=>row.kind===kind&&row.id===id);
    if(kind==='class'||(kind==='unit'&&unit)||item)existing.replaceWith(scheduleControls(kind,course,unit,item,!!existing.closest('.class-accordion-row')));
  }
}
function makeScheduleDateField({label,raw,parent,parentStart,parentEnd,timezone,deadlineTime='00:00',isEnd=false,inheritAllowed=false,onChange=()=>{}}){
  const group=document.createElement('div');group.className='schedule-field';
  const field=document.createElement('label');field.className='schedule-date-label';field.textContent=label;
  const control=document.createElement('div');control.className='schedule-date-control';
  const input=document.createElement('input');input.type='text';input.inputMode='numeric';input.placeholder='YYYY-MM-DD';input.pattern='[0-9]{4}-[0-9]{2}-[0-9]{2}';input.setAttribute('aria-label',label+' (YYYY-MM-DD)');input.value=scheduleDate(raw??parent,timezone,isEnd);
  const min=scheduleDate(parentStart,timezone),max=scheduleDate(parentEnd,timezone,true);
  const picker=actionButton('Calendar',()=>{if(calendar.hidden){showCalendar();}else hideCalendar();});picker.className='secondary schedule-calendar-trigger';picker.setAttribute('aria-label','Open '+label.toLowerCase()+' calendar');picker.setAttribute('aria-expanded','false');
  control.append(input,picker);field.append(control);group.append(field);
  const calendar=document.createElement('div');calendar.className='schedule-calendar';calendar.hidden=true;group.append(calendar);
  let month=null;
  const defaultDate=scheduleDate(parent,timezone,isEnd);
  let usingDefault=inheritAllowed&&raw==null;
  let reset=null;
  function updateValue(){
    if(inheritAllowed)usingDefault=!input.value||input.value===defaultDate;
    if(reset)reset.hidden=usingDefault;
    onChange();
  }
  function selectedDate(){const value=input.value;return /^\d{4}-\d{2}-\d{2}$/.test(value)?value:'';}
  function validDate(value){
    if(!value)return true;
    try{scheduleTimestamp(value,timezone,isEnd,deadlineTime);}catch{return false;}
    return (!min||value>=min)&&(!max||value<=max);
  }
  function hideCalendar(){calendar.hidden=true;picker.setAttribute('aria-expanded','false');}
  function showCalendar(){
    let date=selectedDate()||min||scheduleDate(Date.now(),timezone);
    if(min&&date<min)date=min;if(max&&date>max)date=max;
    month=date.slice(0,7);
    renderCalendar();calendar.hidden=false;picker.setAttribute('aria-expanded','true');
  }
  function shiftMonth(n){
    const [y,m]=month.split('-').map(Number),date=new Date(Date.UTC(y,m-1+n,1));
    return String(date.getUTCFullYear()).padStart(4,'0')+'-'+String(date.getUTCMonth()+1).padStart(2,'0');
  }
  function renderCalendar(){
    calendar.replaceChildren();
    const [y,m]=month.split('-').map(Number);
    const header=document.createElement('div');header.className='schedule-calendar-header';
    const prev=actionButton('‹',()=>{month=shiftMonth(-1);renderCalendar();});prev.setAttribute('aria-label','Previous month');prev.disabled=!!min&&shiftMonth(-1)<min.slice(0,7);
    const next=actionButton('›',()=>{month=shiftMonth(1);renderCalendar();});next.setAttribute('aria-label','Next month');next.disabled=!!max&&shiftMonth(1)>max.slice(0,7);
    const title=document.createElement('strong');title.textContent=new Intl.DateTimeFormat('en-US',{timeZone:'UTC',month:'long',year:'numeric'}).format(new Date(Date.UTC(y,m-1,1)));
    header.append(prev,title,next);calendar.append(header);
    const days=document.createElement('div');days.className='schedule-calendar-days';
    for(const weekday of ['Su','Mo','Tu','We','Th','Fr','Sa']){const cell=document.createElement('span');cell.textContent=weekday;days.append(cell);}
    for(let blank=0;blank<new Date(Date.UTC(y,m-1,1)).getUTCDay();blank++)days.append(document.createElement('span'));
    const count=new Date(Date.UTC(y,m,0)).getUTCDate();
    for(let day=1;day<=count;day++){
      const value=month+'-'+String(day).padStart(2,'0');
      const button=actionButton(String(day),()=>{input.value=value;hideCalendar();updateValue();picker.focus();});
      button.disabled=!validDate(value);button.setAttribute('aria-label',value);button.setAttribute('aria-pressed',String(value===selectedDate()));
      if(value===selectedDate())button.classList.add('selected-date');
      days.append(button);
    }
    calendar.append(days);
  }
  if(inheritAllowed&&parent!=null){
    reset=actionButton('Reset to default',()=>{input.value=defaultDate;usingDefault=true;hideCalendar();input.focus();updateValue();});
    reset.className='secondary schedule-reset';reset.setAttribute('aria-label','Reset '+label.toLowerCase()+' to default');reset.hidden=usingDefault;group.append(reset);
  }
  input.oninput=()=>{hideCalendar();updateValue();};
  input.onblur=()=>{if(usingDefault&&!input.value)input.value=defaultDate;};
  calendar.onkeydown=event=>{if(event.key==='Escape'){hideCalendar();picker.focus();event.stopPropagation();}};
  return {group,input,raw:()=>usingDefault?null:(input.value||null),effective:()=>usingDefault?parent:scheduleTimestamp(input.value||null,timezone,isEnd,deadlineTime),valid:()=>usingDefault||validDate(input.value)};
}
let classCreationSchedule=null,classSettingsSchedule=null,unitCreationSchedule=null;
function makeScheduleFields(spec,onChange=()=>{}){
  const {kind,range,start,end,parentStart,parentEnd,timezone,deadlineTime}=spec;
  if(kind==='class')return createPeriodForm({...spec,manual:spec.entity?.end_origin==='manual_close',onChange});
  const group=document.createElement('div');group.className='shared-schedule-fields';
  const begin=makeScheduleDateField({label:'Start date',raw:start,parent:parentStart,parentStart,parentEnd,timezone,inheritAllowed:kind!=='class',onChange});
  group.append(begin.group);
  const finish=range?makeScheduleDateField({label:'End date',raw:end,parent:parentEnd,parentStart,parentEnd,timezone,deadlineTime,isEnd:true,inheritAllowed:kind!=='class',onChange}):null;
  if(finish)group.append(finish.group);
  return {group,begin,finish};
}

function openScheduleDialog(spec,releasing,anchor){
  if(!spec.course.submission_settings_configured){openSubmissionSettings(spec.course);return;}
  if(releasing&&inlineAssignmentHost&&$('text-form').dataset.editId===spec.entity.id){message('Save and close the assignment content editor before releasing.',true);return;}
  const {kind,entity,course,unit,range,parentStart,parentEnd,start,end,effectiveStart,effectiveEnd,timezone}=spec;
  const row=anchor?.closest('.accordion-row,.ordered-content-row');
  const existing=document.querySelector('.shared-schedule-inline');
  if(!releasing&&existing?.previousElementSibling===row){existing.remove();return;}
  existing?.remove();
  const dialog=document.createElement(releasing?'dialog':'section');dialog.className=releasing?'shared-schedule-dialog':'shared-schedule-inline';
  const close=()=>releasing?dialog.close():dialog.remove();
  const form=document.createElement('form');form.className='shared-schedule-form';
  const heading=document.createElement('h2');heading.textContent=releasing?'Release assignment':kind[0].toUpperCase()+kind.slice(1)+' schedule';form.append(heading);
  const name=document.createElement('strong');name.textContent=entity.name||entity.title;form.append(name);
  const help=document.createElement('p');help.className='form-note';help.textContent=releasing?(effectiveStart!=null&&effectiveEnd!=null?'Double-check the assignment availability before releasing.':'Set both availability dates before releasing.'):'Choose the availability dates.';form.append(help);
  const releaseRequestId=crypto.randomUUID();
   const replacementChoice=document.createElement('select');
   if(releasing&&entity.replaces_assignment_id){for(const [value,label] of [['accept_existing','Accept existing and in-progress work'],['require_updated','Require updated work; keep previous work as history']]){const option=document.createElement('option');option.value=value;option.textContent=label;replacementChoice.append(option);}replacementChoice.setAttribute('aria-label','Replacement policy');form.append(replacementChoice);const preview=document.createElement('p');preview.setAttribute('role','status');preview.textContent='Loading allocation...';form.append(preview);void request('/api/assignments/'+encodeURIComponent(entity.id)+'/replacements',{method:'GET'}).then(result=>{preview.textContent=result.counts.submitted+' submitted · '+result.counts.in_progress+' in progress · '+result.counts.not_started+' not started. Allocation is finalized at release.';}).catch(error=>{preview.textContent=error.message;});}
   const zoneNote=document.createElement('p');zoneNote.className='form-note';zoneNote.textContent=submissionDeadlineLabel(spec.deadlineTime,timezone,effectiveEnd??Date.now());form.append(zoneNote);
  const {group:fields,begin,finish}=makeScheduleFields(spec,()=>sync());form.append(fields);
  const note=document.createElement('p');note.className='form-note';note.setAttribute('role','alert');form.append(note);
  const actions=document.createElement('div');actions.className='actions';
  const cancel=actionButton('Cancel',close),save=document.createElement('button');save.type='submit';save.className='primary';save.textContent=releasing?'Confirm release':'Save schedule';actions.append(cancel,save);form.append(actions);dialog.append(form);if(releasing)document.body.append(dialog);else if(row)row.after(dialog);else return;
  function sync(){
    let a,b;try{a=begin.effective();b=finish?.effective()??null;}catch(e){note.textContent=e.message;save.disabled=true;return;}
    const required=releasing||kind==='class'||(kind==='assignment'&&entity.released);
    let error='';if(required&&(a==null||b==null))error='Both dates are required.';
    else if(a!=null&&b!=null&&b<=a)error='End date must follow the start date.';
    else if(!begin.valid()||(finish&&!finish.valid()))error='Choose dates within the parent schedule.';
    note.textContent=error;save.disabled=!!error;
  }
  form.onsubmit=async event=>{event.preventDefault();sync();if(save.disabled)return;save.disabled=cancel.disabled=true;
    try{
      let path,method='PATCH',payload={starts_at:begin.raw()};
      if(kind==='class'){path='/api/classes/'+course.id+'/configuration';method='PUT';payload.ends_at=finish.raw();payload.timing_revision=course.timing_revision;}
      else if(kind==='unit')path='/api/units/'+unit.id;
      else if(kind==='lesson')path='/api/units/'+unit.id+'/lessons/'+entity.id+'/schedule';
      else{path='/api/assignments/'+entity.id+'/'+(releasing?'release':'schedule');method='POST';payload={schedule_starts_at:begin.raw(),closes_at:finish.raw(),expected_timing_revision:entity.timing_revision||0};if(releasing)payload.expected_video_asset_id=entity.video_asset_id||null;}
      if(releasing&&entity.replaces_assignment_id){payload.replacement_policy=replacementChoice.value;payload.expected_group_revision=entity.group_revision;payload.content_revision_id=entity.content_revision_id;payload.client_request_id=releaseRequestId;}
       await request(path,{method,body:JSON.stringify(payload)});close();if(kind==='class'){const now=Date.now(),a=begin.effective(),b=finish.effective();teachingUI.periods.add(a>now?'future':b<=now?'past':'current');}await refresh();message(releasing?'Assignment released.':'Schedule saved.');
    }catch(e){note.textContent=e.message;save.disabled=cancel.disabled=false;}
  };
  if(releasing){dialog.addEventListener('close',()=>dialog.remove(),{once:true});dialog.showModal();}else{dialog.setAttribute('aria-label',kind+' schedule');dialog.addEventListener('keydown',event=>{if(event.key==='Escape'){close();anchor.querySelector('.schedule-date-button')?.focus();}});}
  sync();
}

function unitRenameEditor(unit){const value=teachingUI.unitNameDrafts.get(unit.id)??unit.title;return beginInlineRename('Unit',value,async title=>request(`/api/units/${unit.id}`,{method:'PATCH',body:JSON.stringify({title,revision:unit.lessons_revision||0})}),{baseline:unit.title,onInput:value=>value.trim()===unit.title.trim()?teachingUI.unitNameDrafts.delete(unit.id):teachingUI.unitNameDrafts.set(unit.id,value),onSave:()=>teachingUI.unitNameDrafts.delete(unit.id),onCancel:()=>{teachingUI.unitNameDrafts.delete(unit.id);renderDashboard();}});}
async function copyClassInvitation(course){
  let invitation;
  try{invitation=await request('/api/classes/'+encodeURIComponent(course.id)+'/invitation');}
  catch(error){message(error.message,true);return;}
  try{
    if(!navigator.clipboard?.writeText)throw new Error('Clipboard unavailable');
    await navigator.clipboard.writeText(invitation.url);
    message('Invitation link copied. Share it with your students by email.');
  }catch{message('Could not copy the invitation link. Allow clipboard access and try again.',true);}
}
function classMenuActions(course){
  return [
    ['Copy invitation link',()=>copyClassInvitation(course)],
    [course.submission_settings_configured?submissionDeadlineLabel(course.submission_deadline_time,course.schedule_timezone):'Set submission deadline',()=>openClassSettings(course,'deadline')],
    ['Copy class',async()=>{const name=`${course.name} copy`;if(!confirmClassName(name,null,'create this copy'))return;try{const result=await request(`/api/classes/${course.id}/copy`,{method:'POST',body:JSON.stringify({client_request_id:crypto.randomUUID(),name})});teachingUI.periods.add('current');teachingUI.openClassId=result.id;updateClassSearch('');$('class-search').value='';saveClassPeriods();if(data.content_lifecycle_active){organizer.resetToReveal();organizerOpenClasses.add(result.id);}await refresh();message('Class copied as an ongoing class with draft assignments.');}catch(error){message(error.message,true);}}],
    ['Download class outline',()=>{location.assign(`/api/classes/${encodeURIComponent(course.id)}/outline`);}]
  ];
}
function teachingMenu(course,unit=null){
  const menu=document.createElement('details');menu.className='row-menu';const summary=document.createElement('summary');summary.textContent='More options ⌄';summary.setAttribute('aria-label','More options');menu.append(summary);
  const choices=document.createElement('div');choices.className='row-menu-options';
  const add=(label,run)=>{const button=actionButton(label,()=>{menu.open=false;run();});choices.append(button);};
  if(!unit){
    choices.append(deleteButton('classes',course.id,course.units.some(u=>u.archived_content_count||u.assignments.some(a=>a.has_submissions))));
    for(const [label,run] of classMenuActions(course))add(label,run);
  }else{
    add('Save Unit to Unit Library',()=>void unitLibrary.saveCurrent(unit));
    if(!data.content_lifecycle_active)choices.append(deleteButton('units',unit.id,!!unit.archived_content_count||unit.assignments.some(a=>a.has_submissions)));
  }
  menu.append(choices);return menu;
}
function openAssignmentSettings(unit,item){
  openText('assignment',unit.id,'Edit assignment',true,{...item,id:item.id,name:item.title,description:item.instructions,description_rich:item.description_rich});
}
function openLessonSettings(unit,item,focusSchedule=false){
  if(!dismissInlineEditor(false))return;
  const course=data.classes_teaching.find(row=>row.units?.some(u=>u.id===unit.id));
  void unitLessonEditor.open({id:unit.id,title:unit.title,lessonId:item.id,
    course:data.content_lifecycle_active?course:null,status:item.publication_state,focusSchedule});
}
async function renameAssignment(item,title){
  const path='/api/assignments/'+encodeURIComponent(item.id);
  const current=await request(path);
  if(current.source?.mode==='link')throw new Error('Edit the original in Assignment Library.');
  if(item.content_revision_id&&current.content_revision_id!==item.content_revision_id)throw new Error('Assignment changed. Refresh before renaming.');
  if(!current.content||!current.content_revision_id)throw new Error('Assignment content is unavailable.');
  return request(path,{method:'PATCH',body:JSON.stringify({content_revision_id:current.content_revision_id,content:{...current.content,title}})});
}
function contentNameControl(unit,item,open){
  const name=document.createElement('div');name.className='content-outline-name';
  const key=item.kind+':'+item.id,original=item.title||'';
  name.append(contentKindIcon(item.kind));
  if(teachingUI.contentNameDrafts.has(key)){
    const entry=teachingUI.contentNameDrafts.get(key);
    name.append(beginInlineRename(item.kind==='assignment'?'Assignment':'Lesson',entry.value,
      title=>item.kind==='assignment'?renameAssignment(entry.item,title):unitLessonEditor.renameLesson(unit.id,item.id,title,entry.item.content_revision_id),
      {baseline:entry.item.title||'',onInput:value=>{entry.value=value;},onSave:()=>teachingUI.contentNameDrafts.delete(key),
        onCancel:()=>{teachingUI.contentNameDrafts.delete(key);renderDashboard();restoreClassFocus('content:'+item.id);}}));
  }else{
    const title=actionButton(original||item.kind,open);title.className='content-title';
    title.setAttribute('aria-label','Edit '+item.kind+': '+original);focusKey(title,'content:'+item.id);name.append(title);
    const rename=actionButton('✎',()=>{if(!dismissInlineEditor(false))return;teachingUI.contentNameDrafts.set(key,{value:original,item});renderDashboard();document.querySelector('[data-content-rename-id="'+CSS.escape(key)+'"] input')?.focus();});
    rename.className='rename-trigger';rename.setAttribute('aria-label','Rename '+original);
    rename.disabled=!!((item.source?.mode||item.reuse_mode||(item.library_id?'link':'copy'))==='link'||item.replacement_not_allowed);
    rename.title=rename.disabled?'This content is linked or protected. Edit the source or use the existing replacement workflow.':'Rename '+original;
    name.append(rename);
  }
  name.dataset.contentRenameId=key;return name;
}
function creationHost(unit){
  const findHost=()=>[...document.querySelectorAll('.teaching-unit')]
    .find(box=>box.querySelector('.unit-accordion-row')?.dataset.accordionId===unit.id)
    ?.querySelector('.unit-expanded-panel > .inline-assignment-host')||null;
  if(!findHost()){
    setBranchExpanded(teachingUI.openUnits,teachingUI.searchUnits,unit.id,searchingClasses(),true);
    renderDashboard();
  }
  return findHost();
}
function openNewInlineAssignment(unit){
  if(!dismissInlineEditor(false)||$('text-dialog').open)return;
  const host=creationHost(unit);
  if(host){
    host.dataset.classFocusKey='unit:'+unit.id;
    openText('assignment',unit.id,'New assignment',false,null,host);
  }
}
function openNewInlineCreation(kind,course=null){
  if(!dismissInlineEditor(false)||$('text-dialog').open)return;
  updateClassSearch('');$('class-search').value='';
  if(kind==='class'&&data.content_lifecycle_active){
    if(!organizer.showDraft())return;
  }
  if(course){teachingUI.openClassId=course.id;organizerOpenClasses.add(course.id);}
  renderDashboard();
  const target=course?$(`class-panel-${course.id}`)?.querySelector('.teaching-units'):$('teaching-classes');
  if(!target)return;
  const host=document.createElement('div');host.className='inline-creation-host';
  host.dataset.classFocusKey=course?'class:'+course.id:'new-class';
  target.prepend(host);
  openText(kind,course?.id||'',`New ${kind}`,false,null,host);
}
function openNewInlineLesson(unit){
  if(!dismissInlineEditor(false)||document.getElementById('create-lesson-dialog'))return;
  const dialog=document.createElement('dialog');dialog.id='create-lesson-dialog';dialog.className='class-settings-dialog';dialog.setAttribute('aria-labelledby','create-lesson-heading');
  const form=document.createElement('form'),body=document.createElement('div');body.className='class-settings-body';
  const heading=document.createElement('h2');heading.id='create-lesson-heading';heading.textContent='Create Lesson';
  const label=document.createElement('label');label.textContent='Lesson name';
  const name=document.createElement('input');name.required=true;name.maxLength=200;name.autocomplete='off';name.autofocus=true;label.append(name);
  const error=document.createElement('p');error.setAttribute('role','alert');body.append(heading,label,error);
  const footer=document.createElement('footer');footer.className='class-settings-footer';
  let saving=false,creationId=crypto.randomUUID(),attemptedName=null;
  const cancel=actionButton('Cancel',()=>{if(!saving)dialog.close();});
  const save=document.createElement('button');save.type='submit';save.className='primary';save.textContent='Create Lesson';
  footer.append(cancel,save);form.append(body,footer);dialog.append(form);document.body.append(dialog);
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  dialog.addEventListener('cancel',event=>{if(saving)event.preventDefault();});
  form.onsubmit=async event=>{
    event.preventDefault();if(saving)return;
    const title=name.value.trim();if(!title){error.textContent='Enter a lesson name.';name.focus();return;}
    if(attemptedName!==null&&attemptedName!==title)creationId=crypto.randomUUID();attemptedName=title;
    saving=true;save.disabled=cancel.disabled=name.disabled=true;error.textContent='';
    try{
      await request('/api/units/'+encodeURIComponent(unit.id)+'/lessons',{method:'POST',body:JSON.stringify({id:creationId,title})});
      setBranchExpanded(teachingUI.openUnits,teachingUI.searchUnits,unit.id,searchingClasses(),true);
      dialog.close();message('Lesson created as a draft.');
      try{await refresh();restoreClassFocus('content:'+creationId);}catch(e){message('Lesson created, but refreshing the list failed: '+e.message,true);}
    }catch(e){error.textContent=e.message;}
    finally{saving=false;save.disabled=cancel.disabled=name.disabled=false;}
  };
  dialog.showModal();name.focus();
}
function renderOrderedTeachingContent(course,unit,searchMatch){
  const list=document.createElement('div');list.className='ordered-teaching-content';
  if(data.content_lifecycle_active&&(unit.content_items||[]).length)list.append(browserSortHeader(organizer,'content'));
  for(const item of (data.content_lifecycle_active?organizer.sortItems(unit.content_items||[],'content'):unit.content_items||[])){
    const group=document.createElement('div');group.className='ordered-content-group';
    const row=document.createElement('div');row.className='ordered-content-row';if(item.replaces_assignment_id)row.classList.add('replacement-assignment-row');
    const open=()=>item.kind==='lesson'?openLessonSettings(unit,item):openAssignmentSettings(unit,item);
    const name=contentNameControl(unit,item,open);
    row.append(name,scheduleControls(item.kind,course,unit,item));markSearchMatch(row,searchMatch?.items.has(item.id));
    if(item.kind==='assignment'){
      const badge=document.createElement('span');badge.className='content-badge';badge.textContent=data.content_lifecycle_active?(item.participation_status==='fully_closed'?'Historical':item.participation_status==='closed_to_new_participants'?'Existing participants only':item.extra_time_seconds!=null?'Timed':Number(item.quiz_question_count)>0?'Quiz':''):!item.release_at?'Draft · hidden from students':item.scheduled?'Scheduled':item.participation_status==='fully_closed'?'Historical':item.participation_status==='closed_to_new_participants'?'Existing participants only':item.closed?'Closed':item.extra_time_seconds!==null?'Timed':Number(item.quiz_question_count)>0?'Quiz':'Available';const version=item.replaces_assignment_id?'Replacement':item.replacement_children?.length?'Original':'';if(version)badge.textContent=[version,badge.textContent].filter(Boolean).join(' · ');if(badge.textContent)row.append(badge);
      if(!item.library_id&&(item.can_create_replacement??(item.replacement_not_allowed&&!item.replacement_children?.some(child=>!child.release_at)))){row.append(actionButton('Create replacement',async()=>{try{await request('/api/assignments/'+encodeURIComponent(item.id)+'/replacements',{method:'POST',body:JSON.stringify({client_request_id:crypto.randomUUID()})});await refresh();}catch(error){message(error.message,true);}}));}
      const sync=document.createElement('span');sync.className='form-note assignment-upload-status';sync.dataset.assignmentUploadId=item.id;row.append(sync);
    }
    if(data.content_lifecycle_active)decorateTeacherContentRow(row,item,name,open);
    else {const edit=actionButton('Edit',open);edit.className='primary';row.append(edit);}
    group.append(row);if(item.replacement_children?.length){const children=renderOrderedTeachingContent(course,{...unit,content_items:item.replacement_children},searchMatch);children.style.marginInlineStart='20px';children.setAttribute('aria-label','Assignment replacements');group.append(children);}list.append(group);
  }
  if(!list.childElementCount)list.append(empty('No lessons or assignments yet. Use the buttons above to add content.'));
  return list;
}
function openNewAssignmentFromLibrary(unit,type){
  if($('text-dialog').open)return;
  const host=creationHost(unit);
  if(!host)return;
  openText('assignment',unit.id,'Add from Assignment Library',true,null,host);
  if(!$('text-dialog').open)return;
  pickingUnitLesson=false;
  teachingLibrary.open(type,{select:true});
}
async function openNewLessonFromLibrary(unit,type){
  if(unitLessonEditor.isOpen())return;
  const host=creationHost(unit);
  if(!host)return;
  await unitLessonEditor.open({id:unit.id,title:unit.title,addNew:true,inlineHost:host});
  if(!unitLessonEditor.isOpen()||$('unit-lessons-save').disabled)return;
  pickingUnitLesson=true;
  teachingLibrary.open(type,{select:true});
}
function hierarchyAddMenu(kind,create,library){
  const menu=document.createElement('details');menu.className='row-menu hierarchy-add-menu';
  const trigger=document.createElement('summary');trigger.textContent='+'+kind+' ⌄';trigger.setAttribute('aria-label','Add '+kind.toLowerCase());
  const options=document.createElement('div');options.className='row-menu-options';
  const choices=kind==='Unit'
    ? [['Create new unit',create],['Add from library',library]]
    : [[`Create new ${kind.toLowerCase()}`,create],['Add from '+(kind==='Assignment'?'assignment':'lesson')+' library',()=>library(kind==='Assignment'?'assignment':'unit')]];
  for(const [label,run] of choices)options.append(actionButton(label,()=>{if(!dismissInlineEditor(false))return;menu.open=false;run();}));
  menu.append(trigger,options);return menu;
}
document.addEventListener('click',event=>{
  for(const menu of document.querySelectorAll('#teaching-classes .row-menu[open]'))if(!menu.contains(event.target))menu.open=false;
});
document.addEventListener('keydown',event=>{
  if(event.key!=='Escape')return;
  const menu=document.querySelector('#teaching-classes .row-menu[open]');if(menu){menu.open=false;menu.querySelector('summary').focus();event.preventDefault();}
});
function openUnitSettings(course,unit,focus='details'){
  if(!dismissInlineEditor(false))return;
  const dialog=document.createElement('dialog');dialog.className='class-settings-dialog unit-settings-dialog';dialog.setAttribute('aria-label','Edit unit');
  const form=document.createElement('form'),body=document.createElement('div');body.className='class-settings-body';
  const heading=document.createElement('h2');heading.textContent='Edit unit';const label=document.createElement('label');label.textContent='Unit name';
  const title=document.createElement('input');title.value=unit.title;title.required=true;title.maxLength=200;label.append(title);
  const dates=makeScheduleFields(scheduleSpec('unit',course,unit));
  const scheduleHost=document.createElement('div');
  const embedded=data.content_lifecycle_active?mountEmbeddedSchedule({host:scheduleHost,kind:'unit',id:unit.id,course,request,onChange:()=>refresh()}):null;
  if(embedded){dates.group.hidden=true;for(const control of dates.group.querySelectorAll('input,button,select'))control.disabled=true;}
  const help=document.createElement('p');help.className='form-note';help.textContent=data.content_lifecycle_active?'Dates and duration are edited here. Scheduling does not publish.':'Without a start date, the unit inherits its start from the class.';
  const error=document.createElement('p');error.setAttribute('role','alert');
  body.append(heading,label,dates.group,scheduleHost,help,error);const footer=document.createElement('footer');footer.className='class-settings-footer';
  let saving=false;const baseline=()=>JSON.stringify([title.value,dates.begin.raw()]);const original=baseline();
  const close=()=>{if(saving||embedded&&!embedded.canLeave())return;if(baseline()!==original&&!confirm('Discard unsaved unit changes?'))return;dialog.close();};
  const cancel=actionButton('Cancel',close),save=document.createElement('button');save.type='submit';save.className='primary';save.textContent='Save changes';footer.append(cancel,save);form.append(body,footer);dialog.append(form);document.body.append(dialog);
  dialog.addEventListener('cancel',event=>{event.preventDefault();close();});dialog.addEventListener('close',()=>{embedded?.dispose();dialog.remove();},{once:true});
  form.onsubmit=async event=>{event.preventDefault();if(saving||embedded&&!embedded.canSaveOther())return;if(!data.content_lifecycle_active&&!dates.begin.valid()){error.textContent='Choose a start date within the class schedule.';return;}saving=true;save.disabled=true;
    try{await request(`/api/units/${unit.id}`,{method:'PATCH',body:JSON.stringify({title:title.value.trim(),...(!data.content_lifecycle_active?{starts_at:dates.begin.raw()}:{}),revision:unit.lessons_revision||0})});dialog.close();await refresh();message('Unit saved.');}catch(e){error.textContent=e.message;saving=false;save.disabled=false;}
  };dialog.showModal();if(focus==='schedule'&&embedded)embedded.focus();else title.focus();
}
// The expanded heading is only useful when the accordion's title is clipped.
function updateExpandedClassTitle(title) {
  const fullTitle=title.closest('.teaching-class')?.querySelector('.class-expanded-panel > .hierarchy-full-title');
  if(fullTitle)fullTitle.hidden=title.clientWidth===0||title.scrollWidth<=title.clientWidth;
}
const expandedClassTitleObserver=new ResizeObserver(entries=>{
  for(const {target} of entries)updateExpandedClassTitle(target);
});
function renderOrganizedParticipatingClass(match){
  const {course}=match,searching=searchingClasses();
  const expanded=searching?(teachingUI.searchClassId===undefined?match.units.size>0:teachingUI.searchClassId===course.id):organizerOpenClasses.has(course.id);
  const toggle=()=>{if(searching)teachingUI.searchClassId=expanded?null:course.id;else if(expanded)organizerOpenClasses.delete(course.id);else organizerOpenClasses.add(course.id);renderDashboard();restoreClassFocus('class:'+course.id);};
  return studentClassRow(match,{organizer,expanded,searching,online:navigator.onLine!==false,onClassToggle:toggle,
    unitExpanded:(unit,m)=>branchExpanded(teachingUI.openUnits,teachingUI.searchUnits,unit.id,searching,!!m?.items.size),
    onUnitToggle:(unit,open)=>{setBranchExpanded(teachingUI.openUnits,teachingUI.searchUnits,unit.id,searching,open);renderDashboard();restoreClassFocus('unit:'+unit.id);},
    onPreference:async(c,p)=>{try{await changeStudentPreference(c,p);}catch{}}});
}
function renderTeachingClass(course,match,expandedClassId){
   const archived=Boolean(course.archived_at),searching=searchingClasses();
  const card=document.createElement('article');card.className=`cloud-class teaching-class${archived?' is-archived':''}`;
  const expanded=data.content_lifecycle_active&&!searching?organizerOpenClasses.has(course.id):expandedClassId===course.id;const row=document.createElement('div');row.className='accordion-row class-accordion-row';row.dataset.accordionId=course.id;
  const toggleClass=()=>{
    if(!dismissInlineEditor(false))return;
    const next=expanded?null:course.id;
    if(searching)teachingUI.searchClassId=next;else if(data.content_lifecycle_active){if(expanded)organizerOpenClasses.delete(course.id);else organizerOpenClasses.add(course.id);}else teachingUI.openClassId=next;
    renderDashboard();
    const target=restoreClassFocus('class:'+course.id);
    if(!expanded)scrollExpandedClass(target);
  };
  const toggle=focusKey(actionButton('',toggleClass),'class:'+course.id);toggle.className='accordion-toggle';toggle.setAttribute('aria-expanded',String(expanded));toggle.setAttribute('aria-label',`${expanded?'Collapse':'Expand'} ${course.name}`);toggle.innerHTML=`<span class="chevron" aria-hidden="true">›</span>`;
  const name=document.createElement('div');name.className='accordion-name';name.append(contentKindIcon('class'));
  if(teachingUI.classNameDrafts.has(course.id)){const value=teachingUI.classNameDrafts.get(course.id)??course.name;
    name.append(beginInlineRename('Class',value,async next=>request(`/api/classes/${course.id}/configuration`,{method:'PUT',body:JSON.stringify({name:next,timing_revision:course.timing_revision})}),{baseline:course.name,beforeSave:next=>confirmClassName(next,course.id,'rename this class'),onInput:value=>value.trim()===course.name.trim()?teachingUI.classNameDrafts.delete(course.id):teachingUI.classNameDrafts.set(course.id,value),onSave:()=>teachingUI.classNameDrafts.delete(course.id),onCancel:()=>{teachingUI.classNameDrafts.delete(course.id);renderDashboard();}}));
  }else{const title=actionButton(course.name,toggleClass);title.classList.add('accordion-name-button');title.setAttribute('aria-expanded',String(expanded));name.append(title);}
  if(!expanded&&!teachingUI.classNameDrafts.has(course.id)){const rename=actionButton('✎',()=>{if(!dismissInlineEditor(false))return;teachingUI.classNameDrafts.set(course.id,course.name);renderDashboard();$('teaching-classes').querySelector(`[data-accordion-id="${course.id}"] input`)?.focus();});rename.className='rename-trigger';rename.setAttribute('aria-label',`Rename ${course.name}`);name.append(rename);}
  const edit=actionButton('Edit',()=>openClassSettings(course));edit.classList.add('primary','class-edit-settings');edit.setAttribute('aria-label',`Edit ${course.name} settings`);
  const metadata=document.createElement('div');metadata.className='class-row-metadata';
  const period=actionButton(course.starts_at?`${displayScheduleDate(course.starts_at,course.schedule_timezone)} to ${displayScheduleDate(course.ends_at,course.schedule_timezone,true)||'No end date'}`:course.ends_at?`No start date to ${displayScheduleDate(course.ends_at,course.schedule_timezone,true)}`:'Set dates',()=>openClassSettings(course,'period'));period.classList.toggle('scheduled',!!course.starts_at);period.setAttribute('aria-label',`Edit class period for ${course.name}`);
  const students=actionButton(`${course.members.length} student${course.members.length===1?'':'s'}`,()=>openClassSettings(course,'roster'));students.setAttribute('aria-label',`Manage student access for ${course.name}`);metadata.append(period);
  const actions=document.createElement('div');actions.className='hierarchy-row-actions';actions.append(edit,hierarchyAddMenu('Unit',()=>openNewInlineCreation('unit',course),()=>unitLibrary.open({id:'',classId:course.id})));if(!data.content_lifecycle_active)actions.append(teachingMenu(course));
  if(course.publication_state==='published'&&course.deleted_at==null){
  const grantLink=document.createElement('a');grantLink.className='class-grant-link secondary';grantLink.href='/grant?'+new URLSearchParams({class_id:course.id});grantLink.target='_blank';grantLink.rel='noopener noreferrer';
  grantLink.innerHTML='<svg class="class-grant-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="m12 3 10 5-10 5L2 8l10-5Z M6 10v6c3 3 9 3 12 0v-6 M22 8v6"/></svg><span>Apply for grant</span>';
  grantLink.title='Apply for an independent educator grant (opens in a new tab)';actions.append(grantLink);
  }
  row.append(toggle,name,metadata,actions);markSearchMatch(row,match.title);row.querySelector('.accordion-toggle').setAttribute('aria-controls',`class-panel-${course.id}`);card.append(row);
  if(data.content_lifecycle_active){metadata.append(scheduleControls('class',course,null,null,true));if(!expanded){name.append(organizer.favorite(course));const tags=organizer.associations(course,null,{clickable:true,showEditButton:false});if(tags.childElementCount)metadata.append(tags);}}
  if(!expanded){students.classList.add('browser-text-target');name.append(students);}
  if(expanded){const panel=document.createElement('div');panel.id=`class-panel-${course.id}`;panel.className='class-expanded-panel';
    const fullTitle=document.createElement('div');fullTitle.className='hierarchy-full-title';fullTitle.hidden=true;fullTitle.textContent=course.name;panel.append(fullTitle);
    const units=document.createElement('div');units.className='teaching-units';
    if(data.content_lifecycle_active&&course.units.length)units.append(browserSortHeader(organizer,'units'));
    for(const unit of (data.content_lifecycle_active?organizer.sortItems(course.units,'units'):course.units)){const unitBox=document.createElement('section');unitBox.className='teaching-unit';const unitRow=document.createElement('div');unitRow.className='accordion-row unit-accordion-row';unitRow.dataset.accordionId=unit.id;const unitMatch=match.units.get(unit.id);const unitOpen=branchExpanded(teachingUI.openUnits,teachingUI.searchUnits,unit.id,searching,Boolean(unitMatch?.items.size));const toggleUnit=()=>{if(!dismissInlineEditor(false))return;setBranchExpanded(teachingUI.openUnits,teachingUI.searchUnits,unit.id,searching,!unitOpen);renderDashboard();restoreClassFocus('unit:'+unit.id);};const unitToggle=focusKey(actionButton('',toggleUnit),'unit:'+unit.id);unitToggle.className='accordion-toggle';unitToggle.setAttribute('aria-expanded',String(unitOpen));unitToggle.innerHTML='<span class="chevron" aria-hidden="true">›</span>';unitToggle.setAttribute('aria-label',`${unitOpen?'Collapse':'Expand'} ${unit.title}`);const unitTitle=document.createElement('div');unitTitle.className='accordion-name';unitTitle.append(contentKindIcon('unit'));if(teachingUI.unitNameDrafts.has(unit.id))unitTitle.append(unitRenameEditor(unit));else{const unitStrong=actionButton(unit.title,toggleUnit);unitStrong.classList.add('accordion-name-button');unitStrong.setAttribute('aria-expanded',String(unitOpen));unitTitle.append(unitStrong);const rename=actionButton('✎',()=>{if(!dismissInlineEditor(false))return;teachingUI.unitNameDrafts.set(unit.id,unit.title);renderDashboard();});rename.className='rename-trigger';rename.setAttribute('aria-label','Rename '+unit.title);unitTitle.append(rename);}const unitActions=document.createElement('div');unitActions.className='hierarchy-row-actions';const unitEdit=actionButton('Edit',()=>openUnitSettings(course,unit));unitEdit.className='primary';unitActions.append(unitEdit,hierarchyAddMenu('Assignment',()=>openNewInlineAssignment(unit),type=>openNewAssignmentFromLibrary(unit,type)),hierarchyAddMenu('Lesson',()=>openNewInlineLesson(unit),type=>openNewLessonFromLibrary(unit,type)),teachingMenu(course,unit));unitRow.append(unitToggle,unitTitle,scheduleControls('unit',course,unit),unitActions);markSearchMatch(unitRow,unitMatch?.title);unitRow.addEventListener('click',event=>{if(!event.target.closest('button,input,.row-menu,.inline-rename,.schedule-controls'))toggleUnit();});unitBox.append(unitRow);
      if(unitOpen){const contents=document.createElement('div');contents.className='unit-expanded-panel';const newAssignmentHost=document.createElement('div');newAssignmentHost.className='inline-assignment-host';newAssignmentHost.hidden=true;contents.append(newAssignmentHost,renderOrderedTeachingContent(course,unit,unitMatch));unitBox.append(contents);}units.append(unitBox);
    }
    if(!course.units.length)units.append(empty('No units yet. Add a unit to organize lessons and assignments.'));
    panel.append(units);card.append(panel);
  }
  return card;
}
function renderParticipatingClass(course) {
  const card = document.createElement('details'); card.className = 'cloud-class participating-class'; card.open = true;
  card.innerHTML = `<summary class="hierarchy-summary"><h3 class="hierarchy-heading"><span class="eyebrow">CLASS</span>${escapeHTML(course.name)}</h3><span class="hierarchy-count">${course.units.length} unit${course.units.length === 1 ? '' : 's'}</span></summary>`;
  const units = document.createElement('ul'); units.className = 'participating-units';
  for (const unit of course.units) {
    const item = document.createElement('li');
    const section = document.createElement('details'); section.className = 'participating-unit'; section.open = true;
    section.innerHTML = `<summary class="hierarchy-summary"><h4 class="hierarchy-heading"><span class="eyebrow">UNIT</span>${escapeHTML(unit.title)}</h4><span class="hierarchy-count">${(unit.lessons||[]).length} lessons · ${unit.assignments.filter(a=>!a.replaces_assignment_id).length} assignments</span></summary>`;
    section.append(document.createElement('h5'));section.lastElementChild.textContent='Lessons';
    section.append(lessonRows(course,unit,'participating'));
    section.append(document.createElement('h5'));section.lastElementChild.textContent='Assignments';
    if (unit.assignments.length) {
      const assignments = document.createElement('ul'); assignments.className = 'participating-assignments';
      assignments.append(assignmentRows(course, unit, 'participating', 'li')); section.append(assignments);
    } else {
      section.append(empty('No assignments in this unit yet.'));
    }
    item.append(section); units.append(item);
  }
  if (course.units.length) card.append(units);
  else card.append(empty('No units in this class yet.'));
  return card;
}
function renderClassSettingsRoster(course){
  const list=$('class-settings-roster-list');list.replaceChildren();
  $('class-settings-roster-count').textContent=`${course.members.length} student${course.members.length===1?'':'s'} have access`;
  if(!course.members.length){list.append(empty('No students have access yet.'));return;}
  for(const member of course.members){
    const row=document.createElement('div');row.className='class-settings-member';
    const toggle=actionButton('Remove',()=>{
      const selected=teachingUI.settingsRemoveIds.has(member.id);
      if(selected)teachingUI.settingsRemoveIds.delete(member.id);else teachingUI.settingsRemoveIds.add(member.id);
      updateRemoval();
    });
    toggle.className='quiet';
    function updateRemoval(){
      const selected=teachingUI.settingsRemoveIds.has(member.id);
      row.classList.toggle('selected-for-removal',selected);
      toggle.textContent=selected?'Undo':'Remove';
      toggle.setAttribute('aria-label',(selected?'Keep access for ':'Remove access for ')+member.email);
    }
    const identity=document.createElement('span');identity.className='class-settings-member-identity';const email=document.createElement('strong');email.textContent=member.email;const status=document.createElement('small');status.textContent=member.status==='pending'?'Not enrolled':'Has an account';identity.append(email,status);row.append(identity,toggle);updateRemoval();list.append(row);
  }
}
let classSettingsBaseline='',classEmbeddedSchedule=null,classEmbeddedTags=null,assignmentEmbeddedSchedule=null;
function classSettingsSnapshot(){
  return JSON.stringify([...$('class-settings-form').querySelectorAll('input,select,textarea')].filter(field=>!field.closest('[data-embedded-schedule],[data-embedded-tags]')).map(field=>field.type==='checkbox'?field.checked:field.value));
}
function closeClassSettings(){
  if($('class-settings-save').disabled||classEmbeddedSchedule&&!classEmbeddedSchedule.canLeave()||classEmbeddedTags&&!classEmbeddedTags.canLeave())return;
  if(classSettingsSnapshot()!==classSettingsBaseline&&!confirm(classEmbeddedSchedule?.hasCommitted()?'Discard remaining unsaved class settings and roster changes? The schedule has already been saved.':'Discard your unsaved class settings and roster changes? Nothing will be saved.'))return;
  $('class-settings-dialog').close();
}
function openClassSettings(course,focus='details'){
  if(!dismissInlineEditor(false))return;
  teachingUI.settingsClass=course;teachingUI.settingsRemoveIds=new Set();
  $('class-settings-title').textContent=course.name;$('class-settings-name').value=course.name||'';
  const timezone=course.schedule_timezone||data?.user?.default_schedule_timezone||'UTC',zoneSelect=$('class-settings-timezone');
  if(![...zoneSelect.options].some(option=>option.value===timezone)){const option=document.createElement('option');option.value=timezone;option.textContent=timezone;zoneSelect.add(option);}
  zoneSelect.value=timezone;
  classSettingsSchedule=makeScheduleFields(scheduleSpec('class',course));
  $('class-settings-dates').replaceChildren(classSettingsSchedule.group);
  zoneSelect.disabled=$('class-settings-deadline').disabled=!!data.content_lifecycle_active;
  classSettingsSchedule.setDisabled(!!data.content_lifecycle_active);
  classSettingsSchedule.group.hidden=!!data.content_lifecycle_active;
  classEmbeddedSchedule?.dispose();classEmbeddedSchedule=null;
  zoneSelect.closest('.class-settings-pair').hidden=!!data.content_lifecycle_active;
  if(data.content_lifecycle_active){const host=document.createElement('div');$('class-settings-dates').append(host);
    classEmbeddedSchedule=mountEmbeddedSchedule({host,kind:'class',id:course.id,course,request,onChange:async()=>{await refresh();const updated=data.classes_teaching.find(row=>row.id===course.id);if(!updated)throw new Error('Updated class is unavailable.');teachingUI.settingsClass={...course,timing_revision:updated.timing_revision};}});
  }
  classEmbeddedTags?.dispose();classEmbeddedTags=null;
  $('class-settings-tags').hidden=!data.content_lifecycle_active;
  if(data.content_lifecycle_active)classEmbeddedTags=organizer.mountTags(course,$('class-settings-tags'));
  const refreshPeriodSettings=()=>classSettingsSchedule.setSettings(zoneSelect.value,$('class-settings-deadline').value);
  zoneSelect.onchange=refreshPeriodSettings;$('class-settings-deadline').oninput=refreshPeriodSettings;
  $('class-settings-deadline').value=course.submission_deadline_time||data?.user?.default_submission_deadline_time||'17:00';
  refreshPeriodSettings();
  const retention=$('class-settings-retention'),retentionDays=String(course.video_retention_days||60);
  if(![...retention.options].some(option=>option.value===retentionDays)){const option=document.createElement('option');option.value=retentionDays;option.textContent=retentionDays+' days';retention.add(option);}
  retention.value=retentionDays;$('class-settings-error').hidden=true;$('class-settings-error').textContent='';$('class-settings-save').disabled=false;
  renderClassSettingsRoster(course);classSettingsBaseline=classSettingsSnapshot();$('class-settings-save').textContent='Save class';$('class-settings-dialog').showModal();
  if(focus==='tags'&&classEmbeddedTags){classEmbeddedTags.focus();return;}
  if((focus==='period'||focus==='deadline')&&classEmbeddedSchedule){classEmbeddedSchedule.focus();return;}
  const target=focus==='roster'?$('class-settings-roster-heading'):focus==='period'?classSettingsSchedule.begin.input:focus==='deadline'?$('class-settings-deadline'):$('class-settings-name');target.focus();
}
async function submitClassSettings(event){
  event.preventDefault();const course=teachingUI.settingsClass,button=$('class-settings-save');if(!course||button.disabled||classEmbeddedTags&&!classEmbeddedTags.canSaveOther())return;
  const name=$('class-settings-name').value.trim(),start=classSettingsSchedule.begin.raw();
  let end=null;try{end=classSettingsSchedule.finish.raw();}catch(error){$('class-settings-error').textContent=error.message;$('class-settings-error').hidden=false;return;}
  $('class-settings-error').hidden=true;
  if(!name){$('class-settings-error').textContent='Enter a class name.';$('class-settings-error').hidden=false;$('class-settings-name').focus();return;}
  if(!data.content_lifecycle_active&&Boolean(start)!==Boolean(end)){$('class-settings-error').textContent='Enter both class dates, or leave both blank for an ongoing class.';$('class-settings-error').hidden=false;return;}
  if(!data.content_lifecycle_active&&(!classSettingsSchedule.begin.valid()||!classSettingsSchedule.finish.valid())){$('class-settings-error').textContent='Choose valid calendar dates.';$('class-settings-error').hidden=false;return;}
  const timezone=$('class-settings-timezone').value,deadline=$('class-settings-deadline').value;
  const payload={timing_revision:course.timing_revision,name,video_retention_days:Number($('class-settings-retention').value),schedule_timezone:timezone,submission_deadline_time:deadline,remove_membership_ids:[...teachingUI.settingsRemoveIds]};
  if(data.content_lifecycle_active){delete payload.schedule_timezone;delete payload.submission_deadline_time;}
  const oldTimezone=course.schedule_timezone||timezone,oldStart=scheduleDate(course.starts_at,oldTimezone),oldEnd=scheduleDate(course.ends_at,oldTimezone,true);
  if(!data.content_lifecycle_active&&(start!==oldStart||end!==oldEnd)){payload.starts_at=start||null;payload.ends_at=end||null;}
  if(name!==course.name.trim()&&!confirmClassName(name,course.id,'rename this class'))return;
  if(teachingUI.settingsRemoveIds.size&&!confirm('Remove selected students? They will lose access and cannot rejoin this class using its invitation. Past submissions will be retained.'))return;
  button.disabled=true;button.textContent='Saving…';
  let configurationSaved=false;
  try{
    if(classEmbeddedSchedule){
      if(!await classEmbeddedSchedule.saveForParent())return;
      payload.timing_revision=teachingUI.settingsClass.timing_revision;
    }
    await request(`/api/classes/${course.id}/configuration`,{method:'PUT',body:JSON.stringify(payload)});
    configurationSaved=true;
    $('class-settings-dialog').close();teachingUI.settingsClass=null;teachingUI.settingsRemoveIds.clear();await refresh();message('Class settings and roster saved.');
  }catch(error){if(configurationSaved){message('Class settings saved, but refreshing the list failed: '+error.message,true);}else{$('class-settings-error').textContent=(classEmbeddedSchedule?.hasCommitted()?'Schedule saved. Other class settings could not be saved: ':'')+error.message;$('class-settings-error').hidden=false;}}
  finally{button.disabled=false;button.textContent='Save class';}
}
function renderDashboard() {
  decorateMenuIcons(document.querySelector('#classes-header-controls'));
  $('auth').hidden = true; $('dashboard').hidden = !$('teaching-library-page').hidden; $('account-actions').hidden = false;
  document.body.classList.remove('landing-mode'); document.body.classList.add('cloud-classes-mode'); $('landing-nav').hidden = true;
  $('classes-header-controls').hidden = $('dashboard').hidden;
  accountMenu.setUser(data.user, {teacher:!studentClassesView});
  // Refresh server data without replacing the mounted editor or its unsaved media.
  if(inlineAssignmentHost||unitLessonEditor.isInline()){refreshVisibleScheduleControls();return;}
  if(inlineCreationHost){refreshVisibleScheduleControls();return;}
  if(teachingUI.periodsLoadedFor!==data.user.id){
    teachingUI.periodsLoadedFor=data.user.id;
    let saved=null;try{saved=JSON.parse(localStorage.getItem(`clipresponse-class-periods:${data.user.id}`));}catch{}
    teachingUI.periods=readClassPeriods(saved);
    teachingUI.openClassId=null;teachingUI.openUnits.clear();
    organizerOpenClasses.clear();
    teachingUI.classNameDrafts.clear();teachingUI.unitNameDrafts.clear();teachingUI.contentNameDrafts.clear();
    updateClassSearch('');$('class-search').value='';
  }
  for(const button of document.querySelectorAll('[data-class-period]'))button.setAttribute('aria-pressed',String(teachingUI.periods.has(button.dataset.classPeriod)));
  const activeOrganizer=!!data.content_lifecycle_active;
  document.querySelector('.class-period-filters').hidden=activeOrganizer;
  $('class-organizer').hidden=!activeOrganizer;
  $('add-class').hidden=activeOrganizer&&organizer.view==='participating';
  document.querySelector('#classes-header-controls > .teaching-menu').hidden=activeOrganizer&&organizer.view==='participating';
  const courses=activeOrganizer?organizer.classes():data.classes_teaching,query=teachingUI.query.trim();
  const results=browserResults(courses,query,()=>[],activeOrganizer?new Set(['current','past','future','archived','draft','inactive']):teachingUI.periods,{preserveClassOrder:activeOrganizer});
  const teaching=$('teaching-classes'),active=document.activeElement;
  teaching.removeAttribute('role');
  teaching.closest('.classes-section').setAttribute('aria-label',activeOrganizer&&organizer.view==='participating'?'Classes you take':'Classes you teach');
  const key=teaching.contains(active)?active.dataset.classFocusKey:null;
  expandedClassTitleObserver.disconnect();
  // In search, automatically reveal only the first matching descendant until a class is explicitly toggled.
  const expandedClassId=query?(teachingUI.searchClassId===undefined?(results.find(match=>match.units.size>0)?.course.id??null):teachingUI.searchClassId):teachingUI.openClassId;
  renderBrowserRows(teaching,results,match=>activeOrganizer&&organizer.view==='participating'?renderOrganizedParticipatingClass(match):renderTeachingClass(match.course,match,expandedClassId));
  if(activeOrganizer&&results.length)teaching.prepend(browserSortHeader(organizer,'classes'));
  for(const title of teaching.querySelectorAll('.class-accordion-row > .accordion-name > .accordion-name-button[aria-expanded="true"]')){
    updateExpandedClassTitle(title);
    expandedClassTitleObserver.observe(title);
  }
  const count=results.reduce((total,match)=>total+match.count,0);
  $('class-search-status').textContent=activeOrganizer?`Showing ${results.length} of ${(studentClassesView?data.classes_participating:data.classes_teaching).length} classes${query?' · '+count+' matching titles':''}.`:query?`${results.length} ${results.length===1?'class':'classes'} found · ${count} matching ${count===1?'title':'titles'}.`:'';
  if(!results.length)teaching.append(empty(studentClassesView?(query?'No classes match your search.':data.classes_participating.length?'No classes match the selected filters.':'You are not enrolled in any classes.'):!teachingUI.periods.size?'No categories selected. Choose a category or reset filters.':query?'No classes, units, lessons, or assignments match your search.':activeOrganizer&&data.classes_teaching.length?'No classes match the selected filters.':courses.length?'No classes in the selected categories.':'Create a class to start teaching.'));
  restoreClassFocus(key);
}
async function refresh() {
  data = await request('/api/lms/dashboard');
  if(data.content_lifecycle_active){
    await organizer.load(data.user.id,studentClassesView?'participating':'teaching',studentClassesView?data.classes_participating:data.classes_teaching);
  }
  videoStorage.setUser(data.user);
  if (teachingLibraryAccount !== data.user.id) {
    teachingLibraryAccount = data.user.id;
    teachingLibrary.setUser();
    unitLibrary.setAccount();
    unitLessonEditor.resume();
  }
  resumePreparedAttachments();
  renderDashboard();
  scheduleAvailabilityRefresh();
}
window.addEventListener('focus',()=>{if(data?.user)void refresh().catch(error=>console.warn('Availability focus refresh failed:',error.message));});
window.addEventListener('online',()=>{if(data?.user)void refresh().catch(error=>console.warn('Availability reconnect refresh failed:',error.message));});
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&data?.user)void refresh().catch(error=>console.warn('Availability visibility refresh failed:',error.message));});
window.addEventListener('still-media-synced', () => {
  if (videoStorage.user?.id) void refresh().catch(error => console.warn('Assignment refresh after upload:', error.message));
});
async function boot() {
  status = await getAccountStatus();
  const path = location.pathname;
  if (!status.user) {
    showAuth();
    if (['google_cancelled', 'microsoft_cancelled'].includes(new URLSearchParams(location.search).get('error'))) authMessage('Sign-in was cancelled. You can try again.');
    return;
  }
  if (path === '/' || path === '/login') { location.replace('/studio'); return; }
  const legacyType=legacyLibraryType(location.hash);
  if(legacyType){location.replace(libraryUrl(legacyType));return;}
  await refresh();
  syncTeachingLibraryRoute();
}
$('add-class').onclick = () => openNewInlineCreation('class');
// Close the active inline editor before a class/unit row action can change its parent.
document.addEventListener('click',event=>{if((inlineCreationHost||inlineAssignmentHost||unitLessonEditor.isInline())&&event.target.closest('.row-menu')&&!dismissInlineEditor(false)){event.preventDefault();event.stopImmediatePropagation();}},true);
document.addEventListener('click',event=>{
  if(inlineCreationHost&&event.target.closest('a[href]')&&!dismissInlineEditor(false)){event.preventDefault();event.stopImmediatePropagation();}
},true);
window.addEventListener('beforeunload',event=>{
  if(inlineCreationHost&&($('text-form').dataset.saving==='true'||creationDraftSnapshot()!==inlineCreationBaseline)){
    event.preventDefault();event.returnValue='';
  }
});
document.addEventListener('click',event=>{for(const menu of document.querySelectorAll('.teaching-menu[open],.row-menu[open]'))if(!menu.contains(event.target) || (menu.matches('.teaching-menu') && event.target.closest('a,button')))menu.open=false;});
document.addEventListener('keydown',event=>{if(event.key!=='Escape')return;const menu=event.target.closest('.teaching-menu[open]');if(menu){menu.open=false;menu.querySelector('summary').focus();}});
$('class-search').addEventListener('input',event=>{if(!dismissInlineEditor(false)){event.target.value=teachingUI.query;return;}updateClassSearch(event.target.value);renderDashboard();$('class-search').focus();});
for(const button of document.querySelectorAll('[data-class-period]'))button.onclick=()=>{if(!dismissInlineEditor(false))return;const period=button.dataset.classPeriod;if(teachingUI.periods.has(period))teachingUI.periods.delete(period);else teachingUI.periods.add(period);clearSearchExpansion();saveClassPeriods();renderDashboard();};
$('classes-back').addEventListener('click',event=>{if(!dismissInlineEditor(false))event.preventDefault();});
$('class-search-reset').onclick=()=>{if(!dismissInlineEditor(false))return;teachingUI.periods=readClassPeriods(null);updateClassSearch('');$('class-search').value='';saveClassPeriods();renderDashboard();$('class-search').focus();};
$('class-settings-form').addEventListener('submit',submitClassSettings);
$('class-settings-cancel').onclick=$('class-settings-close').onclick=closeClassSettings;
$('class-settings-dialog').addEventListener('cancel',event=>{event.preventDefault();closeClassSettings();});
$('class-settings-dialog').addEventListener('close',()=>{classEmbeddedSchedule?.dispose();classEmbeddedSchedule=null;classEmbeddedTags?.dispose();classEmbeddedTags=null;if(!$('class-settings-save').disabled){teachingUI.settingsRemoveIds.clear();teachingUI.settingsClass=null;}});
$('assignment-delete').onclick=async()=>{
  const form=$('text-form'),id=form.dataset.editId,control=$('assignment-delete');
  if(!id||form.elements.action.value!=='assignment'||control.disabled||form.dataset.saving==='true'||form.dataset.deleting==='true')return;
  const save=form.querySelector('.actions button:last-child'),cancel=form.querySelector('.actions [data-close]');
  form.dataset.deleting='true';control.disabled=save.disabled=cancel.disabled=true;
  $('assignment-delete-error').hidden=true;
  try{
    if(!await deleteClassContent('assignment',id))return;
    closeTextEditor();
    message('Assignment deleted.');
    void refresh().catch(error=>message('Deleted, but could not refresh classes: '+error.message,true));
  }catch(error){
    $('assignment-delete-error').textContent=error.message;
    $('assignment-delete-error').hidden=false;
  }finally{
    delete form.dataset.deleting;control.disabled=save.disabled=cancel.disabled=false;
  }
};
function openSubmissionSettings(course=null,onSave=null){
  if(course&&data?.content_lifecycle_active){openClassSettings(course,'deadline');return;}
  const configured=course?.submission_settings_configured;
  const timezone=configured?course.schedule_timezone:(!course?$('text-form').dataset.scheduleTimezone:'')||data?.user?.default_schedule_timezone||'';
  const deadline=configured?course.submission_deadline_time:(!course?$('text-form').dataset.deadlineTime:'')||data?.user?.default_submission_deadline_time||'';
  openSubmissionSettingsDialog({timezone,deadline,onSave:async(zone,time)=>{
    if(course){
      await request('/api/classes/'+course.id+'/configuration',{method:'PUT',body:JSON.stringify({schedule_timezone:zone,submission_deadline_time:time,timing_revision:course.timing_revision})});
      await refresh();message('Submission settings saved.');
    }else onSave?.(zone,time);
  }});
}
function updateCreationDeadlineSettings(timezone,deadlineTime){
  const form=$('text-form');
  form.dataset.scheduleTimezone=timezone;form.dataset.deadlineTime=deadlineTime;
  $('class-creation-timezone').textContent=submissionDeadlineLabel(deadlineTime,timezone);
  if(classCreationSchedule)classCreationSchedule.setSettings(timezone,deadlineTime);
  else {classCreationSchedule=createPeriodForm({kind:'class',creating:true,timezone,deadlineTime});$('class-schedule-dates').replaceChildren(classCreationSchedule.group);}
  classCreationSchedule.setDisabled($('class-scheduled').getAttribute('aria-pressed')!=='true');
}
function setClassSchedule(scheduled){
  const form=$('text-form');
  if(scheduled&&!form.dataset.scheduleTimezone){openSubmissionSettings(null,(zone,time)=>{updateCreationDeadlineSettings(zone,time);setClassSchedule(true);});return;}
  $('class-ongoing').setAttribute('aria-pressed',String(!scheduled));$('class-scheduled').setAttribute('aria-pressed',String(scheduled));$('class-ongoing').classList.toggle('secondary',scheduled);$('class-scheduled').classList.toggle('secondary',!scheduled);$('class-schedule-dates').hidden=!scheduled;
  if(classCreationSchedule){classCreationSchedule.setDisabled(!scheduled);if(scheduled&&!classCreationSchedule.begin.input.value)classCreationSchedule.begin.input.value=scheduleDate(Date.now(),form.dataset.scheduleTimezone);classCreationSchedule.refresh();}
}
$('class-creation-timezone').onclick=()=>openSubmissionSettings(null,updateCreationDeadlineSettings);
$('class-ongoing').onclick=()=>setClassSchedule(false);$('class-scheduled').onclick=()=>setClassSchedule(true);
$('text-dialog').addEventListener('cancel',event=>{if($('text-form').dataset.deleting==='true'||$('text-form').dataset.saving==='true')event.preventDefault();else if(inlineAssignmentHost||inlineCreationHost){event.preventDefault();dismissInlineEditor();}else if(modalAssignmentBaseline!==null){event.preventDefault();dismissAssignmentModal();}});
$('creation-collapse').onclick=()=>dismissInlineEditor();
$('text-dialog').addEventListener('keydown',event=>{
  if(event.key==='Escape'&&inlineCreationHost&&!event.defaultPrevented){event.preventDefault();dismissInlineEditor();}
});
$('text-form').elements.name.addEventListener('input',()=>{
  const form=$('text-form');
  if(inlineCreationHost)form.querySelector('.actions button:last-child').disabled=form.dataset.saving==='true'||!form.elements.name.value.trim();
});
$('text-form').onsubmit = async event => {
  event.preventDefault();
  const form = event.currentTarget;
  if (form.dataset.saving === 'true' || form.dataset.deleting === 'true' || assignmentLessonContent.isMediaBusy()) return;
  $('assignment-edit-error').hidden=true;$('assignment-edit-error').textContent='';
  const identity = form.dataset.localIdentity;
  const isAssignment = form.elements.action.value === 'assignment';
  // Name-only creation uses the same lightweight form as classes and units.
  // Do not initialize media or authored settings from the hidden editor.
  if(isAssignment&&inlineCreationHost){
    const name=form.elements.name.value.trim();
    if(!name){form.elements.name.focus();return;}
    const save=form.querySelector('.actions button:last-child');
    form.dataset.saving='true';save.disabled=true;$('creation-error').hidden=true;
    try{
      await request('/api/assignments',{method:'POST',body:JSON.stringify({unit_id:form.elements.parent.value,client_creation_id:identity,content:{title:name,description:[],asset_id:null,assignment:assignmentDefaults()}})});
      closeTextEditor();message('Assignment created as a draft. Select Edit to configure it.');
      void refresh().catch(error=>message('Assignment created, but could not refresh classes: '+error.message,true));
    }catch(error){$('creation-error').textContent=error.message;$('creation-error').hidden=false;}
    finally{delete form.dataset.saving;save.disabled=!form.elements.name.value.trim();}
    return;
  }
  const wasLocked = isAssignment && form.dataset.replacementNotAllowed === 'true';
  if(isAssignment&&modalAssignmentBaseline!==null){
    assignmentLessonContent.flush();
    if(assignmentDraftSnapshot()===modalAssignmentBaseline){
      form.dataset.saving='true';const save=form.querySelector('.actions button:last-child');save.disabled=true;
      try{if(assignmentEmbeddedSchedule&&!await assignmentEmbeddedSchedule.saveForParent()){$('assignment-schedule-disclosure').open=true;assignmentEmbeddedSchedule.focus();return;}closeTextEditor();message('Assignment saved.');await refresh();}
      catch(error){message(error.message,true);}finally{delete form.dataset.saving;save.disabled=false;}
      return;
    }
  }
  if (isAssignment && form.dataset.editId && !wasLocked) {
    form.dataset.saving = 'true';
    try { if (await refreshAssignmentVideoLock()) {quizRedirectPending=false;return;} }
    catch(error) {console.warn('Could not refresh content lock:',error.message);}
    finally {delete form.dataset.saving;}
    if (identity !== form.dataset.localIdentity || !$('text-dialog').open) return;
  }
  const values = fields(form), openQuiz = quizRedirectPending && values.action === 'assignment';
  if(inlineCreationHost){
    values.name=values.name.trim();
    if(!values.name){form.elements.name.focus();return;}
    $('creation-error').hidden=true;
  }
  const contentLocked = isAssignment && form.dataset.replacementNotAllowed === 'true';
  let path, payload;
  if (values.action === 'class') {
    const scheduled=$('class-scheduled').getAttribute('aria-pressed')==='true',creating=!form.dataset.editId;
    let start=null,end=null;
    if(creating&&scheduled){
      if(!classCreationSchedule){message('Set the submission deadline before scheduling.',true);return;}
      const {begin,finish}=classCreationSchedule;
      if(!begin.raw()||!begin.valid()||!finish.valid()){message('Choose a valid start date and positive whole-week duration.',true);return;}
      if(!finish.raw()){message('Choose Ongoing for a class without an end date.',true);return;}
      if(finish.effective()<=begin.effective()){message('End date must follow the start date.',true);return;}
      start=begin.raw();end=finish.raw();
    }
    const timezone=form.dataset.scheduleTimezone,deadlineTime=form.dataset.deadlineTime;
    if(!confirmClassName(values.name,form.dataset.editId||null,creating?'create this class':'rename this class'))return;
    path='/api/classes';payload={name:values.name,video_retention_days:Number(values.video_retention_days || 60),...(creating?{starts_at:start,ends_at:end,...(timezone&&deadlineTime?{schedule_timezone:timezone,submission_deadline_time:deadlineTime}:{})}:{})};
  }
  else if (values.action === 'unit') { path='/api/units'; payload={class_id:values.parent,title:values.name};
    if(unitCreationSchedule){const {begin,finish,period}=unitCreationSchedule;if(!begin.valid()||!finish.valid()){message('Choose unit dates within the class window and a positive whole-week duration.',true);return;}
      if(begin.raw())payload.starts_at=begin.raw();if(['weeks','custom'].includes(period.mode.value))payload.ends_at=finish.raw();
    }
  }
  else { path='/api/assignments'; payload={unit_id:values.parent,name:values.name,description:values.description,extra_time_seconds:timedAssignmentEnabled ? Number(values.extra_time_seconds) : null,max_attempts:timedAssignmentEnabled ? (Number(values.max_attempts) === 0 ? 1 : Number(values.max_attempts)) : 1,continuous_recording_only:!form.dataset.hasQuiz && $('assignment-continuous-recording').checked,text_response_required:$('assignment-text-required').checked,video_response_required:timedAssignmentEnabled?true:!form.dataset.hasQuiz&&$('assignment-video-required').checked}; }
  // Preserve actual rich text (including safe inline images) in D1.
  // Plain instructions are a compatibility projection for legacy readers.
  if(values.action==='assignment'){
    if (contentLocked) {delete payload.name;delete payload.description;}
    else {
      assignmentLessonContent.flush();
      payload.description_rich=structuredClone(assignmentDescriptionNodes);
      payload.description=flattenLessonText(assignmentDescriptionNodes).slice(0,10000);
    }
  }
  if (values.action === 'assignment' && timedAssignmentEnabled &&
      (!Number.isInteger(payload.max_attempts) || payload.max_attempts < 1 || payload.max_attempts > 100)) {
    message('Number of attempts must be between 1 and 100.', true); return;
  }
  const existingAssignment=data?.classes_teaching?.flatMap(course=>course.units).flatMap(unit=>unit.assignments).find(item=>item.id===form.dataset.editId);
  const editingDraft=existingAssignment?.publication_state==='draft'||(existingAssignment&&!data?.content_lifecycle_active&&!existingAssignment.release_at);
  if (values.action==='assignment' && !editingDraft && !contentLocked && !hasAssignmentLessonContent({
    description:payload.description,descriptionNodes:assignmentDescriptionNodes,
    assetId:form.dataset.videoAssetId,library:selectedLibraryVideo,file:assignmentVideoFile
  })){
    message('Add a description, a video, or both to the assignment lesson.',true);return;
  }
  if (assignmentVideoFile && !assignmentVideoValidated) {
    message('Finish checking the video before saving.', true); return;
  }
  if (isAssignment && !contentLocked && form.dataset.replacementNotAllowed === 'true') {quizRedirectPending=false;return;}
  if(isAssignment){
    const configurationError=assignmentDraftControls.validate({allowIncomplete:!!editingDraft});if(!contentLocked&&configurationError){message(configurationError,true);assignmentDraftControls.root.scrollIntoView({block:'nearest'});return;}
    if(!contentLocked&&modalAssignmentBaseline&&JSON.parse(modalAssignmentBaseline).settings.questions.length&&assignmentDraftControls.getType()==='submission'&&!confirm('Replace this quiz with a submission assignment?'))return;
    form.dataset.saving='true';
    try{
      if(contentLocked){message('This assignment is locked for authored edits.',true);return;}
      assignmentLessonContent.flush();
      const pendingJob=selectedLibraryVideo?.job_id||assignmentMediaJobId;
      if(assignmentAuthoredDraft.questions.length&&pendingJob){
        const synced=await videoStorage.mediaSession.awaitSynced(pendingJob);
        const asset=synced?.asset_id||synced?.asset?.id||synced?.receipt?.asset_id;
        if(!asset)throw new Error('Wait for the quiz video to finish synchronizing.');
        form.dataset.videoAssetId=asset;assignmentVideoFile=null;
        if(selectedLibraryVideo)selectedLibraryVideo={...selectedLibraryVideo,asset_id:asset,job_id:null};
      }
      const content={title:form.elements.name.value.trim(),description:structuredClone(assignmentDescriptionNodes),
        asset_id:selectedLibraryVideo?.asset_id||(!assignmentVideoFile?form.dataset.videoAssetId||null:null),assignment:structuredClone(assignmentAuthoredDraft)};
      // An edited copy owns the authored fields. A link keeps the source revision.
      const source=assignmentSource?.mode==='link'?assignmentSource:null;
      const body={unit_id:values.parent,client_creation_id:form.dataset.localIdentity,content_revision_id:assignmentRevision,...(source?{source}:{content})};
      const wasReleased=!!data?.classes_teaching?.some(course=>course.units.some(unit=>unit.assignments.some(assignment=>assignment.id===form.dataset.editId&&assignment.released)));
      if(assignmentEmbeddedSchedule&&!await assignmentEmbeddedSchedule.saveForParent()){$('assignment-schedule-disclosure').open=true;assignmentEmbeddedSchedule.focus();return;}
      const result=await request('/api/assignments'+(form.dataset.editId?'/'+encodeURIComponent(form.dataset.editId):''),{method:form.dataset.editId?'PATCH':'POST',body:JSON.stringify(body)});
      form.dataset.editId=result.id;assignmentRevision=result.content_revision_id;
      if(assignmentVideoFile)await queueAssignmentVideo(assignmentVideoFile,result.id);
      else if(selectedLibraryVideo?.job_id)await attachSelectedLibraryVideo({kind:'assignment',assignment_id:result.id});
      closeTextEditor();message(wasReleased?'Assignment saved.':'Assignment saved as a draft. Publish manually when ready.');void refresh().catch(error=>message(error.message,true));
    }catch(error){
      if(error.status===409&&form.dataset.editId){try{const lock=await request('/api/media/replacement-lock?kind=assignment&resource_id='+encodeURIComponent(form.dataset.editId));if(lock.replacement_not_allowed){form.dataset.replacementNotAllowed='true';setAssignmentVideoLock(true);}}catch{}}
      message((assignmentEmbeddedSchedule?.hasCommitted()?'Schedule saved; other assignment changes could not be saved: ':'')+error.message,true);
    }finally{delete form.dataset.saving;}
    return;
  }
  const saveButton = form.querySelector('.actions button:last-child');
  form.dataset.saving = 'true';
  saveButton.disabled = true;
  $('create-quiz').disabled = true;
  if (openQuiz) $('assignment-video-status').textContent = assignmentVideoFile
    ? 'Saving the assignment and uploading its video before opening the quiz editor…'
    : 'Saving the assignment before opening the quiz editor…';
  try {
    const id = form.dataset.editId;
    let result, assignmentId = id;
    if (!id) {
      const initial = values.action === 'assignment' ? {...payload, extra_time_seconds:null} : payload;
      result = await request(path, {method:'POST',body:JSON.stringify(initial)});
      assignmentId = result.id;
      // The D1 row now exists. Retry Save must PATCH it, never create a duplicate.
      form.dataset.editId = assignmentId;
    }
    if (id || values.action === 'assignment') {
      const editPath = id ? path + '/' + encodeURIComponent(id) : '/api/assignments/' + encodeURIComponent(assignmentId);
      const edited = await request(editPath, {method:'PATCH',body:JSON.stringify(payload)});
      if (isAssignment && edited.content_locked) {
        const saved=edited.assignment;
        if(saved) assignmentOriginalContent={title:saved.title,instructions:saved.instructions||'',
          description:hasTeachingDescription(saved.description_rich)?saved.description_rich:
            saved.instructions?[{type:'p',children:[{type:'text',text:saved.instructions}]}]:[],assetId:saved.video_asset_id};
        setAssignmentVideoLock(true);
        message('Content locked after participation. Your edits are retained; create a replacement to use them.',true);
        quizRedirectPending=false;
        return;
      }
    }
    // Only Create quiz needs an R2 asset before continuing. Ordinary Save waits
    // for IndexedDB acceptance, not byte transfer, commit, or thumbnail upload.
    if (values.action === 'assignment' && assignmentVideoFile) {
      if (openQuiz) await uploadAssignmentVideo(assignmentVideoFile, assignmentId);
      else await queueAssignmentVideo(assignmentVideoFile, assignmentId);
    }
    if (values.action === 'unit' && assignmentVideoFile) await queueUnitVideo(assignmentVideoFile, assignmentId);
    if (selectedLibraryVideo && (values.action === 'assignment' || values.action === 'unit')) {
      await attachSelectedLibraryVideo(values.action === 'assignment'
        ? {kind:'assignment',assignment_id:assignmentId}
        : {kind:'unit_feedback',unit_id:assignmentId,title:selectedLibraryVideo.title},
        {waitForUpload:openQuiz});
    }
    quizRedirectPending = false;
    if (openQuiz) {
      // Do not refresh the Classes dashboard: a failure here used to prevent navigation.
      $('assignment-video-status').textContent = 'Opening quiz editor…';
      location.assign('/quiz?assignment=' + encodeURIComponent(assignmentId));
      return;
    }
    const videoWasQueued = Boolean((assignmentVideoFile || selectedLibraryVideo?.job_id) && !openQuiz);
    if(inlineCreationHost){
      if(values.action==='class'){
        teachingUI.openClassId=assignmentId;organizerOpenClasses.add(assignmentId);
        if(!data.content_lifecycle_active){
          const now=Date.now(),start=payload.starts_at==null?null:classCreationSchedule?.begin.effective(),end=payload.ends_at==null?null:classCreationSchedule?.finish.effective();
          teachingUI.periods.add(payload.starts_at==null?'current':start>now?'future':end<=now?'past':'current');saveClassPeriods();
        }
      }else{teachingUI.openClassId=values.parent;organizerOpenClasses.add(values.parent);teachingUI.openUnits.add(assignmentId);}
    }
    closeTextEditor();
    message(videoWasQueued ? 'Saved. Video queued locally for background upload.' : values.action==='class'?'Class created.':values.action==='unit'?'Unit created.':'Saved.');
    void refresh().catch(error => message('Saved, but could not refresh classes: ' + error.message, true));
  } catch(error) {
    quizRedirectPending = false;
    if (openQuiz) $('assignment-video-status').textContent = 'Could not open quiz: ' + error.message;
    if(inlineCreationHost){$('creation-error').textContent=error.message;$('creation-error').hidden=false;}
    message((form.dataset.editId ? 'Save interrupted; retry Save without creating a duplicate. ' : '') + error.message, true);
  } finally {
    delete form.dataset.saving;
    saveButton.disabled = false;
    updateTimedControls();
  }
};
$('import-course').onclick = () => { $('import-form').reset(); $('import-status').textContent=''; $('import-dialog').showModal(); };
$('import-form').onsubmit = async event => {
  event.preventDefault(); const file=$('import-file').files?.[0]; if(!file)return; const button=$('import-submit'); button.disabled=true;
  try { const imported=await parseLmsPackage(file,text=>{$('import-status').textContent=text;}); await request('/api/classes/import',{method:'POST',body:JSON.stringify(imported)}); $('import-dialog').close(); await refresh(); message('Classes imported.'); }
  catch(error){$('import-status').textContent=error.message;} finally{button.disabled=false;}
};
// Standalone library links navigate normally, including Ctrl/Cmd-click.
const assignmentLessonController=createLessonContentEditor({libraryKind:'assignment',
  root:assignmentLessonRoot,storage:videoStorage,notify:(text,error)=>message(text,error),
  isOpen:()=> $('text-dialog').open || returnToLibraryEditor,
  recordTitle:'Record assignment video',
  onTitle:value=>{
    const form=$('text-form');
    if(form.elements.action.value==='assignment'&&form.dataset.replacementNotAllowed!=='true')form.elements.name.value=value;
  },
  onDescription:(id,nodes)=>{
    const form=$('text-form');
    if(id!==form.dataset.localIdentity||form.elements.action.value!=='assignment'||form.dataset.replacementNotAllowed==='true')return;
    assignmentDescriptionNodes=structuredClone(nodes);
    form.elements.description.value=flattenLessonText(nodes).slice(0,10000);
    setAssignmentVideoLock(form.dataset.replacementNotAllowed==='true');
  },
  onBeforeMedia:async()=>{
    if($('text-form').dataset.replacementNotAllowed==='true')return false;
    if(assignmentPlayerDestination()){
      try{return !(await refreshAssignmentVideoLock());}
      catch(error){
        // An unavailable read is not a lock. Keep local recording/upload usable;
        // server acceptance still enforces the persistent lock.
        console.warn('Could not refresh replacement lock:',error.message);
      }
    }
    return true;
  },
  onFile:async file=>{
    return prepareAssignmentVideo(file,'record');
  },
  onRemoveVideo:()=>{
    selectedLibraryVideo=null;assignmentVideoFile=null;
    assignmentMediaId=assignmentMediaJobId=null;assignmentVideoValidated=false;
    showAssignmentPreview(null,$('text-form').dataset.videoAssetId||'');
    updateTimedControls();
  },
  canRemoveVideo:()=>!$('text-form').dataset.videoAssetId || !!(assignmentVideoFile||selectedLibraryVideo),
  onRemoveDescription:()=>{
    if($('text-form').elements.action.value!=='assignment')return;
    assignmentDescriptionNodes=[];$('text-form').elements.description.value='';
    setAssignmentVideoLock($('text-form').dataset.replacementNotAllowed==='true');
  },
  onLibrary:type=>{pickingUnitLesson=false;teachingLibrary.open(type,{select:true});},
  onSaveLibrary:async()=>{
    const form=$('text-form'),type=form.elements.action.value==='unit'?'unit':'assignment';
    let assignment={};
    if(type==='assignment'){
      const error=assignmentDraftControls.validate();if(error){message(error,true);return;}
      const hasQuiz=form.dataset.hasQuiz==='true';
      assignment=structuredClone(assignmentAuthoredDraft);
    }
    await teachingLibrary.saveFromEditor({
      type,
      title:form.elements.name.value.trim(),
      description:type==='assignment'?structuredClone(assignmentDescriptionNodes):[],
      assetId:selectedLibraryVideo?.asset_id||
        (!assignmentVideoFile&&!selectedLibraryVideo ? form.dataset.videoAssetId||null : null),
      jobId:selectedLibraryVideo?.job_id||assignmentMediaJobId,
      localId:selectedLibraryVideo?.local_id||(assignmentMediaId?'local:'+assignmentMediaId:null),assignment
    });
    message('Saved to '+(type==='unit'?'Lesson Library':'Assignment Library')+
      '. Linked media is reused without another R2 upload.');
  }
});
assignmentLessonContent=assignmentLessonController;
$('assignment-timed-toggle').onclick=()=>{timedAssignmentEnabled=true;updateTimedControls();};
$('assignment-regular-toggle').onclick=()=>{timedAssignmentEnabled=false;updateTimedControls();};
$('assignment-continuous-recording').onchange=updateTimedControls;
$('assignment-text-required').onchange=updateTimedControls;
$('assignment-video-required').onchange=updateTimedControls;
$('create-quiz').onclick=()=>{assignmentDraftControls.root.hidden=false;assignmentDraftControls.render();assignmentDraftControls.root.scrollIntoView({block:'nearest'});};
function resetTextEditor(){
  modalAssignmentBaseline=null;
  $('text-dialog').classList.remove('hierarchy-content-modal');
  assignmentEmbeddedSchedule?.dispose();assignmentEmbeddedSchedule=null;
  assignmentValidationToken++;
  assignmentVideoValidated = false;
  quizRedirectPending = false;
  assignmentLessonContent.select(null);
  assignmentOriginalContent=null;
  assignmentDescriptionNodes=[];
  showAssignmentPreview(); assignmentVideoFile = null; assignmentMediaId = null; assignmentMediaJobId = null; selectedLibraryVideo = null;
}
function closeTextEditor(redraw=true){
  const dialog=$('text-dialog');
  if(inlineCreationHost){
    const host=inlineCreationHost,mount=inlineCreationMount,key=host.dataset.classFocusKey;
    inlineCreationHost=null;inlineCreationMount=null;inlineCreationBaseline=null;
    mount.close();host.remove();dialog.classList.remove('hierarchy-creation-editor');resetTextEditor();
    if(redraw){renderDashboard();if(key==='new-class')$('add-class').focus({preventScroll:true});else restoreClassFocus(key);}
    return;
  }
  if(!inlineAssignmentHost){dialog.close();return;}
  const mount=inlineAssignmentMount;
  inlineAssignmentHost=null;inlineAssignmentMount=null;
  inlineAssignmentBaseline=null;
  mount.close();
  resetTextEditor();
  if(redraw)renderDashboard();
}
function dismissAssignmentModal(){
  const form=$('text-form');
  if(form.dataset.saving==='true'||form.dataset.deleting==='true'||assignmentLessonContent.isMediaBusy()||assignmentEmbeddedSchedule&&!assignmentEmbeddedSchedule.canLeave())return false;
  assignmentLessonContent.flush();
  if(modalAssignmentBaseline!==null&&assignmentDraftSnapshot()!==modalAssignmentBaseline&&!confirm('Discard unsaved assignment changes?'))return false;
  closeTextEditor();return true;
}
function dismissInlineEditor(redraw=true){
  if(inlineCreationHost){
    if($('text-form').dataset.saving==='true')return false;
    if(creationDraftSnapshot()!==inlineCreationBaseline&&!confirm('Discard unsaved '+$('text-form').elements.action.value+' changes?'))return false;
    closeTextEditor(redraw);
  }
  const hasPendingNameEdit=[...teachingUI.classNameDrafts].some(([id,value])=>value.trim()!==data.classes_teaching.find(c=>c.id===id)?.name?.trim())||[...teachingUI.unitNameDrafts].some(([id,value])=>value.trim()!==data.classes_teaching.flatMap(c=>c.units).find(u=>u.id===id)?.title?.trim());
  const hasContentNameEdit=[...teachingUI.contentNameDrafts.values()].some(entry=>entry.value.trim()!==(entry.item.title||'').trim());
  if((hasPendingNameEdit||hasContentNameEdit)&&!confirm('You have unsaved name changes. Discard them and continue?'))return false;
  if(unitLessonEditor.isInline()&&!unitLessonEditor.dismissInline({redraw}))return false;
  if(inlineAssignmentHost){
    const form=$('text-form');
    if(form.dataset.saving==='true'||form.dataset.deleting==='true'||assignmentLessonContent.isMediaBusy()||assignmentEmbeddedSchedule&&!assignmentEmbeddedSchedule.canLeave())return false;
    assignmentLessonContent.flush();
    if(assignmentDraftSnapshot()!==inlineAssignmentBaseline &&
      !confirm('Discard unsaved assignment changes?'))return false;
    closeTextEditor(redraw);
  }
  if(hasPendingNameEdit){teachingUI.classNameDrafts.clear();teachingUI.unitNameDrafts.clear();}
  teachingUI.contentNameDrafts.clear();
  return true;
}
$('text-dialog').addEventListener('close',()=>{
  if(skipNextEditorClose){skipNextEditorClose=false;return;}
  // Ignore a queued close from a previous editor that has already reopened.
  if(!$('text-dialog').open)resetTextEditor();
});
document.querySelectorAll('[data-close]').forEach(button => { button.onclick = () => {
  if(button.closest('dialog')===$('text-dialog')){
    if($('text-form').dataset.saving==='true'||$('text-form').dataset.deleting==='true'||assignmentLessonContent.isMediaBusy())return;
    if(inlineAssignmentHost||inlineCreationHost)dismissInlineEditor();
    else if(modalAssignmentBaseline!==null)dismissAssignmentModal();
    else if(!assignmentEmbeddedSchedule||assignmentEmbeddedSchedule.canLeave())closeTextEditor();
  }else button.closest('dialog').close();
}; });
void runGuardedLifecycleApp({initialize:boot,pathname:location.pathname})
  .catch(error => { showAuth(); authMessage(error.message, true); });
