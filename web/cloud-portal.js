import {attachPlaybackSpeedControls} from './playback-speed.js';
import {runGuardedLifecycleApp} from './lifecycle-app-gate.js';
import {CloudflareStorage, probeVideo} from './cloudflare-storage.js';
import {orderClassesNewestFirst} from './cloud-portal-order.js';
import {canCreateAssignmentQuiz} from './assignment-quiz-controls.js';
import {createUploaderPlayerActions,updateUploaderPlayerActions,refreshUploaderPlayerLock,checkPlayerReplacementLock} from './uploader-player-actions.js';
import {parseLmsPackage} from './lms-import.js';
import {createTeachingLibrary} from './teaching-library.js?v=20261123-response-shared';
import {createUnitLessonEditor} from './unit-lesson-editor.js?v=20261124-compact-class-buttons';
import {createLessonContentEditor,cloneLessonContentMarkup,libraryLessonContent} from './lesson-content-editor.js?v=20261123-compact-shared-editor';
import {hasTeachingDescription} from './teaching-description.js';
import {hasAssignmentLessonContent,lessonHasVideo,flattenLessonText} from './assignment-lesson.js';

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
let timedAssignmentEnabled = false;
let quizRedirectPending = false;
let assignmentVideoValidated = false;
let assignmentValidationToken = 0;
// UI adapter for the same D1 destination lock used by student submissions.
// This interface has no automatic lock setter in the present PR.
function setAssignmentVideoLock(locked) {
  const form = $('text-form');
  form.dataset.replacementNotAllowed = String(!!locked);
  for (const control of ['assignment-video-upload','assignment-video-record','assignment-video-file','assignment-video-library','assignment-video-assignment-library','assignment-video-remove'])
    $(control).disabled = !!locked;
  updateUploaderPlayerActions(assignmentPreviewUploaderActions, {
    isUploader: !!(data?.user?.id && (assignmentVideoFile || selectedLibraryVideo || form.dataset.videoAssetId)),
    hasVideo: !!(assignmentVideoFile || selectedLibraryVideo || form.dataset.videoAssetId),closed:!!locked,
    destination:assignmentPlayerDestination()
  });
  // Saving an existing teacher video as a reusable Library reference does
  // not replace the locked assignment's video and must remain possible.
  assignmentLessonContent?.setLocked(!!locked);
  $('assignment-video-save-library').disabled = !(
    assignmentVideoFile || selectedLibraryVideo?.asset_id || selectedLibraryVideo?.job_id ||
    form.dataset.videoAssetId || hasTeachingDescription(assignmentDescriptionNodes)
  );
}
async function refreshAssignmentVideoLock() {
  const form = $('text-form'), assignmentId = form.dataset.editId;
  if (form.elements.action.value !== 'assignment' || !assignmentId) return false;
  // Share the player's in-flight D1 lookup with the native authoring controls.
  const state = await refreshUploaderPlayerLock(assignmentPreviewUploaderActions,{force:true});
  if (state.status === 'unavailable') throw new Error('Could not verify the current assignment video lock.');
  if (state.status === 'stale') return false;
  if (form.dataset.editId === assignmentId && form.elements.action.value === 'assignment')
    setAssignmentVideoLock(!!state.locked);
  return !!state.locked;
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
  const savedAssetId = $('text-form').dataset.videoAssetId;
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
  $('evaluation-attempts').hidden = !timedAssignmentEnabled || !$('text-form').dataset.editId;
  const continuousEligible = $('text-form').elements.action.value === 'assignment' && !timedAssignmentEnabled && !$('text-form').dataset.hasQuiz;
  $('assignment-continuous-label').hidden = !continuousEligible;
  $('assignment-continuous-note').hidden = !continuousEligible;
  $('assignment-continuous-recording').disabled = !continuousEligible;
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
  $('assignment-timing-note').textContent = timedAssignmentEnabled
    ? 'Time allowed: video duration plus the extra seconds entered.'
    : !hasVideo ? 'Add a video to enable timed assignments.' : 'Students can submit a regular video response.';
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
  if(!$('assignment-evaluation-controls').hidden)updateTimedControls();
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
  const binding = {id,job_id:jobId,destination:{...destination,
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
    error.code=result.error?.code || result.code;
    throw error;
  }
  return result;
}
function message(text, error = false) {
  const box = $('message'); box.hidden = false; box.textContent = text; box.className = error ? 'error' : '';
  clearTimeout(message.timer); message.timer = setTimeout(() => { box.hidden = true; }, 7000);
}
const classesPageTitle = document.title;
let returnToLibraryEditor = false, skipNextEditorClose = false;
let returnToUnitLessonEditor = false, pickingUnitLesson = false;
const libraryHash = type => type === 'unit' ? '#unit-lesson-library' : '#assignment-library';
function enterTeachingLibrary({type, selecting, navigate}) {
  if (selecting && $('text-dialog').open) {
    returnToLibraryEditor = true;
    skipNextEditorClose = true;
    $('text-dialog').close();
  }
  if (selecting && $('unit-lessons-dialog').open) {
    returnToUnitLessonEditor = true;
    $('unit-lessons-dialog').close();
  }
  $('dashboard').hidden = true;
  document.body.classList.add('teaching-library-route');
  document.title = (type === 'unit' ? 'Lesson Library' : 'Assignment Library') + ' · ClipResponse';
  if (navigate && location.hash !== libraryHash(type))
    history.pushState({clipresponseTeachingLibrary:type}, '', location.pathname + location.search + libraryHash(type));
  window.scrollTo(0,0);
}
function leaveTeachingLibrary({navigate,selectingEntry=false}) {
  document.body.classList.remove('teaching-library-route');
  if (data?.user) $('dashboard').hidden = false;
  document.title = classesPageTitle;
  if (returnToLibraryEditor) {
    returnToLibraryEditor = false;
    $('text-dialog').showModal();
  }
  if (returnToUnitLessonEditor) {
    returnToUnitLessonEditor = false;
    // The Library closes before delivering the chosen entry. Keep the target
    // until onChoose runs, but clear it on an ordinary cancel/back.
    if(!selectingEntry)pickingUnitLesson = false;
    $('unit-lessons-dialog').showModal();
  }
  if (navigate) {
    if (history.state?.clipresponseTeachingLibrary) history.back();
    else history.replaceState(history.state, '', location.pathname + location.search);
  }
}
const teachingLibrary = createTeachingLibrary({
  request, storage:videoStorage, notify:message, onChoose:useTeachingLibraryVideo,
  onOpen:enterTeachingLibrary, onClose:leaveTeachingLibrary
});
const unitLessonEditor = createUnitLessonEditor({
  request,storage:videoStorage,notify:message,
  pickLibrary:type=>{
    pickingUnitLesson=true;
    teachingLibrary.open(type,{select:true});
  },
  saveToLibrary:entry=>teachingLibrary.saveFromEditor(entry),
  onSaved:()=>refresh()
});
function syncTeachingLibraryRoute() {
  if (!data?.user) return;
  const type = location.hash === '#unit-lesson-library' ? 'unit' :
    location.hash === '#assignment-library' ? 'assignment' : null;
  if (type) teachingLibrary.open(type,{navigate:false});
  else teachingLibrary.close({navigate:false});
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
  if((assetId || entry.job_id) && form.dataset.replacementNotAllowed==='true')return;
  if(form.elements.action.value==='assignment'&&!form.elements.name.value.trim()){
    form.elements.name.value=imported.title;
    $('assignment-lesson-title').value=form.elements.name.value;
  }
  if(hasTeachingDescription(imported.description)
      &&form.elements.action.value==='assignment'){
    assignmentDescriptionNodes=imported.description;
    assignmentLessonContent.restoreDescription(form.dataset.localIdentity,assignmentDescriptionNodes);
    form.elements.description.value=flattenLessonText(assignmentDescriptionNodes).slice(0,10000);
  }
  if(assetId || entry.job_id){
    selectedLibraryVideo=entry;
    assignmentVideoFile=null;assignmentVideoValidated=false;
    assignmentMediaId=assignmentMediaJobId=null;
    showAssignmentPreview(null,assetId,entry.title);
    $('assignment-video-status').textContent=entry.job_id
      ? 'Library video saved locally. Attachment will synchronize after its R2 upload.'
      : 'Library video selected. Save to attach it.';
  }else{
    $('assignment-video-status').textContent='Library description linked to this lesson.';
  }
  setAssignmentVideoLock(form.dataset.replacementNotAllowed==='true');
  updateTimedControls();
}
function authMessage(text, error = false) { const box = $('auth-message'); box.textContent = text; box.className = error ? 'status error' : 'status'; }
function showAuth() {
  $('auth').hidden = false; $('dashboard').hidden = true; $('teaching-library-page').hidden = true;
  document.body.classList.remove('teaching-library-route'); $('account-actions').hidden = true;
  document.body.classList.add('landing-mode'); $('landing-nav').hidden = false;
  $('google-sign-in').hidden = !status?.google_configured;
  $('microsoft-sign-in').hidden = !status?.microsoft_configured;
  if (!status?.google_configured && !status?.microsoft_configured) authMessage('Sign-in is not configured yet. Please check back soon.');
}
async function loadEvaluationAttempts(assignmentId) {
  const section = $('evaluation-attempts'), list = $('evaluation-attempt-list');
  section.hidden = false; list.textContent = 'Loading attempts…';
  try {
    const result = await request(`/api/assignments/${encodeURIComponent(assignmentId)}/evaluation-attempts`);
    list.replaceChildren();
    if (!result.attempts.length) {list.append(empty('No student has started this evaluation.')); return;}
    for (const attempt of result.attempts) {
      const row = document.createElement('div'); row.className = 'member evaluation-attempt';
      const detail = document.createElement('span');
      detail.innerHTML = `<strong>${escapeHTML(attempt.display_name || attempt.email)}</strong><br><small>${escapeHTML(attempt.email)} · ${escapeHTML(attempt.status)} · Attempt ${Number(attempt.attempt_count) || 1}</small>`;
      const reset = actionButton('Reset attempt', async () => {
        if (!confirm('Permanently delete this student’s timed submission and reset their evaluation? They will be able to record again. This cannot be undone.')) return;
        reset.disabled = true;
        try {await request(`/api/assignments/${encodeURIComponent(assignmentId)}/evaluation-attempts/${encodeURIComponent(attempt.id)}`, {method:'DELETE'}); await loadEvaluationAttempts(assignmentId); message('Submission permanently deleted. Student can start a new evaluation.');}
        catch (error) {reset.disabled = false; message(error.message, true);}
      });
      reset.classList.add('danger'); row.append(detail, reset); list.append(row);
    }
  } catch (error) {list.textContent = error.message;}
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
    kind:assignmentId ? 'assignment' : 'reference',
    ...(assignmentId ? {assignment_id:assignmentId} : {}),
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

function openText(action, parent, title, assignment = false, current = null) {
  const form = $('text-form');
  const unit = action === 'unit';
  const hasVideoControls = assignment;
  form.reset();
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
  deleteAssignment.disabled=!!current?.has_submissions;
  deleteAssignment.title=deleteAssignment.disabled?'Cannot delete an assignment that has student submissions.':'';
  $('assignment-delete-error').hidden=true;
  $('assignment-delete-error').textContent='';
  setAssignmentVideoLock(!!(assignment && current?.replacement_not_allowed));
  form.elements.name.value = current?.name ?? current?.value ?? '';
  $('text-title').textContent = title;
  $('name-label').hidden = false;
  $('description-label').hidden = true;
  $('name-label').hidden = assignment;
  $('text-dialog').classList.toggle('lesson-authoring-dialog',hasVideoControls);
  form.classList.remove('unit-video-mode');
  $('class-video-retention-label').hidden = action !== 'class';
  $('class-video-retention').value = String(current?.video_retention_days || 60);
  form.elements.name.required = true;
  form.elements.description.required = false;
  assignmentDescriptionNodes=assignment
    ? (Array.isArray(current?.description_rich)&&hasTeachingDescription(current.description_rich)
      ? structuredClone(current.description_rich)
      : current?.description ? [{type:'p',children:[{type:'text',text:current.description}]}] : [])
    : [];
  form.elements.description.value = current?.description || '';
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
  $('assignment-video-save-library').disabled=!(
    current?.video_asset_id || hasTeachingDescription(assignmentDescriptionNodes));
  $('evaluation-attempts').hidden = true;
  $('evaluation-attempt-list').replaceChildren();
  $('text-dialog').showModal();
  if (assignment && current?.id) {
    void refreshAssignmentVideoLock().catch(error => console.warn('Could not refresh video lock:',error.message));
    if(timedAssignmentEnabled)void loadEvaluationAttempts(current.id);
  }
}
function empty(text) { const node = document.createElement('p'); node.className = 'empty-card'; node.textContent = text; return node; }
function assignmentRows(course, unit, view, rowTag = 'div') {
  const fragment = document.createDocumentFragment();
  for (const assignment of unit.assignments) {
    if (view === 'teaching') {
      const item=document.createElement('div');item.className='teaching-content-item';
      const edit=actionButton(assignment.title,()=>openText('assignment',unit.id,'Edit assignment',true,{
        id:assignment.id,name:assignment.title,description:assignment.instructions,
        description_rich:assignment.description_rich,video_asset_id:assignment.video_asset_id,
        extra_time_seconds:assignment.extra_time_seconds,max_attempts:assignment.max_attempts,
        continuous_recording_only:assignment.continuous_recording_only,quiz_question_count:assignment.quiz_question_count,
        video_filename:assignment.video_filename,replacement_not_allowed:assignment.replacement_not_allowed,
        has_submissions:assignment.has_submissions
      }));
      edit.classList.add('teaching-content-button');
      edit.title='Edit assignment: '+assignment.title;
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
      const edit=actionButton(lesson.title||'Lesson',()=>void unitLessonEditor.open({id:unit.id,title:unit.title,lessonId:lesson.id}));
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
 if(!confirm(`Delete this ${label}?${kind === 'assignments' ? '' : ' Its assignments, unit videos, and discussion comments will also be removed.'}`))return;
 try { await request('/api/'+kind+'/'+encodeURIComponent(id),{method:'DELETE'}); await refresh(); message('Deleted.'); } catch(error){message(error.message,true);} });
 button.classList.add('danger'); button.disabled=locked; if(locked)button.title='Cannot delete: archived content or student submissions are preserved in this branch.'; return button;
}
function breadcrumbVisibilityButton(kind,item) {
  const hidden = !!item.breadcrumb_hidden;
  const label = kind === 'classes' ? 'class' : 'unit';
  const button = actionButton(hidden ? 'Unhide' : 'Hide', async () => {
    button.disabled = true;
    try {
      await request('/api/'+kind+'/'+encodeURIComponent(item.id), {
        method:'PATCH', body:JSON.stringify({breadcrumb_hidden:!hidden})
      });
      await refresh();
    } catch(error) { message(error.message,true); }
    finally { button.disabled = false; }
  });
  button.title = (hidden ? 'Restore ' : 'Hide ') + label + (hidden ? ' in' : ' from') + ' your Studio breadcrumb';
  button.setAttribute('aria-label', (hidden ? 'Unhide ' : 'Hide ') + (item.name || item.title) + ' in breadcrumb');
  return button;
}
function renderTeachingClass(course) {
  const card = document.createElement('article'); card.className = 'cloud-class';
  const head = document.createElement('div'); head.className = 'class-head';
  head.innerHTML = `<div><h3>${escapeHTML(course.name)}</h3><small>${course.members.length} participant${course.members.length === 1 ? '' : 's'}</small></div><div class="class-actions"><button class="secondary add-unit">Add unit</button></div>`;
  head.querySelector('.add-unit').onclick = () => openText('unit', course.id, 'Add unit'); head.querySelector('.class-actions').append(actionButton('Edit',()=>openText('class','', 'Edit class',false,{id:course.id,value:course.name,video_retention_days:course.video_retention_days})),breadcrumbVisibilityButton('classes',course),deleteButton('classes',course.id,course.units.some(u=>u.archived_content_count||u.assignments.some(a=>a.has_submissions)))); card.append(head);
  const form = document.createElement('form'); form.className = 'member-form';
  form.innerHTML = '<label class="sr-only">Participant email addresses</label><textarea required placeholder="Add email addresses, separated by commas or new lines"></textarea><button>Add to class</button>';
  const note = document.createElement('p'); note.className = 'form-note'; note.textContent = 'No invitation email is sent. Share the ClipResponse signup link with new participants.';
  form.onsubmit = async event => {
    event.preventDefault(); const emails = form.querySelector('textarea').value.split(/[\n,;]+/).map(value => value.trim()).filter(Boolean);
    try { await request(`/api/classes/${course.id}/members`, {method:'POST', body:JSON.stringify({emails})}); await refresh(); message('Class access updated.'); }
    catch (error) { message(error.message, true); }
  };
  card.append(form, note);
  const members = document.createElement('div'); members.className = 'member-list';
  for (const member of course.members) {
    const row = document.createElement('div'); row.className = 'member';
    row.innerHTML = `<span><strong>${escapeHTML(member.display_name || member.email)}</strong><br><small>${escapeHTML(member.email)} · ${member.status}</small></span>`;
    const remove = document.createElement('button'); remove.className = 'quiet danger'; remove.textContent = member.status === 'pending' ? 'Cancel' : 'Remove';
    remove.onclick = async () => { try { await request(`/api/classes/${course.id}/members/${encodeURIComponent(member.id)}`, {method:'DELETE'}); await refresh(); } catch (error) { message(error.message, true); } };
    row.append(remove); members.append(row);
  }
  if (!course.members.length) members.append(empty('No participants yet. Add an email address when you are ready.')); card.append(members);
  const units = document.createElement('div'); units.className = 'unit-list';
  for (const unit of course.units) {
    const section = document.createElement('section'); section.className = 'cloud-unit';
    const title = document.createElement('div'); title.className = 'unit-title'; title.innerHTML = `<h4>${escapeHTML(unit.title)}</h4>`;
    const actions = document.createElement('div'); actions.className = 'unit-actions';
    actions.append(actionButton('Add lesson', () => void unitLessonEditor.open({id:unit.id,title:unit.title,addNew:true})),
      actionButton('Add assignment', () => openText('assignment', unit.id, 'Add assignment', true)),
      actionButton('Manage lessons',()=>void unitLessonEditor.open({id:unit.id,title:unit.title})),
      actionButton('Rename unit',()=>openText('unit',course.id,'Rename unit',false,{id:unit.id,name:unit.title})),
      breadcrumbVisibilityButton('units',unit),
      deleteButton('units',unit.id,!!unit.archived_content_count||unit.assignments.some(a=>a.has_submissions)));
    title.append(actions); section.append(title);
    const content=document.createElement('div');content.className='teaching-unit-content';
    const lessonGroup=document.createElement('div');lessonGroup.className='teaching-content-group';
    const lessonLabel=document.createElement('h5');lessonLabel.textContent='Lessons';
    lessonGroup.append(lessonLabel,lessonRows(course,unit,'teaching'));
    const assignmentGroup=document.createElement('div');assignmentGroup.className='teaching-content-group';
    const assignmentLabel=document.createElement('h5');assignmentLabel.textContent='Assignments';
    const assignmentButtons=document.createElement('div');assignmentButtons.className='teaching-content-buttons';
    if(unit.assignments.length)assignmentButtons.append(assignmentRows(course,unit,'teaching'));
    else assignmentButtons.append(empty('No assignments yet.'));
    assignmentGroup.append(assignmentLabel,assignmentButtons);
    content.append(lessonGroup,assignmentGroup);section.append(content);
    units.append(section);
  }
  card.append(units); return card;
}
function renderParticipatingClass(course) {
  const card = document.createElement('details'); card.className = 'cloud-class participating-class'; card.open = true;
  card.innerHTML = `<summary class="hierarchy-summary"><h3 class="hierarchy-heading"><span class="eyebrow">CLASS</span>${escapeHTML(course.name)}</h3><span class="hierarchy-count">${course.units.length} unit${course.units.length === 1 ? '' : 's'}</span></summary>`;
  const units = document.createElement('ul'); units.className = 'participating-units';
  for (const unit of course.units) {
    const item = document.createElement('li');
    const section = document.createElement('details'); section.className = 'participating-unit'; section.open = true;
    section.innerHTML = `<summary class="hierarchy-summary"><h4 class="hierarchy-heading"><span class="eyebrow">UNIT</span>${escapeHTML(unit.title)}</h4><span class="hierarchy-count">${(unit.lessons||[]).length} lessons · ${unit.assignments.length} assignments</span></summary>`;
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
function renderDashboard() {
  $('auth').hidden = true; $('dashboard').hidden = !$('teaching-library-page').hidden; $('account-actions').hidden = false;
  document.body.classList.remove('landing-mode'); $('landing-nav').hidden = true;
  $('identity').textContent = `${data.user.display_name} · ${data.user.email}`; $('display-name').textContent = data.user.display_name;
  const teaching = $('teaching-classes'); teaching.replaceChildren(...orderClassesNewestFirst(data.classes_teaching).map(renderTeachingClass));
  if (!data.classes_teaching.length) teaching.append(empty('Create a class to start teaching.'));
  const taking = $('participating-classes'); taking.replaceChildren(...orderClassesNewestFirst(data.classes_participating).map(renderParticipatingClass));
  if (!data.classes_participating.length) taking.append(empty('Classes added to your email address will appear here.'));
}
async function refresh() {
  data = await request('/api/lms/dashboard');
  videoStorage.setUser(data.user);
  if (teachingLibraryAccount !== data.user.id) {
    teachingLibraryAccount = data.user.id;
    teachingLibrary.setUser();
    unitLessonEditor.resume();
  }
  resumePreparedAttachments();
  renderDashboard();
}
window.addEventListener('still-media-synced', () => {
  if (videoStorage.user?.id) void refresh().catch(error => console.warn('Assignment refresh after upload:', error.message));
});
async function boot() {
  status = await request('/api/auth/status');
  const path = location.pathname;
  if (!status.user) {
    showAuth();
    if (['google_cancelled', 'microsoft_cancelled'].includes(new URLSearchParams(location.search).get('error'))) authMessage('Sign-in was cancelled. You can try again.');
    return;
  }
  if (path === '/' || path === '/login') { location.replace('/studio'); return; }
  await refresh();
  syncTeachingLibraryRoute();
}
$('logout').onclick = async () => { await request('/api/auth/logout', {method:'POST',body:'{}'}); location.assign('/login'); };
$('add-class').onclick = () => openText('class', '', 'Create class');
$('assignment-delete').onclick=async()=>{
  const form=$('text-form'),id=form.dataset.editId,control=$('assignment-delete');
  if(!id||form.elements.action.value!=='assignment'||control.disabled||form.dataset.saving==='true'||form.dataset.deleting==='true')return;
  if(!confirm('Delete this assignment?'))return;
  const save=form.querySelector('.actions button:last-child'),cancel=form.querySelector('.actions [data-close]');
  form.dataset.deleting='true';control.disabled=save.disabled=cancel.disabled=true;
  $('assignment-delete-error').hidden=true;
  try{
    await request('/api/assignments/'+encodeURIComponent(id),{method:'DELETE'});
    $('text-dialog').close();
    message('Assignment deleted.');
    void refresh().catch(error=>message('Deleted, but could not refresh classes: '+error.message,true));
  }catch(error){
    $('assignment-delete-error').textContent=error.message;
    $('assignment-delete-error').hidden=false;
  }finally{
    delete form.dataset.deleting;control.disabled=save.disabled=cancel.disabled=false;
  }
};
$('text-dialog').addEventListener('cancel',event=>{if($('text-form').dataset.deleting==='true')event.preventDefault();});
$('text-form').onsubmit = async event => {
  event.preventDefault();
  const form = event.currentTarget;
  if (form.dataset.saving === 'true' || form.dataset.deleting === 'true') return;
  const values = fields(form), openQuiz = quizRedirectPending && values.action === 'assignment';
  let path, payload;
  if (values.action === 'class') { path='/api/classes'; payload={name:values.name,video_retention_days:Number(values.video_retention_days || 60)}; }
  else if (values.action === 'unit') { path='/api/units'; payload={class_id:values.parent,title:values.name}; }
  else { path='/api/assignments'; payload={unit_id:values.parent,name:values.name,description:values.description,extra_time_seconds:timedAssignmentEnabled ? Number(values.extra_time_seconds) : null,max_attempts:timedAssignmentEnabled ? (Number(values.max_attempts) === 0 ? 1 : Number(values.max_attempts)) : 1,continuous_recording_only:!timedAssignmentEnabled && !form.dataset.hasQuiz && $('assignment-continuous-recording').checked}; }
  // Preserve actual rich text (including safe inline images) in D1.
  // Plain instructions are a compatibility projection for legacy readers.
  if(values.action==='assignment'){
    assignmentLessonContent.flush();
    payload.description_rich=structuredClone(assignmentDescriptionNodes);
    payload.description=flattenLessonText(assignmentDescriptionNodes).slice(0,10000);
  }
  if (values.action === 'assignment' && timedAssignmentEnabled &&
      (!Number.isInteger(payload.max_attempts) || payload.max_attempts < 1 || payload.max_attempts > 100)) {
    message('Number of attempts must be between 1 and 100.', true); return;
  }
  if (values.action==='assignment' && !hasAssignmentLessonContent({
    description:payload.description,descriptionNodes:assignmentDescriptionNodes,
    assetId:form.dataset.videoAssetId,library:selectedLibraryVideo,file:assignmentVideoFile
  })){
    message('Add a description, a video, or both to the assignment lesson.',true);return;
  }
  if (assignmentVideoFile && !assignmentVideoValidated) {
    message('Finish checking the video before saving.', true); return;
  }
  if (values.action === 'assignment' && (assignmentVideoFile || selectedLibraryVideo)) {
    try {if (await refreshAssignmentVideoLock()) return;}
    catch(error) {console.warn('Could not refresh video lock:',error.message);}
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
      await request(editPath, {method:'PATCH',body:JSON.stringify(payload)});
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
    $('text-dialog').close();
    message(videoWasQueued ? 'Saved. Video queued locally for background upload.' : 'Saved.');
    void refresh().catch(error => message('Saved, but could not refresh classes: ' + error.message, true));
  } catch(error) {
    quizRedirectPending = false;
    if (openQuiz) $('assignment-video-status').textContent = 'Could not open quiz: ' + error.message;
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
$('open-unit-library').onclick=()=>teachingLibrary.open('unit');
$('open-assignment-library').onclick=()=>teachingLibrary.open('assignment');
const assignmentLessonController=createLessonContentEditor({
  root:assignmentLessonRoot,storage:videoStorage,notify:(text,error)=>message(text,error),
  isOpen:()=> $('text-dialog').open || returnToLibraryEditor,
  recordTitle:'Record assignment video',
  onTitle:value=>{
    const form=$('text-form');
    if(form.elements.action.value==='assignment')form.elements.name.value=value;
  },
  onDescription:(id,nodes)=>{
    const form=$('text-form');
    if(id!==form.dataset.localIdentity||form.elements.action.value!=='assignment')return;
    assignmentDescriptionNodes=structuredClone(nodes);
    form.elements.description.value=flattenLessonText(nodes).slice(0,10000);
    setAssignmentVideoLock(form.dataset.replacementNotAllowed==='true');
  },
  onBeforeMedia:async()=>{
    if($('text-form').dataset.replacementNotAllowed==='true')return false;
    if(assignmentPlayerDestination()){
      try{return !(await refreshAssignmentVideoLock());}
      catch(error){
        // Local-first editing remains usable offline; the server rechecks
        // replacement locks before committing an attachment.
        if(navigator.onLine!==false){message(error.message,true);return false;}
      }
    }
    return true;
  },
  onFile:async file=>{
    await prepareAssignmentVideo(file,'record');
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
    await teachingLibrary.saveFromEditor({
      type,
      title:form.elements.name.value.trim(),
      description:type==='assignment'?structuredClone(assignmentDescriptionNodes):[],
      assetId:selectedLibraryVideo?.asset_id||
        (!assignmentVideoFile&&!selectedLibraryVideo ? form.dataset.videoAssetId||null : null),
      jobId:selectedLibraryVideo?.job_id||assignmentMediaJobId,
      localId:selectedLibraryVideo?.local_id||(assignmentMediaId?'local:'+assignmentMediaId:null)
    });
    message('Saved to '+(type==='unit'?'Lesson Library':'Assignment Library')+
      '. Linked media is reused without another R2 upload.');
  }
});
assignmentLessonContent=assignmentLessonController;
$('assignment-timed-toggle').onclick=()=>{timedAssignmentEnabled=true;updateTimedControls();};
$('assignment-regular-toggle').onclick=()=>{timedAssignmentEnabled=false;updateTimedControls();};
$('assignment-continuous-recording').onchange=updateTimedControls;
$('create-quiz').onclick = () => {
  const form = $('text-form');
  if (form.dataset.saving === 'true' || $('create-quiz').disabled || timedAssignmentEnabled) return;
  if (!form.reportValidity()) {
    $('assignment-video-status').textContent = 'Complete the highlighted assignment fields before opening the quiz editor.';
    return;
  }
  quizRedirectPending = true;
  $('assignment-video-status').textContent = 'Preparing quiz editor…';
  form.requestSubmit();
};
$('text-dialog').addEventListener('close',()=>{
  if (skipNextEditorClose) {skipNextEditorClose = false;return;}
  assignmentValidationToken++;
  assignmentVideoValidated = false;
  quizRedirectPending = false;
  assignmentLessonContent.select(null);
  assignmentDescriptionNodes=[];
  showAssignmentPreview(); assignmentVideoFile = null; assignmentMediaId = null; assignmentMediaJobId = null; selectedLibraryVideo = null;
});
document.querySelectorAll('[data-close]').forEach(button => { button.onclick = () => button.closest('dialog').close(); });
void runGuardedLifecycleApp({initialize:boot,pathname:location.pathname})
  .catch(error => { showAuth(); authMessage(error.message, true); });
