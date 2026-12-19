import {createLibraryWorkspace,libraryLockPrefix} from './classes-data/library-workspace.js';
import {libraryNode} from './classes-data/library-catalog.js';
import {patchLibraryEntryContent} from './classes-data/library-instructional-patch.js';
import {syncLibraryClasses} from './classes-data/library-background-sync.js';
import {createActiveAppSession} from './active-app-session.js';
import {isAuthoringLocked} from './studio-authoring.js';

async function resolveUnlockedDraftTarget(target, user, onBlocked) {
  if (!target?.isDraft) return null;
  if (user?.id && target.course?.id && target.item?.id && await isAuthoringLocked({
    accountId: String(user.id),
    workspace: 'classes',
    documentId: String(target.course.id),
    nodeId: String(target.item.id)
  })) {
    onBlocked('This item is currently open for authoring in Classes.', true);
    return null;
  }
  return target;
}
import {mountClassArchiveView} from './class-archive-view.js';
import {refreshWithReleaseCheck} from './release-guard.js';
import {openClassArchiveExport} from './class-archive-api.js';
import {reviewCountLabel} from './student-thread-review.js';
import {mountWrittenResponse,mountWrittenReviews} from './written-response.js';
import {createStudioNavigation, captureListPosition, restoreListPosition} from './studio-navigation.js';
import {getAccountStatus} from './submission-settings.js';
import {mountAccountMenu,clearOfflineShells} from './account-menu.js';
import {mountSavedWork} from './saved-work.js';
import {mountBackgroundActivity} from './background-activity-ui.js';
import {displayScheduleDate} from './schedule-dates.js';
import {studioAssignmentDeadline,studioMultiVersionGroups} from './studio-assignment-deadline.js';
import {searchableBreadcrumb} from './searchable-breadcrumb.js';
import {libraryUrl} from './library-route.js';
import {createTeachingLibrary} from './teaching-library.js?v=20261127-visible-select';
import {studioReleaseFilter,studioUnits} from './studio-publication.js';
import {listenForStudioTabRequests, releaseStudioWindowName} from './studio-tab.js';
import {createResponseLibraryRequest,responseLibraryEntry} from './response-library-adapter.js';
import {flattenLessonText} from './assignment-lesson.js';
import {attachPlaybackSpeedControls} from './playback-speed.js';
import {runGuardedLifecycleApp} from './lifecycle-app-gate.js';
import {uid, clone, clock, normalize, makeFeedback, feedbackTimestamp, studentPreviewTimeline, previewSectionAt, previewStudentTime, previewOutputTime, keepOneSectionClip, searchClips, canExport, hasRenderableContent, visibleInSelectedFolder, isEvaluatedFolder, pathUnderVideo, DEFAULT_PAD, DEFAULT_KEYS} from './core.js';
import {applyVideoMode, configureVideoInterface} from './video-interface.js';
import {GamepadInput} from './gamepad.js';
import {videoComposition} from './video-composition.js';
import {renderVideo} from './video-renderer.js';
import {mode} from './runtime-config.js';
import {BrowserStorage} from './browser-storage.js';
import {CloudflareStorage} from './cloudflare-storage.js?v=20261122-local-library';
import {downloadVideo, videoDownloadButton, mountLocalVideoDownload} from './video-actions.js';
import {DEFAULT_CLOSED_TOOLTIP} from './uploader-player-actions.js';
import {recordStudentSubmission} from './student-recorder.js';
import {scheduleContinuityInspection} from './upload-continuity.js';
import {startTimedEvaluation} from './timed-evaluation.js';
import {createTimedPlayback, separateTimedManifest} from './timed-playback.js';
import {createFeedbackHandoff} from './feedback-handoff.js';
import {hasPublishedStudentFeedback, isPublishedReviewViewer, resetStudentFeedbackPanel} from './student-feedback-panel.js';
import {mountUnitDiscussion} from './unit-discussion.js?v=20261211-shared-evaluation';
import {mountStudioLayout} from './studio-layout.js?v=20261208-studio-layout';
import {placeContentPanel, renderVideoTextContent} from './teaching-description.js';
import {mountStudentQuiz} from './quiz-student.js';
import {mountStudentAssignmentReview,clearStudentAssignmentReview} from './student-assignment-review.js';
import {mountMediaAvailability} from './media-availability-ui.js';
import {mountTeacherQuizAnswers} from './quiz-teacher-answers.js';
import {rebaseMediaWorkspace} from './workspace-media-rebase.js';
import {clearMediaPlayer, requestMediaPlayerPlay} from './media-session.js';
import {createLibraryPreviewPlayer} from './library-preview.js';
import {sortTeacherSidebarEntries} from './studio-sidebar-order.js';
import {unitTeachingEntries,adjacentUnitEntry} from './unit-lesson-sidebar.js';
import {navigateTeacherFeedbackTimestamp} from './teacher-feedback-timestamp.js';
import {studioConnectivity} from './studio-connectivity.js';
import {installMediaFreshnessGate} from './media-freshness.js';
import {collectStudentPrefetchAssets, createStudentMediaPrefetch} from './student-media-prefetch.js';
import {checkStudentOfflineReadiness} from './student-offline-readiness.js';
import {createStudioLiveSync} from './studio-live-sync.js';

const storage = mode === 'cloudflare' ? new CloudflareStorage() : new BrowserStorage();
if (mode === 'cloudflare') document.body.classList.add('cloud-feedback-pauses');
const browserStorage = storage.mode === 'browser';
const cloudStorage = storage.mode === 'cloudflare';
const publishingReviews = new Set();
const cloudReviewWrites = new Set();
let studioLiveSync = null;

const $ = id => document.getElementById(id);
const accountMenu = mountAccountMenu($('account-menu-host'), {onSignOut: signOut, onSwitchMode: switchStudioView,
  actions:[{label:'Settings',onClick:openLocalVideoSettings,visible:user=>cloudStorage&&!!user?.id}]});
let disposeActivity=()=>{};
const sidebarToggle = $('sidebar-toggle');
const sidebarWorkspace = document.querySelector('.workspace');
const sidebarStorageKey = 'clipresponse-sidebar-visible';
let sidebarVisible = true;
try {sidebarVisible = localStorage.getItem(sidebarStorageKey) !== 'false';} catch {}
function updateSidebarVisibility() {
  sidebarWorkspace.classList.toggle('sidebar-collapsed', !sidebarVisible);
  sidebarToggle.textContent = sidebarVisible ? 'Hide Side Video Browser' : 'Show Side Video Browser';
  sidebarToggle.setAttribute('aria-expanded', String(sidebarVisible));
}
sidebarToggle.addEventListener('click', () => {
  sidebarVisible = !sidebarVisible;
  updateSidebarVisibility();
  try {localStorage.setItem(sidebarStorageKey, String(sidebarVisible));} catch {}
});
updateSidebarVisibility();
const video = $('student-video');
function expireMainVideo(assetId) {
  if (!cloudStorage || !assetId || selectedAsset !== assetId) return;
  video.pause();
  clearMediaPlayer(video);
  video.removeAttribute('src');
  video.load();
  $('expired-stage').hidden = false;
  $('play').disabled = true;
  $('download-older-video').hidden = true;
}
function reportMediaUnavailable(error, assetId) {
  if (error?.status === 410 || error?.message === 'Video no longer available.') {
    expireMainVideo(assetId);
  } else if (error?.message) notify(error.message, true);
}
// The shared playback gate checks D1 on EVERY play/resume, including native controls.
// It does not replace the tile-selection check or the server's Done/Publish race guard.
installMediaFreshnessGate(video, {
  enabled: () => !!(cloudStorage && isLmsTeacher && storage.lifecycle &&
    !showingCorrection && !studentPreviewOn() && submission()?.asset_id),
  identity: () => submission()?.id + ':' + submission()?.asset_id,
  check: async key => {
    if (studioConnectivity.isOffline()) return {status:'offline'};
    const item = submission();
    if (!item || key !== item.id + ':' + item.asset_id) return {status:'pending'};
    const result = await storage.lifecycle.syncTile(item);
    if (result?.winner === 'replacement')
      return {status:result.pending ? 'pending' : 'stale', assetId:result.assetId};
    return {status:'current'};
  },
  onStale: async () => {
    applyWorkspace(await storage.loadWorkspace());
    cacheCurrentTeacherAssignment();
    render();
  },
  onPending: async () => {
    clearMediaPlayer(video);
    video.removeAttribute('src');
    video.load();
    render();
  },
  onError: error => {
    console.warn('D1 playback freshness check failed:', error);
    notify('Could not verify the current video. Try Play again.', true);
  },
});
const correctionVideo = $('correction-video');
const libraryPreviewPlayer = createLibraryPreviewPlayer({video:$('clip-video'), storage,
  onError:error => notify(error.message || 'The preview could not be loaded.', true)});
const feedbackHandoff = createFeedbackHandoff({main: video, feedback: $('feedback-clip-video'),
  resolveSource: id => cloudStorage && !String(id).startsWith('local:') ? storage.cachedPlaybackUrl(id) : storage.mediaUrl(id),
  onReady: () => renderEditor(),
  onError: message => notify(message, true)});
const videoShell = () => $('video-shell');
const timedPlayback = createTimedPlayback({student: video, teacher: $('timed-teacher-video'),
  pane: $('timed-teacher-pane'), audioButton: $('timed-audio-toggle'), shell: $('video-shell'),
  onError: message => notify(message, true), onLayout: () => applyVideoAspect()});
const dialogs = [...document.querySelectorAll('dialog')];
let showingCorrection = false;
let state, revision = 0, assets = new Map(), capabilities = {}, undoHistory = [];
let lmsClassTree = null, lmsDashboard = null, lmsClassId = null, lmsRequestedAssignment = null, lmsUser = null, isLmsTeacher = false, isLmsStudent = location.pathname === '/student';
let allParticipating = false, promotedParticipatingAssignment = null;
let resetTeacherSidebarScroll = false;
// Keep the selected assignment's D1 review check separate from submission intent.
let checkedStudentReview = null;
let lastRequestedStudentReviewAssignment = null;
let studentReviewCheckSequence = 0;
let studentReviewCheckInFlight = null;
let unitLessons = [], selectedUnitLesson = null, unitDiscussionContext = null, unitDiscussion = null, requestedUnitLessonId = null, requestedUnitId = null;
const studioNavigation = createStudioNavigation();
let studioKind = 'assignments', studioEmptyContext = null, studioPending = null, studioTransition = null;
let studioRestoringScroll = false, studioInitialized = false;
// Panel expansion is visit-local UI state, not the selected assignment or review.
let teacherContentExpanded = false;
const teacherListPositions = new Map();
const studioTabbed = () => cloudStorage && (isLmsTeacher || isLmsStudent);
const studioScope = () => JSON.stringify([lmsUser?.id, storage.view]);
let activeStudioSession = null, studioTabListener = null, verifiedStudioAccountId = null;
function hasPendingStudioWork({ignoreLegacyDirty = false, includeOpenEmbeddedLibrary = true} = {}) {
  const activeRecordingDialog = Boolean(
    document.querySelector('dialog[open].unified-record-dialog, dialog[open][data-pending-work="1"]') ||
    $('record-dialog')?.open
  );
  const embeddedLibraryOpen = Boolean(
    (includeOpenEmbeddedLibrary && $('shared-response-library-dialog')?.open) ||
    sharedResponseLibrary?.hasPendingWork?.()
  );
  const writtenPending = Boolean(
    document.querySelector('.written-response [data-submitting="1"], .written-response [data-session-dirty="1"], .written-response [data-pending-work="1"]')
  );
  const quizPending = Boolean(
    document.querySelector('[data-quiz-submitting="1"], [data-quiz-unsaved="1"]')
  );
  return Boolean(
    renderTask ||
    exportJobs.size ||
    publishingReviews.size ||
    cloudReviewWrites.size ||
    (!ignoreLegacyDirty && savedCount < editCount) ||
    busy ||
    studioTransition ||
    teacherRecorderActive ||
    feedbackDraft ||
    teacherFeedbackTransition ||
    unitDiscussion?.hasPendingWork?.() ||
    unitDiscussion?.isRecording?.() ||
    activeRecordingDialog ||
    embeddedLibraryOpen ||
    writtenPending ||
    quizPending
  );
}
function navigateBackFromDiscussion(href) {
  const target = String(href || '');
  return openCompanionTab(
    target,
    target.startsWith('/library') ? 'clipresponse-library' : 'clipresponse-classes',
    target.startsWith('/library') ? 'Library' : 'Classes'
  );
}
const studioStartupParams = new URLSearchParams(location.search);
let pendingStudioFromClasses = ['classes','classes2'].includes(studioStartupParams.get('from'));
let pendingStudioFromLibrary = studioStartupParams.get('from') === 'library';
teacherContentExpanded = pendingStudioFromClasses || studioStartupParams.has('assignment') || studioStartupParams.has('unit_lesson');
const requestedLibraryEntryId = studioStartupParams.get('library_entry');
let studioLibraryEntry = null;
let studioBlobLibrary=null,studioBlobDocument=null,studioLibraryGate=null;
const requestedLibraryWorkspace=studioStartupParams.get('library_workspace');
const requestedLibraryNode=studioStartupParams.get('library_node');
function projectBlobLibraryNode(document){
  const node=libraryNode(document,requestedLibraryNode||document.id);
  return {...node,library_type:node.type||document.library_type};
}
async function openBlobLibrary(){
  if(!['class','unit','assignment','lesson'].includes(requestedLibraryWorkspace))throw Error('Invalid Library workspace.');
  studioLibraryGate=createActiveAppSession({prefix:libraryLockPrefix(requestedLibraryWorkspace)});
  if(!await studioLibraryGate.acquire(lmsUser.id))throw Error('Close the other editor for this Library before editing here.');
  studioBlobLibrary=createLibraryWorkspace({accountId:lmsUser.id,type:requestedLibraryWorkspace,onSaved:()=>syncLibraryClasses(lmsUser.id),canWrite:()=>studioLibraryGate.snapshot().active});
  await studioBlobLibrary.refresh();
  studioBlobDocument=await studioBlobLibrary.get(requestedLibraryEntryId);
  if(!studioBlobDocument)throw Error('Library entry no longer exists.');
  const node=projectBlobLibraryNode(studioBlobDocument);
  if(!['lesson','assignment'].includes(node.library_type))throw Error('Choose a lesson or assignment to edit in Studio.');
  window.addEventListener('pagehide',()=>{studioBlobLibrary?.close();studioLibraryGate?.release();},{once:true});
  return node;
}
let studioDraftTarget = null;
let skippedOperationalStateOnBoot = false;
const displayStudioClasses=()=>lmsClassTree?.classes||[];
let studentClassRefreshPending=false;
let studentClassRefreshTimer=null;
let studentBackgroundStartupSync=false;
const studioLessons = () => {
  const classes=displayStudioClasses();
  return unitTeachingEntries({classes,lessons:unitLessons.filter(row=>classes.some(course=>course.id===row.class_id&&course.units.some(unit=>unit.id===row.unit_id)))});
};
function studioContext() {
  if(studioEmptyContext){
    const course=(lmsClassTree?.classes||[]).find(row=>row.id===studioEmptyContext.classId);
    if(isLmsTeacher&&lmsDashboard?.content_lifecycle_active){
      const available=course||displayStudioClasses()[0];
      return {classId:available?.id||null,unitId:studioUnits(available).find(u=>u.id===studioEmptyContext.unitId)?.id||studioUnits(available)[0]?.id||null};
    }
    return {...studioEmptyContext,unitId:studioEmptyContext.unitId || studioUnits(course)[0]?.id || null};
  }
  const current = unitDiscussionContext || lmsAssignmentContext(state?.session.assignment_id);
  if (current?.course) return {classId:current.course.id,unitId:current.unit?.id || null};
  const course=displayStudioClasses().find(row=>row.id===lmsClassId) || displayStudioClasses()[0];
  return {classId:course?.id || null,unitId:studioUnits(course || {units:[]})[0]?.id || null};
}
function studioUnit(context) {
  const course=(lmsClassTree?.classes||[]).find(row=>row.id===context?.classId);
  return {course,unit:course?.units.find(row=>row.id===context?.unitId)};
}
function studioIds(kind,context) {
  const {unit}=studioUnit(context);
  if (!unit) return [];
  return kind==='lessons' ? studioLessons().filter(row=>row.item.unit_id===unit.id).map(row=>row.item.id)
    : unit.assignments.filter(row=>state.assignments.some(item=>item.id===row.id)).map(row=>row.id);
}
function studioResolve(kind,context,restore=true) {
  return studioNavigation.resolve(studioScope(),context,kind,studioIds(kind,context),state.submissions,restore);
}
function rememberStudioSelection() {
  if (!studioTabbed() || studioEmptyContext) return;
  studioNavigation.remember(studioScope(),studioContext(),studioKind,{
    itemId:studioKind==='lessons'?selectedUnitLesson?.id:state.session.assignment_id,
    submissionId:studioKind==='assignments'?state.session.submission_id:null
  });
}
function studioUrl() {
  if ((typeof studioDraftTarget !== 'undefined' && studioDraftTarget) || (typeof studioLibraryEntry !== 'undefined' && studioLibraryEntry)) return;
  const context=studioContext(), query=new URLSearchParams({view:storage.view,tab:studioKind});
  if(context.classId)query.set('class',context.classId);
  if(context.unitId)query.set('unit',context.unitId);
  if(studioKind==='lessons'&&selectedUnitLesson)query.set('unit_lesson',selectedUnitLesson.id);
  if(studioKind==='assignments'&&!studioEmptyContext&&state.session.assignment_id)query.set('assignment',state.session.assignment_id);
  historyReplace('/studio?'+query);
}
function setStudioEmpty(kind,context) {
  const {course,unit}=studioUnit(context);
  studioKind=kind;studioEmptyContext={classId:context.classId||null,unitId:context.unitId||null};
  selectedUnitLesson=null;unitDiscussionContext=null;requestedUnitLessonId=requestedUnitId=null;
  if(course)lmsClassId=course.id;
  state.session.assignment_id=state.session.submission_id=state.session.feedback_id=null;
  studentAssignmentDetailsOpen=false;teacherFeedbackOpen=false;feedbackDraft=null;
  selectedAsset=null;feedbackHandoff.cancel();
  studioUrl();
  if(typeof studioLiveSync!=='undefined')studioLiveSync?.targetChanged?.();
}
function studioApplySelection(target) {
  studioKind=target.kind;studioEmptyContext=null;
  if(!target.itemId){setStudioEmpty(target.kind,target);render();return;}
  if(target.kind==='lessons')applyUnitLessonSelection(target.itemId);
  else if(target.submissionId)applySubmissionSelection(target.submissionId);
  else applyAssignmentSelection(target.itemId);
  studioUrl();rememberStudioSelection();
}
function studioValidate(target) {
  if(target.kind==='assignments' && target.submissionId) {
    const row=state.submissions.find(item=>item.id===target.submissionId && item.assignment_id===target.itemId);
    if(row && !lmsAssignmentContext(row.assignment_id) && target.directSubmission && !(isLmsTeacher&&lmsDashboard?.content_lifecycle_active)) return target;
  }
  const ids=studioIds(target.kind,target);
  if(!ids.includes(target.itemId)) return studioResolve(target.kind,target);
  const submissionId=target.kind==='assignments' && state.submissions.some(row=>row.id===target.submissionId && row.assignment_id===target.itemId)
    ? target.submissionId : target.kind==='assignments' ? state.submissions.find(row=>row.assignment_id===target.itemId)?.id || null : null;
  return {...target,submissionId};
}
function requestStudioNavigation(target) {
  if (!studioTabbed() || !state || busy || currentDialog() || teacherRecorderActive || teacherFeedbackTransition) return Promise.resolve(false);
  studioPending=target;
  if(studioTransition)return studioTransition;
  const stage=$('review-stage'), discussion=$('unit-discussion'), path=$('video-path'), panel=$('feedback-panel');
  stage.inert=discussion.inert=panel.inert=true;path.setAttribute('aria-busy','true');
  $('studio-content-tabs').setAttribute('aria-busy','true');
  studioTransition=Promise.resolve().then(async()=>{
    const origin=submission(), originId=origin?.id, originAsset=origin?.asset_id;
    rememberStudioSelection();
    if(isLmsTeacher && teacherFeedbackOpen) {
      if(!await completeTeacherFeedback())return false;
      if(submission()?.id!==originId||submission()?.asset_id!==originAsset)return false;
      closeTeacherFeedbackPanel();
    }
    if(isLmsTeacher && storage.lifecycle && origin && (studioPending?.kind!=='assignments'||studioPending?.submissionId!==originId) && await storage.lifecycle.hasUnsaved(origin)) {
      try{await storage.lifecycle.saveCloud(origin,{onlyIfUnsaved:true});}
      catch(error){console.warn('Implicit cloud Save deferred:',error.message);$('save-state').textContent='Cloud Save queued · local copy retained';}
    }
    if(submission()?.id!==originId||submission()?.asset_id!==originAsset)return false;
    while(studioPending) {
      const next=studioValidate(studioPending);studioPending=null;
      if(next.kind===studioKind&&next.restoreScroll)continue;
      const changingKind=studioKind!==next.kind;
      if (teacherCompactNavigation()) rememberTeacherListPosition();
      if(changingKind){
        const oldList=$(studioKind==='lessons'?'lesson-list':'video-list');
        studioNavigation.savePosition(studioScope(),studioKind,teacherCompactNavigation() && teacherContentExpanded ? teacherListPositions.get(studioKind) : captureListPosition(oldList));
        oldList.replaceChildren();
      }
      studioRestoringScroll=changingKind && !!next.restoreScroll;
      rememberPosition();video.pause();correctionVideo.pause();pausePreview();
      if(changingKind||!next.itemId){clearMediaPlayer(video);selectedAsset=null;}
      if (teacherCompactNavigation()) teacherContentExpanded = Boolean(next.itemId && !next.restoreScroll);
      studioApplySelection(next);
      if(isLmsTeacher && storage.lifecycle && studioKind==='assignments' && submission() && !lmsAssignmentContext(state.session.assignment_id)?.assignment?.class_blobs)await syncSelectedTeacherTile();
      if(isLmsStudent && studioKind==='assignments' && next.itemId)void requestStudentReviewLockFromD1(next.itemId,{force:true});
      studioRestoringScroll=false;
      rememberStudioSelection();
    }
    return true;
  }).catch(error=>{console.warn('Studio navigation:',error.message);notify(error.message,true);return false;}).finally(()=>{
    studioPending=null;studioTransition=null;studioRestoringScroll=false;
    stage.inert=discussion.inert=panel.inert=false;path.removeAttribute('aria-busy');
    $('studio-content-tabs').removeAttribute('aria-busy');
    renderTeacherClassPath();
  });
  return studioTransition;
}
function switchStudioContent(kind) {
  if(kind===studioKind && !studioTransition)return;
  const context=studioContext();
  return requestStudioNavigation({...studioResolve(kind,context),restoreScroll:true});
}
function navigateStudioContext(kind,context) {
  return requestStudioNavigation(studioResolve(kind,context,false));
}
function navigateStudioAssignment(id,submissionId=null) {
  const ctx=lmsAssignmentContext(id);
  if(!ctx && !submissionId)return;
  const context=ctx?{classId:ctx.course.id,unitId:ctx.unit.id}:studioContext();
  return requestStudioNavigation({kind:'assignments',...context,itemId:id,submissionId,directSubmission:!!submissionId});
}
function initStudioTabs() {
  if(!studioTabbed())return;
  $('video-list-panel').classList.add('studio-tabbed');
  $('studio-content-tabs').hidden=false;
  $('video-list').setAttribute('role','tabpanel');
  $('video-list').setAttribute('aria-labelledby','studio-assignments-tab');
  $('video-list-panel').querySelector('h2').textContent='Content';
  const kinds=['lessons','assignments'];
  for(const kind of kinds){
    const tab=$('studio-'+kind+'-tab');
    tab.addEventListener('click',()=>switchStudioContent(kind));
    tab.addEventListener('keydown',event=>{
      const index=kinds.indexOf(kind);
      if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
      event.preventDefault();event.stopPropagation();
      const destination=event.key==='Home'?0:event.key==='End'?1:1-index;
      for(const value of kinds)$('studio-'+value+'-tab').tabIndex=value===kinds[destination]?0:-1;
      $('studio-'+kinds[destination]+'-tab').focus();
    });
  }
}
function updateStudioTabs(lessonCount,assignmentCount) {
  for(const [kind,count] of [['lessons',lessonCount],['assignments',assignmentCount]]){
    const tab=$('studio-'+kind+'-tab'), active=studioKind===kind;
    const label=kind==='lessons'?'Lesson':'Assignment';
    tab.textContent=label;
    tab.title=`${count} ${count===1?label.toLowerCase():label.toLowerCase()+'s'}`;
    tab.setAttribute('aria-label',`${label} (${count})`);
    tab.setAttribute('aria-selected',String(active));tab.tabIndex=active?0:-1;
    $(kind==='assignments'?'video-list':'studio-lessons-panel').hidden=!active;
  }
}
function workspaceUnitEntries(data){
  const lessons=data.unit_lessons||[];
  if(!cloudStorage||!isLmsTeacher||!lmsDashboard?.content_lifecycle_active)return {unitLessons:lessons};
  const ids=new Set((lmsClassTree?.classes||[]).flatMap(c=>c.units.flatMap(u=>(u.lessons||[]).map(l=>l.id))));
  return {unitLessons:lessons.filter(l=>ids.has(l.id))};
}
let studentMediaPrefetch = null;
let archiveViewing = false;
let studentOfflineTargetIds = [], offlineReadinessRevision = 0, offlineReadinessTimer = null;
let submissionMode = false, submissionRenderToken = 0;
let activeTeacherQuizId = null, hiddenTeacherQuizStage = [];
function clearTeacherQuizSheet() {
  if (!activeTeacherQuizId) return;
  $('teacher-quiz-sheet')?.remove();
  for (const [child, wasHidden] of hiddenTeacherQuizStage) child.hidden = wasHidden;
  hiddenTeacherQuizStage = [];
  activeTeacherQuizId = null;
}
function showTeacherQuizSheet(assignment) {
  const stage = $('review-stage');
  if (activeTeacherQuizId === assignment.id && $('teacher-quiz-sheet')?.isConnected) return;
  clearTeacherQuizSheet();
  hiddenTeacherQuizStage = [...stage.children].map(child => [child, child.hidden]);
  for (const [child] of hiddenTeacherQuizStage) child.hidden = true;
  const sheet = element('section', 'teacher-quiz-sheet'); sheet.id = 'teacher-quiz-sheet';
  sheet.style.cssText = 'padding:20px;overflow:auto;max-height:75vh;width:100%';
  placeContentPanel(stage, {nodes: [sheet]});
  activeTeacherQuizId = assignment.id;
  void mountTeacherQuizAnswers(sheet, assignment);
}
let studentAssignmentDetailsOpen = false;
let selectedAsset = null, markedIn = null, markedOut = null, looping = false;
let authorizedReviewSource = null, syncReviewDownload = () => {};
let editCount = 0, savedCount = 0, saveTimer, saving = null, pendingLibrarySaves = Promise.resolve(), busy = false;
let lastServerWorkspace = null;
window.addEventListener('still-review-cloud-saved',event=>{
  const latest=event.detail?.workspaceRevision;
  if(Number.isSafeInteger(latest))revision=Math.max(revision,latest);
});
let deferredOfflineWorkspaceSave = false;
studioConnectivity.mount({header:document.querySelector('.topbar')});
window.addEventListener('still-studio-online', () => {
  if (!cloudStorage || !state || !deferredOfflineWorkspaceSave) return;
  deferredOfflineWorkspaceSave = false;
  savedCount = Math.min(savedCount, editCount - 1);
  void saveNow().catch(error => console.warn('Deferred workspace metadata save:', error.message));
});
let libraryFilter = 'recent', libraryTags = new Set(), libraryTarget = 'correction', previewEntry = null, editEntryId = null, newEntryAsset = null;
const libraryViewKey = 'still-library-view';
const libraryViews = ['large', 'small', 'list'];
function savedLibraryView() {
  try {const value = localStorage.getItem(libraryViewKey); return libraryViews.includes(value) ? value : 'small';}
  catch {return 'small';}
}
let libraryView = savedLibraryView();
let referenceReplace = null, libraryClipId = null;
let toastTimer, lastPositionSave = 0, bindCapture = null, detectedPad = null, testPadKey = '';
let padFocused = false;
let renderTask = null;
let previewOverlays = [], previewTail = null, previewKey = '', previewWaiting = false, previewRaf = 0;
let previewPlayback = null, previewSeeking = false;
let feedbackDraft = null;
// Cloud teacher feedback is an explicit editing mode. Transport and selection
// actions wait for the open editor to finish saving before they take effect.
let teacherFeedbackOpen = false;
let teacherFeedbackTransition = null;
let pendingTeacherAction = null;
let folderPaths = {source: '', output: ''};
let notSubmitted = [];

const exportJobs = new Map();
let teacherRecorderActive = false;
const viewKeys = ['source_folder', 'assignment_id', 'submission_id', 'feedback_id', 'marked_in', 'marked_out'];
let windowViewKey = 'still-window-view';
let localPositions = {}, windowSession = null, evaluatedRefresh = null, evaluatedLoading = false;
let sourceRefresh = null, sourceLoading = false;
function storedWindowView() {
  try {return JSON.parse(sessionStorage.getItem(windowViewKey) || 'null');} catch {return null;}
}
function viewChanged() {
  if (!state) return;
  const session = Object.fromEntries(viewKeys.map(key => [key, state.session[key]]));
  windowSession = session;
  try {sessionStorage.setItem(windowViewKey, JSON.stringify({session, positions: localPositions}));} catch {}
  rememberLmsSelection();
}

function allLmsClasses() {
  if (!cloudStorage || !lmsDashboard) return lmsClassTree?.classes || [];
  return [...lmsDashboard.classes_teaching, ...lmsDashboard.classes_participating];
}
function lmsAssignmentContext(assignmentId) {
  for (const course of lmsClassTree?.classes || []) {
    for (const unit of course.units || []) {
      const assignment = unit.assignments?.find(item => item.id === assignmentId);
      if (assignment) return {course, unit, assignment};
    }
  }
  return null;
}
function lmsSelectionKey() {return `still-review-selection:${lmsUser?.id || 'signed-out'}`;}
function savedLmsSelection() {
  try {return JSON.parse(localStorage.getItem(lmsSelectionKey()) || 'null');} catch {return null;}
}
function rememberLmsSelection(assignmentId = state?.session.assignment_id || null) {
  if (!cloudStorage || !lmsUser || !lmsClassId || !storage.view) return;
  try {localStorage.setItem(lmsSelectionKey(), JSON.stringify({view: storage.view, class_id: lmsClassId, assignment_id: assignmentId}));} catch {}
}
function rememberPosition() {
  const item = submission();
  if (item) {item.position = position(); localPositions[item.id] = item.position;}
  viewChanged();
}
function restoreWindowView(view = windowSession ? {session: windowSession, positions: localPositions} : storedWindowView()) {
  if (browserStorage && !storage.folders.root) return;
  if ((isLmsTeacher || isLmsStudent) && view?.session) {
    const {source_folder, ...teacherSession} = view.session;
    Object.assign(state.session, teacherSession);
    localPositions = view.positions || localPositions;
    for (const item of state.submissions) if (Number.isFinite(localPositions[item.id])) item.position = localPositions[item.id];
    return;
  }
  if (browserStorage && view?.session?.source_folder && storage.folders.root &&
      !view.session.source_folder.startsWith('/video/' + encodeURIComponent(storage.folders.root.name))) return;
  if (view?.session) Object.assign(state.session, view.session);
  localPositions = view?.positions || localPositions;
  for (const item of state.submissions) if (Number.isFinite(localPositions[item.id])) item.position = localPositions[item.id];
}

const currentAssignment = () => state?.assignments.find(item => item.id === state.session.assignment_id);
// Cloudflare teacher submissions belong to assignments, not the local folder hierarchy.
// Timed-evaluation recordings stored in R2 must be visible even without a local source path.
const visibleSubmission = item => allParticipating || (cloudStorage && isLmsTeacher) || visibleInSelectedFolder(item, assets.get(item.asset_id), state.session.source_folder || '', currentAssignment()?.demo);
function participatingOrder(a, b) {
  const promoted = id => Number(id === promotedParticipatingAssignment);
  return promoted(b.assignment_id) - promoted(a.assignment_id)
    || (Number(b.activity_at) || 0) - (Number(a.activity_at) || 0)
    || String(a.id).localeCompare(String(b.id));
}
const submissions = () => {
  const visible = state?.submissions.filter(item => (allParticipating || item.assignment_id === state.session.assignment_id) && visibleSubmission(item)) || [];
  return allParticipating ? [...visible].sort(participatingOrder) : visible;
};
function buildSubmissionView() {
  const visibleSubmissions = submissions();
  const selectedSubmission = visibleSubmissions.find(item => item.id === state.session.submission_id) || null;
  const selectedFeedback = selectedSubmission?.feedback.find(item => item.id === state.session.feedback_id)
    || (feedbackDraft && selectedSubmission && feedbackDraft.submissionId === selectedSubmission.id && feedbackDraft.item.id === state.session.feedback_id ? feedbackDraft.item : null);
  return {submissions: visibleSubmissions, submission: selectedSubmission, feedback: selectedFeedback};
}
const submission = () => submissions().find(item => item.id === state.session.submission_id);
const publishedPlayback = (item = submission()) =>
  isPublishedReviewViewer({cloud: cloudStorage, student: isLmsStudent, teacher: isLmsTeacher, submission: item});
const reviewLocked = (item = submission()) => !!(item?.cleaned_at || item?.published || item?.read_only ||
  storage.lifecycle && (item?.media_ready===false || ['local_pending','pending','blocked'].includes(item?.publication?.status)) || publishingReviews.has(item?.id));
const feedback = () => {
  const item = submission();
  return item?.feedback.find(row => row.id === state.session.feedback_id)
    || (feedbackDraft && item && feedbackDraft.submissionId === item.id && feedbackDraft.item.id === state.session.feedback_id ? feedbackDraft.item : null);
};
const currentDialog = () => [...document.querySelectorAll('dialog[open]')].at(-1);
const evaluatedFolderSelected = () => isEvaluatedFolder(state?.session.source_folder);
const evaluatedPlaybackControls = new Set(['play', 'back', 'forward', 'seek', 'speed', 'loop', 'fullscreen', 'student-preview', 'previous-student', 'next-student', 'video-folders']);
const evaluatedDisabledControls = new Map();
const cleanedDisabledControls = new Map();
const cleanedControlIds = new Set(['play', 'back', 'forward', 'seek', 'speed', 'loop', 'student-preview', /* 'mark-in', 'mark-out', */ 'add-feedback', 'export', 'remove-feedback', 'editor-record', 'editor-library']);
function syncCleanedControls(item = submission()) {
  const cleaned = !!item?.cleaned_at;
  // Every editor refresh (including the MutationObserver) must preserve the
  // publication lock, not just the cleanup lock.
  for (const id of ['feedback-start', 'feedback-note', 'private-note']) $(id).readOnly = reviewLocked(item);
  if (!cleaned) {
    for (const [node, disabled] of cleanedDisabledControls) node.disabled = disabled;
    cleanedDisabledControls.clear();
    return;
  }
  for (const id of cleanedControlIds) {
    const node = $(id);
    if (!cleanedDisabledControls.has(node)) cleanedDisabledControls.set(node, node.disabled);
    if (!node.disabled) node.disabled = true;
  }
}

function allowedInEvaluatedFolder(node) {
  return evaluatedPlaybackControls.has(node.id) || node.matches('.video-list-card') || !!node.closest('#video-path') || node.id === 'server' || !!node.closest('#server-dialog');
}
function syncEvaluatedControls(item) {
  syncCleanedControls(item);
  const locked = evaluatedFolderSelected();
  $('evaluated-warning').hidden = !locked;
  if (!locked) {
    for (const [node, disabled] of evaluatedDisabledControls) node.disabled = disabled;
    evaluatedDisabledControls.clear();
    return;
  }
  for (const node of evaluatedDisabledControls.keys()) if (!node.isConnected) evaluatedDisabledControls.delete(node);
  for (const node of document.querySelectorAll('button, input, select, textarea')) {
    if (allowedInEvaluatedFolder(node)) continue;
    if (!evaluatedDisabledControls.has(node)) evaluatedDisabledControls.set(node, node.disabled);
    if (!node.disabled) node.disabled = true;
  }
}
// Keep asynchronous status updates and newly rendered controls read-only too.
new MutationObserver(() => syncEvaluatedControls()).observe(document.body, {childList: true, subtree: true, attributes: true, attributeFilter: ['disabled']});
for (const type of ['click', 'input', 'change', 'submit', 'pointerdown']) {
  document.addEventListener(type, event => {
    if (!evaluatedFolderSelected()) return;
    const control = event.target.closest('button, input, select, textarea');
    if ((control && !allowedInEvaluatedFolder(control)) || event.type === 'submit' || event.target.closest('.teacher-overlay')) {
      event.preventDefault(); event.stopImmediatePropagation();
    }
  }, true);
}
function activeDuration() {
  if (showingCorrection) {
    if (browserStorage || cloudStorage) return clipAssetDuration(submission()?.correction?.asset_id);
    if (Number.isFinite(correctionVideo.duration) && correctionVideo.duration > 0) return correctionVideo.duration;
    return assets.get(submission()?.correction?.asset_id)?.duration || 0;
  }
  return Number.isFinite(video.duration) ? video.duration : assets.get(submission()?.asset_id)?.duration || 0;
}
function clipAssetDuration(id) {
  const asset = assets.get(id);
  return Math.max(0, (Number(asset?.trim_end) || Number(asset?.duration) || 0) - (Number(asset?.trim_start) || 0));
}
const now = () => Date.now() / 1000;
const padNames = {confirm: 'Play / select', back: 'Back / cancel', feedback: 'Feedback actions', library: 'Clip shelf', /* markIn: 'Mark start', markOut: 'Mark end', */ rewind: 'Seek backward', forward: 'Seek forward', menu: 'Server status'};

function element(tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value !== undefined) node.textContent = value;
  return node;
}
function button(label, handler, className = 'small') {
  const node = element('button', className, label); node.type = 'button';
  node.addEventListener('click', handler); return node;
}
function notify(message, error = false) {
  $('toast').textContent = message; $('toast').classList.toggle('error', error); $('toast').hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => {$('toast').hidden = true;}, error ? 9000 : 4000);
}
const readWorkspace = (options = {}) => {
  if (isLmsTeacher || isLmsStudent) return storage.loadWorkspace(options);
  const folder = state?.session.source_folder ?? storedWindowView()?.session?.source_folder;
  return storage.loadWorkspace(folder);
};
function remember() {undoHistory.push(clone(state)); if (undoHistory.length > 30) undoHistory.shift();}
function touch(item = submission()) {
  // Feedback edits in cloud teacher Studio must never mark the submission In progress.
  // Only Save sets the durable review lock; dirty() still persists feedback automatically.
  if (cloudStorage && isLmsTeacher) return;
  if (item && ['Unreviewed', 'Ready', 'Exported'].includes(item.status)) item.status = 'In progress';
}
function dirty() {
  if (cloudStorage && isLmsTeacher) persistPendingLibrary();
  if(storage.lifecycle && isLmsTeacher && submission()) {
    try {storage.lifecycle.captureReview(submission());}catch(error){notify(error.message,true);return;}
  }
  viewChanged();
  if (evaluatedFolderSelected()) return;
  if (studentPreviewOn()) syncStudentPreview(true);
  editCount++; $('save-state').textContent = 'Saving…'; $('save-state').classList.remove('failed');
  // Pending Library metadata must survive a refresh before the debounced
  // workspace save runs, including when the browser is offline.
  if (cloudStorage && isLmsTeacher) persistPendingLibrary();
  clearTimeout(saveTimer); saveTimer = setTimeout(() => saveNow().catch(error => notify(error.message, true)), 650);
}
function pendingLibraryKey() {return 'still-library-pending-v1:' + (cloudStorage?.user?.id || '');}
function persistPendingLibrary() {
  if (!cloudStorage?.user?.id || !state) return;
  try {localStorage.setItem(pendingLibraryKey(), JSON.stringify(state.library.filter(item =>
    String(item.asset_id).startsWith('local:'))));} catch (error) {
    console.warn('Could not retain pending library details:', error.message);
  }
}
function restorePendingLibrary() {
  if (!cloudStorage?.user?.id || !state) return false;
  let retained = [];
  try {retained = JSON.parse(localStorage.getItem(pendingLibraryKey()) || '[]');} catch {}
  let added = false;
  for (const entry of retained) {
    if (!entry?.id || !String(entry.asset_id).startsWith('local:') ||
        state.library.some(item => item.id === entry.id)) continue;
    state.library.push(entry);
    if (entry.job_id) storage.records.set(entry.asset_id, {id:entry.asset_id,job_id:entry.job_id,kind:'reference'});
    added = true;
  }
  return added;
}
// Workspace metadata shares a revision with standalone response-library edits
// and review writes. Merge against the latest library even when a review
// receipt has already advanced our revision without updating the library.
async function saveStudioMetadata(snapshot,baseLibrary) {
  if(!cloudStorage)return storage.saveWorkspace(snapshot,revision);
  for(let attempt=0;attempt<3;attempt++){
    const latest=await storage.request('/api/teacher/workspace-metadata?include_assets=0');
    const merged=rebaseMediaWorkspace({base:{library:baseLibrary},local:{library:snapshot.library},
      remote:{library:latest.state.library},collections:['library']}).state.library;
    try {
      const result=await storage.saveWorkspace({...snapshot,library:merged},latest.revision);
      const committed=result.library||merged;
      state.library=rebaseMediaWorkspace({base:{library:snapshot.library},local:{library:state.library},
        remote:{library:committed},collections:['library']}).state.library;
      lastServerWorkspace={...clone(snapshot),library:clone(committed)};
      return result;
    }catch(error){
      if(error.code!=='STALE_WORKSPACE'||attempt===2)throw error;
    }
  }
}
async function saveNow() {
  clearTimeout(saveTimer);
  if (cloudStorage && isLmsStudent) {savedCount = editCount; $('save-state').textContent = 'Saved in this browser'; return;}
  if (cloudStorage && studioConnectivity.isOffline()) {
    if (storage.lifecycle && isLmsTeacher && submission()) storage.lifecycle.captureReview(submission());
    if (isLmsTeacher) persistPendingLibrary();
    savedCount = editCount;
    deferredOfflineWorkspaceSave = true;
    $('save-state').textContent = 'Saved on device · cloud pending';
    return;
  }
  if (cloudStorage && isLmsTeacher && state.library.some(entry => String(entry.asset_id).startsWith('local:'))) {
    keepOneSectionClip(state);
    const count = editCount, snapshot = clone(state);
    const baseLibrary=clone(lastServerWorkspace?.library||snapshot.library);
    savedCount = count;
    persistPendingLibrary();
    $('save-state').textContent = 'Saved locally';
    $('save-state').classList.remove('failed');
    pendingLibrarySaves = pendingLibrarySaves.catch(() => {}).then(async () => {
      const result=await saveStudioMetadata(snapshot,baseLibrary);
      revision = result.revision;
      if (count === editCount) {
        try {localStorage.removeItem(pendingLibraryKey());} catch {}
        void refreshCloudWorkspace();
      }
    }).catch(error => console.warn('Library metadata will retry after media synchronization:',error.message));
    return;
  }
  if (saving) {await saving; if (savedCount < editCount) return saveNow(); return;}
  if (savedCount === editCount) return;
  keepOneSectionClip(state);
  const count = editCount, snapshot = clone(state);
  const baseLibrary=clone(lastServerWorkspace?.library||snapshot.library);
  const saveMetadata=()=>saveStudioMetadata(snapshot,baseLibrary);
  saving = saveMetadata().then(result => {
    revision = result.revision; savedCount = count;
    if (cloudStorage && isLmsTeacher) {
      // Acknowledged metadata can be restored from the server on the next load.
      try {
        if (count === editCount) localStorage.removeItem(pendingLibraryKey());
        else persistPendingLibrary();
      } catch {}
    }
    $('save-state').textContent = savedCount === editCount ? 'Saved locally' : 'Saving…';
    $('save-state').classList.remove('failed');
    if (browserStorage) {storage.pendingDraft = null; $('download-draft').hidden = true; $('reconnect-folder').hidden = true;}
  }).catch(error => {
    if (cloudStorage && studioConnectivity.isOffline()) {
      savedCount = count;
      deferredOfflineWorkspaceSave = true;
      $('save-state').textContent = 'Saved on device · cloud pending';
      return;
    }
    if (browserStorage && error.revision) revision = error.revision;
    $('save-state').textContent = 'Save failed · changes pending'; $('save-state').classList.add('failed');
    if (browserStorage) {storage.pendingDraft ||= {document: snapshot}; $('download-draft').hidden = false; $('reconnect-folder').hidden = !/permission|disconnected|not found/i.test(error.message);}
    throw error;
  }).finally(() => {saving = null;});
  await saving;
  if (savedCount < editCount) return saveNow();
}
async function work(label, operation) {
  if (busy) return;
  busy = true; $('busy-label').textContent = label; $('busy').hidden = false; pausePreview(); correctionVideo.pause();
  document.querySelector('.workspace').inert = true;
  document.querySelector('.topbar').inert = true;
  const modal = currentDialog();
  if (modal) {modal.append($('busy')); modal.inert = true;}
  try {return await operation();}
  catch (error) {
    if (error.name === 'AbortError') return;
    if (['REPLACEMENT_NOT_ALLOWED','SUBMISSION_LOCKED'].includes(error.code)) {
      // Expected server-side lock race. Keep locally saved media; refresh controls silently.
      lastRequestedStudentReviewAssignment = null;
      if (isLmsStudent) requestStudentReviewLockFromD1(currentAssignment()?.id);
      return 'locked';
    }
    notify(error.message, true);
    if (browserStorage && /permission|disconnected|not found/i.test(error.message || '')) $('reconnect-folder').hidden = false;
  }
  finally {busy = false; $('busy').hidden = true; document.body.append($('busy')); if (modal) modal.inert = false; document.querySelector('.workspace').inert = false; document.querySelector('.topbar').inert = false;}
}
function openDialog(id, focus = null) {
  hideCorrection(); pausePreview(); const dialog = $(id);
  if (!dialog.open) dialog.showModal();
  const target = focus ? $(focus) : dialog.querySelector('button:not([disabled]), input, select');
  requestAnimationFrame(() => target?.focus()); if (!isLmsStudent) applyShortcutLabels();
}
function closeDialog(dialog = currentDialog()) {
  if (!dialog) return;
  dialog.querySelectorAll('video').forEach(player => player.pause());
  dialog.close(); if (!isLmsStudent) applyShortcutLabels();
  if (!currentDialog()) requestAnimationFrame(() => {$('play').focus(); padFocused = false;});
}
function shortcutLetter(name) {
  return (state?.session.shortcuts?.[name] || DEFAULT_KEYS[name] || '').toUpperCase();
}
function exportCount(item) {
  if (Number.isInteger(item?.evaluated_export_count) && item.evaluated_export_count > 0) return item.evaluated_export_count;
  return Number.isInteger(item?.export_count) && item.export_count > 0 ? item.export_count : 0;
}
function exportFilename(item) {
  const asset = assets.get(item?.asset_id);
  const original = String(asset?.filename || asset?.name || item?.name || 'evaluated').split(/[\\/]/).at(-1);
  const stem = original.replace(/\.[^.]*$/, '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '').slice(0, 220) || 'evaluated';
  return `${stem}.mp4`;
}
function labelExportButtons() {
  if (!state) return;
  const item = submission();
  const exporting = !!(item && exportJobs.has(item.id));
  const exportable = canExport(item) && !reviewLocked(item);
  const count = exportCount(item);
  const exportLabel = exporting ? 'Exporting…' : count ? `Export feedback ${count}` : 'Export feedback';
  const letter = shortcutLetter('exportFeedback');
  for (const id of ['export']) {
    const node = $(id);
    node.disabled = !exportable || exporting;
    node.classList.toggle('primary', !count);
    node.classList.toggle('exported', !!count);
    node.title = exportable || exporting ? `Export feedback (${letter})` : 'Add a correction clip or written note before exporting feedback.';
    if (id === 'export') {
      node.replaceChildren(document.createTextNode(exportLabel + ' '), element('kbd', '', letter));
      node.setAttribute('aria-keyshortcuts', letter);
    } else node.textContent = exportLabel;
  }
}
function applyShortcutLabels() {
  const letter = shortcutLetter('browseVideos');
  const node = $('video-folders');
  node.replaceChildren(document.createTextNode('Browse for video '), element('kbd', '', letter));
  node.title = `Browse for video (${letter}) · use source files directly; audio is permanently removed when preparing MP4/MOV files`;
  node.setAttribute('aria-keyshortcuts', letter);
  labelExportButtons();
  unitDiscussion?.refreshShortcutLabels?.();
}
function libraryTagList() {
  const tags = new Map();
  for (const entry of state?.library || []) for (const tag of entry.tags || []) {
    const label = String(tag || '').trim();
    const key = normalize(label);
    if (key && !tags.has(key)) tags.set(key, label);
  }
  return [...tags.entries()].sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
}
function renderLibraryTagFilters() {
  const counts=new Map();
  for(const entry of state?.library||[])for(const tag of entry.tags||[]){const key=normalize(tag);if(key)counts.set(key,(counts.get(key)||0)+1);}
  const tags = libraryTagList();
  const known = new Set(tags.map(([key]) => key));
  for (const key of libraryTags) if (!known.has(key)) libraryTags.delete(key);
  const box = $('library-tag-filters');
  const active = document.activeElement?.dataset?.tag;
  box.replaceChildren();
  for (const [key, label] of tags) {
    const node = element('button', 'secondary', label);
    node.type = 'button';
    node.dataset.tag = key;
    node.setAttribute('aria-pressed', String(libraryTags.has(key)));
    node.setAttribute('aria-label',label+' ('+(counts.get(key)||0)+')');
    node.append(element('span','tag-count',String(counts.get(key)||0)));
    box.append(node);
  }
  if (active) box.querySelector(`[data-tag="${CSS.escape(active)}"]`)?.focus();
}
function renderTagChoices(entry) {
  const chosen = new Set((entry?.tags || []).map(tag => normalize(tag)));
  const box = $('library-tag-checks');
  box.replaceChildren();
  const tags = libraryTagList();
  $('library-tag-fieldset').hidden = !tags.length;
  for (const [key, label] of tags) {
    const input = element('input');
    input.type = 'checkbox';
    input.value = label;
    input.checked = chosen.has(key);
    const row = element('label', 'checkbox');
    row.append(input, document.createTextNode(label));
    box.append(row);
  }
}
function chosenLibraryTags() {
  const checked = [...$('library-tag-checks').querySelectorAll('input:checked')].map(input => input.value);
  const typed = $('library-tags').value.split(',').map(value => value.trim()).filter(Boolean);
  return [...new Map([...checked, ...typed].map(tag => [tag.toLowerCase(), tag])).values()];
}
function applyPreferences() {
  document.documentElement.style.setProperty('--scale', state.session.scale || 1);
  requestAnimationFrame(fitSofa);
}
function applyVideoAspect() {
  const shell = $('video-shell');
  const player = showingCorrection ? correctionVideo : video;
  if (!showingCorrection && timedPlayback.isSplit()) {shell.style.setProperty('--ar', '3.5556'); return;}
  if (player.videoWidth > 0 && player.videoHeight > 0) shell.style.setProperty('--ar', String(player.videoWidth / player.videoHeight));
  else shell.style.removeProperty('--ar');
}
function fitSofa() {
  $('video-shell').style.maxHeight = '';
}
// Main-player download uses the same cache-first/export behavior previously
// available in every sidebar overflow menu.
function videoDownloadOptions(item) {
  const asset = assets.get(item.asset_id);
  const renderFeedback = cloudStorage && !item.cleaned_at && hasRenderableContent(item) &&
    (isLmsTeacher || item.published);
  const filename = renderFeedback ? exportFilename(item).replace(/\.mp4$/i, '-feedback.mp4') :
    asset?.filename || asset?.original || asset?.name || `${item.name || 'video'}.mp4`;
  return {filename, notify, getBlob: async () => {
    if (renderFeedback) {
      // Download-only: do not publish, replace server media, or write to D1.
      const composition = await currentComposition(item);
      return (await renderExportVideo(composition)).blob;
    }
    if (cloudStorage) return storage.videoBlob(item.asset_id);
    if (browserStorage) return (await storage.resolveExportMedia(new Set([item.asset_id]))).get(item.asset_id).file;
    if (asset?.evaluated_version) await storage.cacheEvaluatedMedia(asset);
    else await storage.cacheTeacherMedia([item.asset_id]);
    const url = asset?.evaluated_version ? storage.evaluatedUrl(asset) : storage.mediaUrl(item.asset_id);
    if (!url) throw new Error('The video is unavailable.');
    const response = await fetch(url);
    if (!response.ok) throw new Error('The video could not be downloaded.');
    return response.blob();
  }};
}
function recordStudentAssignmentVideo() {
  if (!cloudStorage || !isLmsStudent || !currentAssignment() || isTimedStudentAssignment()) return;
  const assignmentId = currentAssignment().id;
  const context = lmsAssignmentContext(assignmentId);
  const original = state.submissions.find(item => item.assignment_id === assignmentId && !item.id.endsWith('-evaluated'));
  if (!context || Number(context.assignment.quiz_question_count || 0) > 0 ||
      studentReviewClosed(assignmentId, original)) return;
  if (context.assignment.class_blobs && storage.studentResponseStore) {
    const version = String(context.assignment.definition_revision || context.assignment.content_revision_id || context.assignment.version || 'v1');
    void storage.studentResponseStore.markStarted({
      assignment_id: assignmentId,
      class_id: context.assignment.class_id,
      assignment_version: version
    }).catch(() => {});
  }
  void recordStudentSubmission({
    submitLabel: 'Save',
    title: original ? 'Re-Record assignment video' : 'Record assignment video',
    continuousRecordingOnly: !!context.assignment.continuous_recording_only &&
      context.assignment.extra_time_seconds == null && !Number(context.assignment.quiz_question_count || 0),
    onSubmit: async file => {
      file.recordingSource = 'recorded';
      if (state.session.assignment_id !== assignmentId) throw new Error('The selected assignment changed. Please select it again.');
      // The upload endpoint checks the latest teacher lock when Save is pressed.
      if (!await uploadStudentVideo(file)) throw new Error('The recording was not submitted.');
    },
    onError: error => console.error('Student recording:', error),
  });
}
function videoListCard(item, index) {
  const asset = assets.get(item.asset_id);
  const displayName = isLmsStudent && item.name?.toLowerCase() === 'your upload' ? '' : item.name;
  let commentUrl = '';
  try {
    const url = new URL(asset?.comment || '');
    if (url.protocol === 'http:' || url.protocol === 'https:') commentUrl = url.href;
  } catch {}
  const selected = !unitDiscussionContext && submission()?.id === item.id;
  const card = element(commentUrl ? 'a' : 'button', `video-list-card${selected ? ' selected' : ''}`);
  card.dataset.entryId = item.id;
  card.addEventListener('click', event => {
    if (commentUrl && (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)) return;
    event.preventDefault();
    selectSubmission(item.id);
  });
  if (commentUrl) {
    card.href = commentUrl;
    card.target = '_blank';
    card.rel = 'noopener noreferrer';
    card.title = `${displayName || item.context || 'Video'} · Ctrl-click or right-click to open linked URL`;
    if (selected) card.setAttribute('aria-current', 'true');
  } else {
    card.type = 'button';
    card.setAttribute('aria-pressed', String(selected));
  }
  const thumbnail = element('img');
  thumbnail.alt = '';
  if (!item.cleaned_at) {
    if (browserStorage) thumbnail.src = storage.thumbnailUrl(item.asset_id);
    else void storage.ensureThumbnail(item.asset_id, evaluatedFolderSelected() ? asset : null).then(url => {
      if (url && thumbnail.isConnected) thumbnail.src = url;
    }).catch(() => {thumbnail.style.visibility = 'hidden';});
  }
  thumbnail.loading = 'lazy';
  thumbnail.onerror = () => {thumbnail.removeAttribute('src'); thumbnail.style.visibility = 'hidden';};
  const preview = element('span', 'video-list-preview');
  preview.append(thumbnail,
    element('span', 'video-list-meta', clock(asset?.duration)));
  const exported = exportCount(item) > 0 || evaluatedFolderSelected();
  const statusLabel = item.published ? 'Published' : item.evaluated_uploaded ? 'Uploaded' : exported ? 'Exported' : item.status;
  const status = element('span', `video-list-status${exported ? ' exported' : ''}`, item.cleaned_at && !item.evaluated_uploaded ? 'Cleaned up' : statusLabel);
  preview.append(status);
  const details = element('span', 'video-list-details');
  if (displayName) {
    const name = element('span', 'video-list-name', displayName.length > 20 ? `${displayName.slice(0, 19)}…` : displayName);
    name.title = displayName;
    details.append(name);
  }
  const teacherContext = cloudStorage && isLmsTeacher ? lmsAssignmentContext(item.assignment_id) : null;
  if (teacherContext) details.append(element('span', 'video-list-context', [teacherContext.course.name, teacherContext.unit.title, teacherContext.assignment.title].join(' › ')));
  else if (item.context) details.append(element('span', 'video-list-context', item.context));
  if (item.is_archive) details.append(element('span', 'video-archive-expiry', `Available until ${new Date(item.archive_expires_at).toLocaleString()}`));
  card.append(element('span', 'video-list-count', String(index + 1)), preview, details);
  const row = element('div', 'video-card-row');
  // Sidebar tiles only select a video; all actions live in the main player.
  row.append(card);
  return row;
}
function unitLessonCard(item,index){
  const selected=selectedUnitLesson?.id===item.id;
  const card=element('button',`video-list-card unit-lesson-card${selected?' selected':''}`);
  card.dataset.entryId='lesson:'+item.id;
  card.dataset.unitId=item.unit_id;
  card.dataset.unitLabel=item.course_name+' › '+item.unit_title;
  card.type='button';
  card.setAttribute('aria-pressed',String(selected));
  card.addEventListener('click',()=>selectUnitLesson(item.id));
  const preview=element('span','video-list-preview');
  if(item.asset_id){
    const thumbnail=element('img');
    thumbnail.alt='';thumbnail.loading='lazy';
    void storage.ensureThumbnail(item.asset_id).then(url=>{
      if(url&&thumbnail.isConnected)thumbnail.src=url;
    }).catch(()=>{thumbnail.style.visibility='hidden';});
    thumbnail.onerror=()=>{thumbnail.removeAttribute('src');thumbnail.style.visibility='hidden';};
    preview.append(thumbnail);
  }else{
    preview.classList.add('unit-lesson-text-preview');
    preview.append(element('span','unit-lesson-text-symbol',item.pending_job_id?'…':'Aa'));
  }
  preview.append(element('span','video-list-meta',
    item.asset_id?'Video + lesson':item.pending_job_id?'Video synchronizing':'Rich text'));
  const details=element('span','video-list-details');
  const name=element('span','video-list-name',item.title||'Lesson');
  name.title=item.title||'Lesson';
  details.append(name,element('span','unit-video-label','Lesson · Posted by teacher'),
    element('span','video-list-context',item.course_name+' › '+item.unit_title));
  card.append(element('span','video-list-count',String(index+1)),preview,details);
  return card;
}
// Only follow explicit selection changes; ordinary rerenders must preserve manual scrolling.
let lastSidebarSelectionId = null;
function teacherCompactNavigation() {
  return cloudStorage && (isLmsTeacher || isLmsStudent) && !studioDraftTarget && !studioLibraryEntry && !submissionMode &&
    (!!lmsDashboard?.class_blobs_teacher || !!lmsDashboard?.class_blobs_student || (lmsClassTree?.classes || []).some(course => course.units.some(unit => unit.assignments.some(item => item.class_blobs))));
}
function teacherActiveContent() {
  if (!state || studioEmptyContext) return null;
  if (studioKind === 'lessons') {
    const item = selectedUnitLesson;
    return item ? {kind:'lessons', id:item.id, title:item.title, course:item.course_name || unitDiscussionContext?.course?.name, review_counts:item.review_counts} : null;
  }
  const ctx = lmsAssignmentContext(state.session.assignment_id);
  return ctx?.assignment?.class_blobs ? {kind:'assignments', id:ctx.assignment.id, title:ctx.assignment.title, course:ctx.course.name,review_counts:ctx.assignment.review_counts,deadline:studioAssignmentDeadline(ctx.assignment,ctx.course.schedule_timezone)} : null;
}
function teacherContentKey(item) {return (item.kind === 'lessons' ? 'lesson:' : 'assignment:') + item.id;}
function updateTeacherReviewCount(card,counts){
  const label=reviewCountLabel(counts);
  const counter=card.querySelector('.teacher-content-review-count');
  counter.hidden=!label;
  counter.textContent=label||'';
  if(!label)return;
  counter.classList.toggle('is-reviewed',counts.unknown===0&&counts.remaining===0&&counts.reviewed>0);
}
function teacherReviewCountsChanged(entry,counts){
  if(!entry?.id)return;
  if(entry.is_assignment){
    const ctx=lmsAssignmentContext(entry.id);
    if(ctx?.assignment)ctx.assignment.review_counts=counts;
  }else{
    for(const item of [...unitLessons,selectedUnitLesson,...(lmsClassTree?.classes||[]).flatMap(c=>c.units.flatMap(u=>u.lessons||[]))]){
      if(item?.id===entry.id&&item.class_id===entry.class_id)item.review_counts=counts;
    }
  }
  const key=(entry.is_assignment?'assignment:':'lesson:')+entry.id;
  for(const card of document.querySelectorAll('.teacher-content-button[data-entry-id]')){
    if(card.dataset.entryId===key)updateTeacherReviewCount(card,counts);
  }
}
function updateStudioContentDeadline(card,deadline){
  const line=card.querySelector('.teacher-content-deadline');
  line.hidden=!deadline;
  line.textContent=deadline?.label||'';
  line.title=deadline?.tooltip||'';
  line.classList.toggle('is-closed',Boolean(deadline?.closed));
}
function teacherContentButton(item, expanded = false) {
  const card = $('studio-content-card-template').content.firstElementChild.cloneNode(true);
  card.dataset.entryId = teacherContentKey(item);
  card.setAttribute('aria-expanded', String(expanded));
  const course = card.querySelector('.teacher-content-class');
  const title = card.querySelector('.teacher-content-title');
  course.textContent = item.course || 'Class';
  title.textContent = item.title || 'Untitled';
  course.title = course.textContent; title.title = title.textContent;
  card.querySelector('.teacher-content-chevron').textContent = expanded ? '⌃' : '⌄';
  if(isLmsTeacher)updateTeacherReviewCount(card,item.review_counts);
  updateStudioContentDeadline(card,item.deadline);
  return card;
}
function rememberTeacherListPosition() {
  if (!teacherCompactNavigation() || teacherContentExpanded) return;
  const list = $(studioKind === 'lessons' ? 'lesson-list' : 'video-list');
  if (list?.getClientRects().length) teacherListPositions.set(studioKind,captureListPosition(list));
}
function syncTeacherContentPanel() {
  const workspace = document.querySelector('.workspace');
  const teacher = cloudStorage && (isLmsTeacher || isLmsStudent) && !submissionMode;
  workspace.classList.toggle('student-compact-navigation',teacher&&isLmsStudent);
  $('studio-panel-toolbar').hidden=!teacher;
  const compact = teacherCompactNavigation();
  const item = compact ? teacherActiveContent() : null;
  const expanded = Boolean(item && teacherContentExpanded);
  workspace.classList.toggle('teacher-right-navigation',teacher);
  workspace.classList.toggle('teacher-content-compact',compact);
  workspace.classList.toggle('teacher-content-expanded',expanded);
  workspace.classList.toggle('teacher-isolated-draft',teacher && !!studioDraftTarget);
  workspace.classList.toggle('teacher-library-discussion',teacher && !!studioLibraryEntry);
  sidebarToggle.hidden = teacher;
  // A saved hide-sidebar preference from a different Studio mode must not hide teacher navigation.
  if (teacher) workspace.classList.remove('sidebar-collapsed');
  else updateSidebarVisibility();
  const header = $('teacher-expanded-content');
  header.hidden = !expanded;
  if (expanded) {
    const existing = header.firstElementChild;
    if (existing?.dataset.entryId !== teacherContentKey(item) || existing.querySelector('.teacher-content-title')?.textContent !== (item.title || 'Untitled') || existing.querySelector('.teacher-content-class')?.textContent !== (item.course || 'Class')) {
      header.replaceChildren(teacherContentButton(item,true));
    }else{
      if(isLmsTeacher)updateTeacherReviewCount(existing,item.review_counts);
      updateStudioContentDeadline(existing,item.deadline);
    }
  } else header.replaceChildren();
}
// Delegate navigation clicks to the permanent panel.
$('video-list-panel').addEventListener('click', event => {
  const card = event.target.closest?.('.teacher-content-button[data-entry-id]');
  if (!card || !$('video-list-panel').contains(card)) return;
  const key = card.dataset.entryId;
  const separator = key.indexOf(':');
  const type = key.slice(0, separator);
  if (type !== 'lesson' && type !== 'assignment') return;
  void toggleTeacherContent({kind:type === 'lesson' ? 'lessons' : 'assignments',id:key.slice(separator+1)});
});
async function toggleTeacherContent(item) {
  if (!teacherCompactNavigation() || studioTransition) return;
  const active = teacherActiveContent();
  if (active && teacherContentKey(active) === teacherContentKey(item)) {
    if (!teacherContentExpanded) rememberTeacherListPosition();
    teacherContentExpanded = !teacherContentExpanded;
    syncTeacherContentPanel();
    if (teacherContentExpanded) {
      $('teacher-expanded-content').firstElementChild?.focus({preventScroll:true});
      studioLiveSync?.targetChanged?.();
      studioLiveSync?.trigger?.('reexpand');
    } else {
      studioLiveSync?.targetChanged?.();
      const list = $(studioKind === 'lessons' ? 'lesson-list' : 'video-list');
      restoreListPosition(list,teacherListPositions.get(studioKind));
      list.querySelector('[data-entry-id="'+CSS.escape(teacherContentKey(item))+'"]')?.focus({preventScroll:true});
    }
    return;
  }
  rememberTeacherListPosition();
  const moved = await (item.kind === 'lessons' ? selectUnitLesson(item.id) : navigateStudioAssignment(item.id));
  if (moved && teacherActiveContent() && teacherContentKey(teacherActiveContent()) === teacherContentKey(item)) {
    teacherContentExpanded = true;
    syncTeacherContentPanel();
    studioLiveSync?.targetChanged?.();
    $('teacher-expanded-content').firstElementChild?.focus({preventScroll:true});
  }
}
const compactListSnapshots = new WeakMap();
function renderProgress(view = buildSubmissionView()) {
  syncTeacherContentPanel();
  // Isolated drafts have no content navigation. The breadcrumb and discussion
  // already provide context and a way back to published classes.
  if (cloudStorage && isLmsTeacher && studioDraftTarget) return;
  if (studioTabbed()) $('studio-content-tabs').hidden = false;
  const tabbed=studioTabbed();
  const lessonsActive=tabbed && studioKind==='lessons';
  const list = $(lessonsActive?'lesson-list':'video-list');
  const savedPosition=tabbed?(studioRestoringScroll?studioNavigation.position(studioScope(),studioKind):captureListPosition(list)):null;
  const scrollTop = list.scrollTop;
  const teacherSidebar = cloudStorage && isLmsTeacher;
  const moveSelectedAssignmentToTop = teacherSidebar && !teacherCompactNavigation() && !lessonsActive && resetTeacherSidebarScroll && !studioRestoringScroll;
  if (moveSelectedAssignmentToTop || teacherCompactNavigation()) resetTeacherSidebarScroll = false;
  const focusedId = moveSelectedAssignmentToTop ? null : document.activeElement?.closest('[data-entry-id]')?.dataset.entryId;
  const restoreSidebarPosition = () => {
    if(tabbed && savedPosition && (!moveSelectedAssignmentToTop || studioRestoringScroll)) restoreListPosition(list,savedPosition);
    else list.scrollTop = moveSelectedAssignmentToTop ? 0 : scrollTop;
    if(studioRestoringScroll){lastSidebarSelectionId=list.querySelector('.selected[data-entry-id]')?.dataset.entryId||null;return;}
    if (focusedId) list.querySelector('[data-entry-id="' + CSS.escape(focusedId) + '"]')?.focus({preventScroll: true});
    const activeTile = list.querySelector('.video-list-card.selected[data-entry-id]');
    const activeId = activeTile?.dataset.entryId || null;
    const selectionChanged = activeId !== lastSidebarSelectionId;
    lastSidebarSelectionId = activeId;
    if (!selectionChanged || !activeTile) return;
    // Scroll the sidebar itself, not the document or the main video player.
    // Move only when the selected tile is outside the visible viewport.
    const listRect = list.getBoundingClientRect();
    const tileRect = activeTile.getBoundingClientRect();
    const tileTop = list.scrollTop + tileRect.top - listRect.top;
    const tileBottom = tileTop + tileRect.height;
    const visibleTop = list.scrollTop;
    const visibleBottom = visibleTop + list.clientHeight;
    if (tileTop < visibleTop || tileBottom > visibleBottom) {
      const target = tileTop < visibleTop ? tileTop : tileBottom - list.clientHeight;
      list.scrollTo({top: Math.max(0, target), behavior: 'smooth'});
    }
  };

  // The teacher inbox spans all assignments; student views preserve the
  // existing selected-assignment/all-participating behavior.
  const sidebarSubmissions = teacherSidebar ? state.submissions.filter(item=>!lmsDashboard?.content_lifecycle_active||!!lmsAssignmentContext(item.assignment_id)) : view.submissions;
  const submittedNames = new Set(view.submissions.map(item => normalize(item.name)));
  const missing = allParticipating || currentAssignment()?.demo ? [] : notSubmitted.filter(item => !submittedNames.has(normalize(item.name)));
  const videos = [...sidebarSubmissions, ...missing.map(item => ({...item, notSubmitted: true}))];
  if (!teacherSidebar && !allParticipating) videos.sort((a, b) => Number(!!a.is_archive) - Number(!!b.is_archive)
    || Number(!!a.notSubmitted) - Number(!!b.notSubmitted)
    || String(a.name || '').localeCompare(String(b.name || ''), undefined, {numeric: true, sensitivity: 'base'}));

  const placeholders = [], placeholderAssignmentIds=[];
  if (allParticipating) {
    const submittedAssignmentIds = new Set(state.submissions.map(item => item.assignment_id));
    for (const course of displayStudioClasses()) {
      if (!lessonsActive && !course.units.length) placeholders.push(emptyHierarchyCard(course.name, 'Class has no units yet'));
      for (const unit of course.units) {
        if (!lessonsActive && !unit.assignments.length && !unitLessons.some(item => item.unit_id === unit.id))
          placeholders.push(emptyHierarchyCard(course.name + ' › ' + unit.title, 'No assignments yet'));
        for (const assignment of unit.assignments) {
          if (!submittedAssignmentIds.has(assignment.id)&&!assignment.response_policy?.history_only) {
            placeholderAssignmentIds.push(assignment.id);
            if(!lessonsActive)placeholders.push(emptySubmissionCard(assignment.id, placeholders.length));
          }
        }
      }
    }
  }
  const allTreeAssignments = teacherSidebar
    ? (lmsClassTree?.classes || []).flatMap(course => course.units.flatMap(unit => unit.assignments))
    : [];
  const hasBlobAssignments = allTreeAssignments.some(item => item?.class_blobs);
  const teacherEntries = teacherSidebar
    ? (hasBlobAssignments
        ? allTreeAssignments.map(item => ({type: 'quiz', item}))
        : sortTeacherSidebarEntries({
            submissions: videos,
            quizAssignments: allTreeAssignments,
            activeAssignmentId: state.session.assignment_id,
            assignmentLabel: id => {
              const context = lmsAssignmentContext(id);
              return context ? [context.course.name, context.unit.title, context.assignment.title].join(' › ') : id;
            },
          }))
    : [];
  // Assignment submissions keep their own activity order. Unit lessons use
  // the teacher's saved positions, grouped by their class and unit in both views.
  const unitEntries=tabbed?studioLessons():unitTeachingEntries({classes:lmsClassTree?.classes||[],lessons:unitLessons});
  // Student navigation is one tile per visible assignment, never one tile per response.
  const studentCompact=teacherCompactNavigation()&&isLmsStudent;
  const studentEntries=studentCompact?displayStudioClasses().flatMap(course=>course.units.flatMap(unit=>
    unit.assignments.filter(item=>state.assignments.some(row=>row.id===item.id)).map(item=>({type:'quiz',item})))):[];
  const assignmentEntries=teacherSidebar?teacherEntries:studentCompact?studentEntries:[...videos.filter(item=>!item.notSubmitted).map(item=>({type:'submission',item})),...videos.filter(item=>item.notSubmitted).map(item=>({type:'missing',item}))];
  const actual=tabbed?(lessonsActive?unitEntries:assignmentEntries):(teacherSidebar?[...teacherEntries,...unitEntries]:[...assignmentEntries.filter(row=>row.type==='submission'),...unitEntries,...assignmentEntries.filter(row=>row.type==='missing')]);
  if(tabbed)updateStudioTabs(unitEntries.length,new Set([...placeholderAssignmentIds,...assignmentEntries.map(row=>row.type==='quiz'?row.item.id:row.item.assignment_id).filter(Boolean)].map(id=>lmsAssignmentContext(id)?.assignment.replacement_group_id||id)).size);

  const leadingPlaceholders = teacherSidebar || studentCompact || lessonsActive ? [] : placeholders;
  const compact = teacherCompactNavigation();
  // Skip unchanged simple compact lists; replacement chains keep their existing path.
  const compactItems = compact && !leadingPlaceholders.length && actual.length && actual.every(({type,item}) =>
    type === 'lesson' || (type === 'quiz' && lmsAssignmentContext(item.id)?.assignment?.class_blobs &&
      (!lmsAssignmentContext(item.id)?.assignment?.replacement_group_id || lmsAssignmentContext(item.id)?.assignment?.replacement_group_id===item.id)))
    ? actual.map(({type,item}) => {
      const ctx = type === 'quiz' ? lmsAssignmentContext(item.id) : null;
      return {kind:type === 'lesson' ? 'lessons' : 'assignments',id:item.id,title:ctx?.assignment.title || item.title,
        course:ctx?.course.name || item.course_name || (lmsClassTree?.classes || []).find(course => course.id === item.class_id)?.name,
        review_counts:ctx?.assignment.review_counts || item.review_counts,
        deadline:ctx?studioAssignmentDeadline(ctx.assignment,ctx.course.schedule_timezone):null};
    }) : null;
  const signature = compactItems ? JSON.stringify(compactItems) : null;
  if (signature && compactListSnapshots.get(list) === signature &&
      list.children.length === compactItems.length &&
      compactItems.every((item,index) => list.children[index]?.dataset.entryId === teacherContentKey(item))) {
    if (!teacherContentExpanded) restoreSidebarPosition();
    return;
  }
  if (signature) compactListSnapshots.set(list,signature); else compactListSnapshots.delete(list);
  const cards = actual.map(({type, item}, index) => {
    const position = index + leadingPlaceholders.length;
    if (compactItems) return teacherContentButton(compactItems[index]);
    if (compact && type === 'lesson') return teacherContentButton({kind:'lessons',id:item.id,title:item.title,course:item.course_name || (lmsClassTree?.classes || []).find(course => course.id === item.class_id)?.name,review_counts:item.review_counts});
    if (compact && type === 'quiz') {
      const context = lmsAssignmentContext(item.id);
      if (context?.assignment?.class_blobs) return teacherContentButton({kind:'assignments',id:item.id,title:context.assignment.title,course:context.course.name,review_counts:context.assignment.review_counts,deadline:studioAssignmentDeadline(context.assignment,context.course.schedule_timezone)});
    }
    if (type === 'quiz') return emptySubmissionCard(item.id, position);
    if (type === 'lesson') return unitLessonCard(item, position);
    if (type === 'missing') return notSubmittedCard(item, position);
    return videoListCard(item, position);
  });
  list.replaceChildren(...leadingPlaceholders, ...cards);
  const archiveIndex = actual.findIndex(entry => entry.type === 'submission' && entry.item.is_archive);
  if (archiveIndex >= 0)
    list.insertBefore(element('h3', 'video-archive-heading', 'Archive · originals kept for 7 days'), list.children[archiveIndex + leadingPlaceholders.length]);
  // Visible headings reinforce contiguous unit groups without replacing tile IDs.
  let previousUnit=null;
  for(const tile of [...list.querySelectorAll('[data-unit-id]')]){
    const key=tile.dataset.unitId;
    if(key!==previousUnit){
      const heading=element('h3','video-unit-heading',tile.dataset.unitLabel);
      list.insertBefore(heading,tile);
      previousUnit=key;
    }
  }
  if (!actual.length && !placeholders.length)
    list.append(element('p', 'muted', tabbed?(lessonsActive?'No lessons available.':'No assignments or submissions yet.'):allParticipating ? 'No classes or submissions yet.' : 'No lessons or videos in this folder.'));
  if(cloudStorage&&!lessonsActive){
    const groups=new Map();
    const entries=[...list.children].map(tile=>{
      const entry=tile.dataset.entryId||'';
      const assignmentId=entry.startsWith('assignment:')?entry.slice(11):state.submissions.find(row=>row.id===entry||'submission:'+row.id===entry)?.assignment_id;
      const context=lmsAssignmentContext(assignmentId);
      return {tile,assignmentId,context,groupId:context?.assignment.replacement_group_id};
    });
    const multiVersionGroups=studioMultiVersionGroups(entries);
    for(const {tile,groupId,context} of entries){
      if(!groupId||(compact&&!multiVersionGroups.has(groupId)))continue;
      let group=groups.get(groupId);
      if(!group){
        group=element('section','assignment-chain');
        const root=lmsAssignmentContext(groupId)?.assignment||context.assignment;
        group.append(element('h3','assignment-chain-title',compact?'Assignment versions':root.title));
        if(compact)group.setAttribute('aria-label',root.title+' versions');
        list.insertBefore(group,tile);groups.set(groupId,group);
      }
      tile.classList.add('assignment-chain-child');group.append(tile);
    }
  }
  if (!compact || !teacherContentExpanded) restoreSidebarPosition();
}
function emptyHierarchyCard(path, status) {
  const card = element('div', 'video-list-card empty-submission-card');
  const details = element('span', 'video-list-details');
  details.append(element('span', 'video-list-status', status), element('span', 'video-list-context', path));
  card.append(details);
  return card;
}
function emptySubmissionCard(assignmentId, index = 0) {
  const selected = !unitDiscussionContext && state.session.assignment_id === assignmentId && !state.session.submission_id;
  const card = element('div', `video-list-card empty-submission-card${selected ? ' selected' : ''}`);
  card.dataset.entryId = 'assignment:' + assignmentId;
  const details = element('span', 'video-list-details');
  const context = lmsAssignmentContext(assignmentId);
  const isQuiz = Number(context?.assignment.quiz_question_count || 0) > 0;
  const isDraft = context?.assignment.publication_state === 'draft';
  const statusLabel = isDraft
    ? 'Assignment · Draft'
    : isQuiz
      ? 'Quiz'
      : context?.assignment.class_blobs
        ? 'Assignment'
        : context?.assignment.text_response_required ? 'Written responses' : 'No submission yet';
  if (context?.assignment.title) {
    const titleEl = element('span', 'video-list-name', context.assignment.title);
    titleEl.title = context.assignment.title;
    details.append(titleEl);
  }
  details.append(element('span', 'video-list-status', statusLabel));
  if (context) details.append(element('span', 'video-list-context', `${context.course.name} › ${context.unit.title}`));
  const openAssignment = () => {
    if(studioTabbed()){void navigateStudioAssignment(assignmentId);return;}
    if (cloudStorage && isLmsTeacher) {
      if (teacherFeedbackOpen) void requestTeacherAction({kind: 'assignment', id: assignmentId});
      else applyAssignmentSelection(assignmentId);
      return;
    }
    clearPublishedFeedbackUi();
    feedbackHandoff.cancel();
    selectedUnitLesson = null; unitDiscussionContext = null;
    requestedUnitLessonId = requestedUnitId = null;
    state.session.assignment_id = assignmentId;
    state.session.submission_id = state.session.feedback_id = null;
    promotedParticipatingAssignment = assignmentId;
    if (context) lmsClassId = context.course.id;
    selectedAsset = null;
    studentAssignmentDetailsOpen = true;
    if (context && cloudStorage) {
      if(studioTabbed())studioUrl();
    else if (allParticipating) historyReplace(storage.lifecycle?'/studio?view=participating':'/studio');
      else {const query = new URLSearchParams({view: storage.view, class: context.course.id, unit: context.unit.id, assignment: assignmentId}); historyReplace(`/studio?${query}`);}
    }
    render(); viewChanged();
    if (cloudStorage && isLmsStudent)
      void requestStudentReviewLockFromD1(assignmentId, {force: true});
  };
  card.setAttribute('role', 'button');
  card.tabIndex = 0;
  card.addEventListener('click', openAssignment);
  card.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openAssignment(); }
  });
  card.append(element('span', 'video-list-count', String(index + 1)), details);
  return card;
}

function notSubmittedCard(item, index) {
  const card = element('div', 'video-list-card');
  const details = element('span', 'video-list-details');
  const name = element('span', 'video-list-name', item.name);
  name.title = item.name;
  details.append(name, element('span', 'video-list-status', 'Not Submitted'));
  card.append(element('span', 'video-list-count', String(index + 1)), details);
  return card;
}
const folderChoices = new Map();
let pathRenderToken = 0;
function videoPathParts() {
  const folder = state?.session.source_folder || '';
  const match = folder.match(/^(.*?[\\/]video)[\\/](.+)$/i);
  if (!match) return null;
  const separator = match[1].includes('\\') ? '\\' : '/';
  return {root: match[1], separator, names: match[2].split(/[\\/]/).filter(Boolean)};
}
async function renderBrowserVideoPath() {
  const box = $('video-path');
  const token = ++pathRenderToken;
  const path = state?.session.source_folder || '';
  box.replaceChildren();
  if (!path) return;
  const names = path.split('/').filter(Boolean).slice(1).map(decodeURIComponent);
  const rootPath = '/video/' + encodeURIComponent(names[0]);
  box.append(button(names[0], () => openPathChoice(rootPath), 'path-open'));
  let parent = rootPath;
  for (const name of names.slice(1)) {
    box.append(element('span', 'path-separator', '/'));
    const select = element('select', 'path-choice');
    const currentPath = parent + '/' + encodeURIComponent(name);
    const choices = await storage.listFolders(parent);
    if (token !== pathRenderToken) return;
    for (const child of choices.folders) {
      if (child.name.toLowerCase() === 'evaluated' && name.toLowerCase() !== 'evaluated') continue;
      const option = element('option', '', child.name);
      option.value = child.path;
      select.append(option);
    }
    select.value = currentPath;
    select.addEventListener('change', () => openPathChoice(select.value));
    box.append(select);
    parent = currentPath;
  }
  if (evaluatedFolderSelected()) box.append(button('Back to reviews', () => openPathChoice(path.slice(0, path.lastIndexOf('/'))), 'path-open'));
  else {
    const children = await storage.listFolders(path);
    if (token !== pathRenderToken) return;
    const reviewFolders = children.folders.filter(child => child.name.toLowerCase() !== 'evaluated');
    if (reviewFolders.length) {
      const select = element('select', 'path-choice');
      const placeholder = element('option', '', 'Open subfolder…'); placeholder.value = ''; select.append(placeholder);
      for (const child of reviewFolders) {const option = element('option', '', child.name); option.value = child.path; select.append(option);}
      select.setAttribute('aria-label', 'Open subfolder');
      select.addEventListener('change', () => {if (select.value) openPathChoice(select.value);});
      box.append(select);
    }
    if (children.folders.some(child => child.name.toLowerCase() === 'evaluated'))
      box.append(button('View evaluated videos', () => openPathChoice(path + '/evaluated'), 'path-open'));
  }
}
async function folderChildren(path) {
  if (!folderChoices.has(path)) folderChoices.set(path, storage.listFolders(path).catch(error => {folderChoices.delete(path); throw error;}));
  return (await folderChoices.get(path)).folders;
}
async function renderVideoPath(item = submission()) {
  if (isLmsTeacher || isLmsStudent) {renderTeacherClassPath(); return;}
  if (browserStorage) {renderBrowserVideoPath().catch(error => notify(error.message, true)); return;}
  const box = $('video-path');
  const token = ++pathRenderToken;
  const path = videoPathParts();
  if (!path) {
    box.textContent = pathUnderVideo(assets.get(item?.asset_id)?.source_path || '') || state?.session.source_folder || '';
    if (state?.session.source_folder && !browserStorage) box.append(openFolderButton());
    return;
  }
  box.replaceChildren();
  let parent = path.root;
  for (const [index, name] of path.names.entries()) {
    if (index) box.append(element('span', 'path-separator', '/'));
    const select = element('select', 'path-choice');
    select.setAttribute('aria-label', `Folder level ${index + 1}`);
    select.title = `Choose a sibling of ${name}`;
    const current = element('option', '', name);
    current.value = parent + path.separator + name;
    select.append(current);
    select.value = current.value;
    const selectedParent = parent;
    select.addEventListener('change', () => openPathChoice(select.value));
    box.append(select);
    folderChildren(selectedParent).then(children => {
      if (token !== pathRenderToken || !select.isConnected) return;
      select.replaceChildren();
      for (const child of children.filter(child => child.name.toLowerCase() !== 'evaluated')) {
        const option = element('option', '', child.name);
        option.value = child.path;
        select.append(option);
      }
      if (![...select.options].some(option => option.value === current.value)) select.append(current);
      select.value = current.value;
    }).catch(error => console.error('Could not list sibling folders:', error));
    parent = current.value;
  }
  if (!browserStorage) box.append(openFolderButton());
}
function renderTeacherClassPath() {
  if(cloudStorage&&isLmsStudent)$('studio-archive-export').disabled=!studioContext().classId;
  if (emptyClassesMode()) {
    $('video-path').hidden = true;
    return;
  }
  const box = $('video-path');
  const stageActions = document.querySelector('.stage-actions');
  if (cloudStorage && stageActions) {
    // These controls belong to the stage header. Keep them out of the
    // breadcrumb so a video-selection rerender cannot remove them.
    stageActions.append($('student-preview').closest('.preview-toggle'));
  }
  box.hidden = false;
  box.replaceChildren();
  if(studioTabbed()){
    $('classes-link').textContent='Classes';$('classes-link').classList.add('path-open','path-action');$('library-page-link').hidden=!isLmsTeacher;if(!isLmsTeacher)setStudioLibraryMenu(false);
    renderStudioBreadcrumb(box);return;
  }
  const allClasses = cloudStorage ? lmsClassTree?.classes || [] : allLmsClasses();
  const currentClassId = unitDiscussionContext?.course?.id
    || allClasses.find(course => course.units.some(unit => unit.assignments.some(item => item.id === state?.session.assignment_id)))?.id
    || lmsClassId;
  // Archived classes stay available to direct links and the current workspace,
  // but never appear as choices for switching to another class.
  const currentArchivedClass=allClasses.find(course=>course.id===currentClassId&&course.archived_at);
  const classes = allClasses.filter(course => !course.archived_at);
  // Archived direct links retain their existing navigation behavior.
  const prepareChoice = (control,label,choices,selected) => {
    if (['Class','Unit'].includes(label) && !choices.some(([id])=>id===selected)) {
      const placeholder=element('option','',choices.length ? 'Select '+label.toLowerCase() : 'No visible '+(label==='Class'?'classes':'units'));
      placeholder.value=''; placeholder.disabled=true; control.prepend(placeholder);
      control.disabled=!choices.length;
    }
    control.value=selected && choices.some(([id])=>id===selected) ? selected : '';
  };
  if (unitDiscussionContext) {
    const course = allClasses.find(item => item.id === unitDiscussionContext.course.id) || unitDiscussionContext.course;
    const unit = course.units.find(item => item.id === unitDiscussionContext.unit.id) || unitDiscussionContext.unit;
    const select = (label, choices, selected, onChange) => {
      const control = element('select', 'path-choice'); control.setAttribute('aria-label', label);
      for (const [id, title] of choices) {const option = element('option', '', title); option.value = id; control.append(option);}
      prepareChoice(control,label,choices,selected); control.addEventListener('change', () => {if(control.value) void onChange(control.value);}); box.append(searchableBreadcrumb(control, label));
    };
    select('Class', classes.map(item => [item.id, `${item.name}`]), course.archived_at?'':course.id, id => {
      const next = classes.find(item => item.id === id); if (!next) return; if (next.relationship !== storage.view) {location.assign(`/studio?view=${next.relationship}&class=${encodeURIComponent(id)}`); return;}
      lmsClassId = next.id;
      const nextUnits=studioUnits(next);
      const firstUnit = nextUnits.find(item => item.id === unit.id) || nextUnits[0];
      if (firstUnit) selectUnitContext(next, firstUnit);
      else {
        unitDiscussionContext = null; selectedUnitLesson = null; studentAssignmentDetailsOpen = false;
        requestedUnitLessonId = requestedUnitId = null;
        state.session.assignment_id = state.session.submission_id = state.session.feedback_id = null;
        historyReplace(`/studio?view=${storage.view}&class=${encodeURIComponent(next.id)}`); render();
      }
    });
    if(course.archived_at)box.append(element('span','archived-class-breadcrumb',`${course.name} · Archived`));
    if (!classes.some(item=>item.id===course.id)&&!course.archived_at) {return;}
    const visibleUnits=studioUnits(course);
    box.append(element('span', 'path-separator', '›'));
    select('Unit', visibleUnits.map(item => [item.id, item.title]), unit.id, id => selectUnitContext(course, visibleUnits.find(item => item.id === id)));
    if (!visibleUnits.some(item=>item.id===unit.id)) {return;}
    const unitEntries=unitTeachingEntries({classes:lmsClassTree?.classes||[],lessons:unitLessons})
      .filter(entry=>entry.item.unit_id===unit.id);
    if(unitEntries.length){
      box.append(element('span','path-separator','›'));
      select('Lesson',unitEntries.map((entry,index)=>[
        entry.type+':'+entry.item.id,(index+1)+'. '+(entry.item.title||'Unit video')
      ]),(selectedUnitLesson?'lesson:'+selectedUnitLesson.id:null),
      id=>navigateUnitEntry(unitEntries.find(entry=>entry.type+':'+entry.item.id===id)));
    }
    return;
  }
  const active = allClasses.find(course => course.units.some(unit => unit.assignments.some(item => item.id === state?.session.assignment_id)))
    || allClasses.find(course => course.id === lmsClassId);
  const activeUnit = active?.units.find(unit => unit.assignments.some(item => item.id === state?.session.assignment_id));
  if (cloudStorage && isLmsStudent && activeUnit && state?.session.assignment_id &&
      (isTimedStudentAssignment() || Number(currentAssignment()?.quiz_question_count || 0) > 0)) {
    const detailsButton = button(studentAssignmentDetailsOpen || !state.session.submission_id ? 'View video' : 'View assignment', () => {
      const hasVideo = state.submissions.some(item => item.assignment_id === state.session.assignment_id);
      if (studentAssignmentDetailsOpen || !state.session.submission_id) {
        if (!hasVideo) return;
        studentAssignmentDetailsOpen = false;
        state.session.submission_id = state.submissions.find(item => item.assignment_id === state.session.assignment_id)?.id || null;
      } else {
        studentAssignmentDetailsOpen = true;
        video.pause();
      }
      render(); viewChanged();
    }, 'quiet small');
    detailsButton.id = 'view-assignment';
    detailsButton.disabled = !state.session.submission_id && !state.submissions.some(item => item.assignment_id === state.session.assignment_id);
    // Added after breadcrumb selectors below, once the path has been built.
    queueMicrotask(() => {if (box.isConnected && !box.querySelector('#view-assignment')) box.append(detailsButton);});
  }
  const select = (label, choices, selected, onChange) => {
    const control = element('select', 'path-choice');
    control.setAttribute('aria-label', label);
    for (const [id, title] of choices) {
      const option = element('option', '', title);
      option.value = id;
      control.append(option);
    }
    prepareChoice(control,label,choices,selected);
    control.addEventListener('change', () => {if(control.value) void onChange(control.value);});
    box.append(searchableBreadcrumb(control, label));
  };
  const join = () => box.append(element('span', 'path-separator', '›'));
  const changeAssignment = id => {
    if (cloudStorage && isLmsTeacher && teacherFeedbackOpen) {
      void requestTeacherAction({kind: 'assignment', id});
      return;
    }
    applyAssignmentSelection(id);
    if (cloudStorage && isLmsStudent) {
      // Keep breadcrumb navigation and the sidebar in sync, including empty assignments.
      const entryId = state.session.submission_id || 'assignment:' + id;
      const tile = $('video-list').querySelector('[data-entry-id="' + CSS.escape(entryId) + '"]');
      if (tile) {
        tile.focus({preventScroll: true});
        tile.scrollIntoView({block: 'nearest', inline: 'nearest'});
      }
    }
  };
  if (!classes.length && !currentArchivedClass) {
    box.append(element('span', 'muted', allClasses.length ? 'No visible classes' : 'No classes yet'));
    return;
  }
  const courseChoices = classes.map(course => [course.id, `${course.name}`]);
  const fallbackCourse = active || classes.find(course => course.relationship === 'teaching') || classes[0];
  select('Class', courseChoices, fallbackCourse.id, async classId => {
    const course = classes.find(item => item.id === classId);
    if (!course) return;
    const unit = studioUnits(course)[0];
    const assignmentId = unit?.assignments[0]?.id || null;
    if (course.relationship !== storage.view) {
      if (isLmsTeacher) {
        if (teacherFeedbackOpen && !await requestTeacherAction({kind: 'close'})) return;
        await saveNow();
      }
      lmsClassId = course.id;
      rememberLmsSelection(assignmentId);
      const assignment = assignmentId ? `&assignment=${encodeURIComponent(assignmentId)}` : unit ? `&unit=${encodeURIComponent(unit.id)}` : '';
      location.assign(`/studio?view=${course.relationship}&class=${encodeURIComponent(course.id)}${assignment}`);
      return;
    }
    lmsClassId = course.id;
    if (assignmentId) changeAssignment(assignmentId);
    else {
      if (isLmsTeacher && teacherFeedbackOpen && !await requestTeacherAction({kind: 'close'})) return;
      state.session.assignment_id = state.session.submission_id = state.session.feedback_id = null;
      if(unit){selectUnitContext(course,unit);return;}
      viewChanged();
      window.history.replaceState(null, '', allParticipating ? '/studio?view=participating' : `/studio?view=${storage.view}&class=${encodeURIComponent(course.id)}`);
      render();
    }
  });
  if(currentArchivedClass)box.append(element('span','archived-class-breadcrumb',`${currentArchivedClass.name} · Archived`));
  if (cloudStorage) {
    $('classes-link').textContent = 'Classes';
    $('classes-link').classList.add('path-open', 'path-action');
    // Student media actions remain in the player toolbar.
    $('library-page-link').hidden = !isLmsTeacher;
    if (!isLmsTeacher) setStudioLibraryMenu(false);
    // Visibility of the student buttons is managed by syncStudentUploadControls.
  }
  const course = active || fallbackCourse;
  if (!classes.some(item=>item.id===course.id)&&!course.archived_at) {return;}
  join();
  const visibleUnits=studioUnits(course);
  const units = visibleUnits;
  const fallbackUnit = units[0];
  if (!fallbackUnit) {
    box.append(element('span', 'muted', course.units.length ? 'No visible units' : 'No units yet'));
    return;
  }
  select('Unit', units.map(unit => [unit.id, unit.title]), activeUnit?.id || fallbackUnit?.id, async unitId => {
    const unit = units.find(item => item.id === unitId);
    if (unit?.assignments[0]) changeAssignment(unit.assignments[0].id);
    else if(unit){
      if (isLmsTeacher && teacherFeedbackOpen && !await requestTeacherAction({kind: 'close'})) return;
      state.session.assignment_id = state.session.submission_id = state.session.feedback_id = null;
      selectUnitContext(course,unit);
    }
  });
  if (activeUnit && !units.some(item=>item.id===activeUnit.id)) {return;}
  join();
  const unit = activeUnit || fallbackUnit;
  const assignments = unit?.assignments || [];
  if(!assignments.length){box.append(element('span','muted','No assignments yet'));return;}
  select('Assignment', assignments.map(item => [item.id, item.title]), state?.session.assignment_id || assignments[0]?.id, changeAssignment);
}
function renderStudioBreadcrumb(box) {
  if (isLmsTeacher && typeof studioDraftTarget !== 'undefined' && studioDraftTarget) {
    const badge = element('span', 'unit-header-meta is-draft', 'DRAFT');
    const courseLabel = element('span', 'draft-breadcrumb-node', studioDraftTarget.course.title || studioDraftTarget.course.name);
    const sep1 = element('span', 'path-separator', '›');
    const unitLabel = element('span', 'draft-breadcrumb-node', studioDraftTarget.unit.title);
    const sep2 = element('span', 'path-separator', '›');
    const itemLabel = element('strong', 'draft-breadcrumb-node', studioDraftTarget.item.title || 'Untitled draft');
    const exitBtn = button('Return to published classes', () => { void exitStudioDraftMode(); }, 'quiet small');
    exitBtn.id = 'exit-draft-studio';
    exitBtn.dataset.exitDraftBreadcrumb = '1';
    box.append(badge, courseLabel, sep1, unitLabel, sep2, itemLabel, exitBtn);
    return;
  }
  const context=studioContext(), {course,unit}=studioUnit(context);
  const classes=displayStudioClasses().filter(row=>!row.archived_at);
  const units=course?studioUnits(course):[];
  const select=(label,choices,selected,change,empty)=>{
    const control=element('select','path-choice');control.setAttribute('aria-label',label);
    if(!choices.some(([id])=>id===selected)){
      const option=element('option','',empty || 'Select '+label.toLowerCase());option.value='';option.disabled=true;control.append(option);
    }
    for(const [id,title] of choices){const option=element('option','',title);option.value=id;control.append(option);}
    control.value=choices.some(([id])=>id===selected)?selected:'';
    control.disabled=!choices.length;
    control.addEventListener('change',()=>{const value=control.value;control.value=choices.some(([id])=>id===selected)?selected:'';if(value)void change(value);});
    box.append(searchableBreadcrumb(control,label));
  };
  const join=()=>box.append(element('span','path-separator','›'));
  select('Class',classes.map(row=>[row.id,row.name]),course?.id,id=>{
    const next=classes.find(row=>row.id===id);if(next)return navigateStudioContext(studioKind,{classId:id,unitId:studioUnits(next)[0]?.id||null});
  },'No visible classes');
  if(course?.archived_at)box.append(element('span','archived-class-breadcrumb',course.name+' · Archived'));
  if(course && !classes.some(row=>row.id===course.id) && !course.archived_at){return;}
  join();
  select('Unit',units.map(row=>[row.id,row.title]),unit?.id,id=>navigateStudioContext(studioKind,{classId:course.id,unitId:id}),'No visible units');
  if(unit && !units.some(row=>row.id===unit.id)){return;}
  join();
  const ids=studioIds(studioKind,context);
  if(studioKind==='lessons') {
    select('Lesson',studioLessons().filter(row=>ids.includes(row.item.id)).map((row,index)=>[row.item.id,(index+1)+'. '+row.item.title]),selectedUnitLesson?.id,id=>selectUnitLesson(id),'No lessons available');
  }else{
    select('Assignment',(unit?.assignments||[]).filter(row=>ids.includes(row.id)).map(row=>[row.id,row.title]),state.session.assignment_id,id=>navigateStudioAssignment(id),'No assignments available');
    if(isLmsStudent && state.session.assignment_id && (isTimedStudentAssignment()||Number(currentAssignment()?.quiz_question_count||0)>0)){
      const details=button(studentAssignmentDetailsOpen||!state.session.submission_id?'View video':'View assignment',()=>{
        if(studentAssignmentDetailsOpen||!state.session.submission_id){
          const row=state.submissions.find(item=>item.assignment_id===state.session.assignment_id);if(!row)return;
          studentAssignmentDetailsOpen=false;state.session.submission_id=row.id;
        }else{studentAssignmentDetailsOpen=true;video.pause();}
        render();viewChanged();
      },'quiet small');
      details.id='view-assignment';details.disabled=!state.submissions.some(item=>item.assignment_id===state.session.assignment_id);box.append(details);
    }
  }
}
function openFolderButton() {
  const control = button('Open folder', async () => {
    try {await storage.openNativeFolder(state.session.source_folder);}
    catch (error) {notify(error.message, true);}
  }, 'path-open');
  control.title = 'Open this folder in Finder or File Explorer';
  control.setAttribute('aria-label', 'Open current video folder in the file manager');
  return control;
}
async function openPathChoice(chosen) {
  if (isLmsTeacher || isLmsStudent) return;
  if (isEvaluatedFolder(chosen) && !browserStorage) return;
  await work('Opening folder…', async () => {
    await saveNow();
    if (browserStorage) {
      renderTask?.controller.abort();
      const data = await storage.openFolder(chosen);
      rememberPosition();
      acceptFolderWorkspace(data);
      return;
    }
    let path = chosen;
    const visited = new Set();
    while (chosen !== state.session.source_folder && !visited.has(path)) {
      visited.add(path);
      const listing = await storage.listFolders(path);
      if (!listing.folders.length || listing.folders[0].name.toLowerCase() === 'evaluated') break;
      path = listing.folders[0].path;
    }
    const data = await storage.openFolder(path, currentAssignment()?.id, evaluatedFolderSelected() ? null : revision);
    rememberPosition();
    acceptFolderWorkspace(data);
  });
  renderVideoPath();
}
let pendingUploadRender = 0;
async function renderPendingStudentUpload() {
  if (!cloudStorage || !isLmsStudent || !currentAssignment()) return;
  const token = ++pendingUploadRender, assignmentId = currentAssignment().id;
  try {
    const file = await storage.pendingSubmission(assignmentId);
    if (token !== pendingUploadRender || assignmentId !== currentAssignment()?.id) return;
    const currentAttempt = lmsAssignmentContext(assignmentId)?.assignment.evaluation_attempt;
    if (!lmsAssignmentContext(assignmentId)?.assignment.response_policy?.history_only && file?.evaluationAttemptId && (currentAttempt?.id !== file.evaluationAttemptId || currentAttempt.status !== 'started')) {
      await storage.clearPendingEvaluation(assignmentId);
      return;
    }
    let box = $('pending-cloud-upload');
    if (!box) {box = element('div'); box.id = 'pending-cloud-upload'; $('source-note').after(box);}
    box.replaceChildren(); box.hidden = !file;
    if (!file) return;
    box.append(element('p', '', file.evaluationAttemptId ? 'Your completed timed evaluation is saved on this device.' : 'Your video is saved on this device.'));
    box.append(videoDownloadButton({filename: file.name, getBlob: async () => file, notify}));
  } catch (error) {console.warn('Pending student video:', error.message);}
}
function isTimedStudentAssignment() {
  const assignment = currentAssignment();
  return !!(isLmsStudent && assignment && assignment.extra_time_seconds != null);
}
function studentReviewClosed(assignmentId, original) {
  // No selected assignment means there is no replacement destination to lock.
  if (!assignmentId) return false;
  if(lmsAssignmentContext(assignmentId)?.assignment.response_policy?.can_respond===false)return true;
  // Submission intent/finalization is not the teacher's Done lock.
  if (checkedStudentReview && checkedStudentReview.assignmentId === assignmentId)
    return checkedStudentReview.replacementNotAllowed;
  return !!(original?.in_progress_locked || original?.published);
}
function requestStudentReviewLockFromD1(assignmentId, {force = false} = {}) {
  if (!cloudStorage || !isLmsStudent || !assignmentId || studioConnectivity.isOffline() || lmsAssignmentContext(assignmentId)?.assignment?.scheduled) return Promise.resolve(null);
  // Coalesce the initial-render check with a simultaneous tile or Play check,
  // but always recheck D1 on a later explicit action even for the same tile.
  if (studentReviewCheckInFlight?.assignmentId === assignmentId) return studentReviewCheckInFlight.promise;
  if (!force && lastRequestedStudentReviewAssignment === assignmentId) return Promise.resolve(checkedStudentReview);
  lastRequestedStudentReviewAssignment = assignmentId;
  const requestId = ++studentReviewCheckSequence;
  const blobAssignment=lmsAssignmentContext(assignmentId)?.assignment;
  // The ordinary BLOB discussion owns its own thread locks; quiz/timed response
  // status belongs to the response store, not the retired re-record endpoint.
  if(blobAssignment?.class_blobs && !blobAssignment.quiz_question_count && blobAssignment.extra_time_seconds==null){
    return Promise.resolve(null);
  }
  const readLock=blobAssignment?.class_blobs
    ? async()=>{
        const record=await storage.studentResponseStore.getResponse(assignmentId,{refresh:true});
        const response=record?.server;
        return {published:Boolean(response?.published_at),in_progress_locked:Boolean(response?.locked),
          replacement_not_allowed:Boolean(response?.locked||response?.published_at)};
      }
    : ()=>storage.request(`/api/student/re-record-check?assignment_id=${encodeURIComponent(assignmentId)}`, {method:'GET'});
  const promise = Promise.resolve().then(readLock)
    .then(async result => {
      if (requestId !== studentReviewCheckSequence || currentAssignment()?.id !== assignmentId) return null;
      const published = !!result.published;
      const inProgress = !!(result.in_progress_locked || result.in_progress);
      checkedStudentReview = {assignmentId, published, inProgress,
        replacementNotAllowed: !!result.replacement_not_allowed};
      syncStudentUploadControls();
      const original = state?.submissions?.find(item => item.assignment_id === assignmentId && !item.id.endsWith('-evaluated'));
      // The lightweight D1 check controls Record/Upload immediately. Only a
      // review-status transition needs the full canonical workspace, including
      // published feedback and the published video's asset binding.
      if (!blobAssignment?.class_blobs && ((original && (published !== !!original.published ||
          (!published && inProgress !== !!original.in_progress_locked))) ||
          (!original && (published || inProgress)))) {
        await refreshCloudWorkspace();
      }
      return checkedStudentReview;
    })
    .catch(error => {
      if (requestId === studentReviewCheckSequence) lastRequestedStudentReviewAssignment = null;
      console.warn('Could not refresh student review status from D1:', error.message);
      // Keep the current local playback/UI on network failure; the server
      // still validates replacement operations independently.
      return null;
    })
    .finally(() => {
      if (studentReviewCheckInFlight?.promise === promise) studentReviewCheckInFlight = null;
    });
  studentReviewCheckInFlight = {assignmentId, promise};
  return promise;
}
function syncStudentEmptyStage() {
  if (!isLmsStudent) return;
  const noAssignments = !!(cloudStorage && lmsClassTree &&
    !lmsClassTree.classes.some(course => (course.units || []).some(unit => unit.assignments?.length)));
  const empty = $('empty-stage');
  empty.querySelector('h2').textContent = noAssignments
    ? 'Nothing is assigned to you yet as a student.' : 'No video selected';
  empty.querySelector('p').innerHTML = noAssignments
    ? 'If you are a teacher, select <strong>Switch to Teacher mode</strong> in your account menu to start creating assignments.'
    : 'Upload your assignment video,<br>or choose an existing video from the list.';
  const textOnly=currentAssignment()?.video_response_required===false||currentAssignment()?.video_response_required===0;
  if(textOnly&&!noAssignments){empty.querySelector('h2').textContent='Written assignment';empty.querySelector('p').textContent='Save your writing as a private draft, then choose Submit assignment when ready.';}
  $('empty-import').hidden = noAssignments||textOnly;
}
function syncStudentUploadControls() {
  const uploadButton = $('student-upload'), recordButton = $('student-record');
  const closedLabel = $('record-upload-closed');
  if (!isLmsStudent || (studioTabbed()&&(studioKind==='lessons'||studioEmptyContext))) {
    uploadButton.hidden = recordButton.hidden = closedLabel.hidden = true;
    return;
  }
  const assignment = currentAssignment();
  const original = state?.submissions?.find(item => item.assignment_id === assignment?.id && !item.id.endsWith('-evaluated'));
  const closed = studentReviewClosed(assignment?.id, original);
  const timed = isTimedStudentAssignment() || Number(assignment?.quiz_question_count || 0) > 0;
  const scheduled=!!lmsAssignmentContext(assignment?.id)?.assignment?.scheduled;
  const noVideo=assignment?.video_response_required===false||assignment?.video_response_required===0;
  const historical=!!lmsAssignmentContext(assignment?.id)?.assignment?.historical_review;
  const disabled = !assignment || closed || timed || scheduled || noVideo || historical;
  const reason = scheduled ? 'This assignment is not available yet.' : timed ? 'Timed evaluations and quizzes use their own submission flow.'
    : closed ? ''
    : !assignment ? 'Choose an assignment first.' : 'Save or replace your assignment video.';
  for (const button of [uploadButton, recordButton, $('empty-import')]) {
    button.disabled = disabled;
    button.title = reason;
    button.setAttribute('aria-disabled', String(disabled));
  }
  // Hide both controls entirely when review is closed. Download stays.
  uploadButton.hidden = recordButton.hidden = closed || timed || scheduled || noVideo || historical;
  closedLabel.hidden = !closed || timed || scheduled || noVideo || historical;
  closedLabel.title = closed ? DEFAULT_CLOSED_TOOLTIP : '';
  $('empty-import').textContent = timed ? 'Upload disabled (timed)' : 'Upload your video';
  syncStudentEmptyStage();
  $('student-video-file').disabled = disabled;
  requestStudentReviewLockFromD1(assignment?.id);
}
function syncVideoDownloadControl(item) {
  const button = $('download-current-video');
  const enabled = !!item?.asset_id && !item.cleaned_at;
  if (cloudStorage) { syncReviewDownload(); return; }
  button.hidden = !enabled;
  button.disabled = !enabled;
}
function renderPlayer(view = buildSubmissionView()) {
  const item = view.submission, asset = assets.get(item?.asset_id);
  const publishedViewer = publishedPlayback(item);
  const name = isLmsStudent || publishedViewer ? currentAssignment()?.title || 'Your review studio' : item?.name || 'Your review studio';
  $('student-title').textContent = name;
  $('student-title').title = name;
  if (isLmsStudent) $('review-kicker').textContent = item ? 'YOUR SUBMISSION' : 'YOUR ASSIGNMENT';
  const showUploadedVideo = !!(cloudStorage && isLmsTeacher && !publishedViewer && item && item.recording_source === 'uploaded');
  const showContinuityWarning = showUploadedVideo && item.continuity_analysis_status === 'possible_discontinuity';
  $('submission-origin-indicators').hidden = !showUploadedVideo;
  $('submission-uploaded-video').hidden = !showUploadedVideo;
  $('submission-continuity-warning').hidden = !showContinuityWarning;
  $('student-status').textContent = item?.cleaned_at ? 'Cleaned up · text retained' : item?.published ? 'Published' : item?.status || 'Ready';
  // Match the student viewer's published-video heading and status while
  // retaining the teacher's class browser and navigation outside the player.
  if (cloudStorage && isLmsTeacher) $('student-status').hidden = !publishedViewer;
  $('student-status').classList.toggle('ready', ['Ready', 'Exported'].includes(item?.status));
  $('ready-review').disabled = !canExport(item) || reviewLocked(item) || ['Ready', 'Exported'].includes(item?.status);
  $('save-review').hidden = !(cloudStorage && isLmsTeacher && storage.lifecycle && item && !item.published);
  $('save-review').disabled = !item || !!item.published || !!teacherFeedbackTransition || publishingReviews.has(item?.id) || cloudReviewWrites.has(item?.id);
  $('publish-review').hidden = !!(cloudStorage && (isLmsStudent || item?.published));
  $('publish-review').disabled = !item || (!['Ready', 'Exported'].includes(item.status) || reviewLocked(item)) || !!item.published || publishingReviews.has(item.id);
  $('publish-review').textContent = item?.published ? 'Published' : 'Publish';
  if (cloudStorage && isLmsTeacher) {
    $('student-preview').closest('.preview-toggle').hidden = true;
    $('student-preview').checked = false;
    $('export').hidden = true;
    $('publish-review').hidden = !!item?.published;
    $('publish-review').disabled = !canExport(item) || reviewLocked(item) || !!feedbackDraft || (!item?.generic && !item?.in_progress_locked) || !!item?.published || publishingReviews.has(item?.id);
    $('publish-review').textContent = item?.published ? 'Published' : !item?.generic && !item?.in_progress_locked ? 'Must save before publish' : 'Publish';
  }
  if(storage.lifecycle && isLmsTeacher) {
    const lifecycleReview=storage.lifecycle.review(item)?.controller.snapshot();
    $('publish-review').disabled=!lifecycleReview?.canPublish ||
      ['local_pending','pending','blocked'].includes(item?.publication?.status);
    $('publish-review').textContent=['local_pending','pending','blocked'].includes(item?.publication?.status)?'Publication queued':'Publish';
    $('publish-review').title=lifecycleReview?.publishDisabledReason||'';
  }
  syncVideoDownloadControl(item);
  renderVideoPath(item);
  $('empty-stage').hidden = !!item;
  $('cleaned-stage').hidden = !item?.cleaned_at;
  $('cleaned-video').href = item?.cleaned_at ? '/evaluated-video/' + encodeURIComponent(item.id) : '#';
  $('cleaned-correction').textContent = item?.correction_subtitle || '';
  $('cleaned-correction').hidden = !item?.correction_subtitle;
  $('source-note').replaceChildren();
  if (asset?.direct_source && !item?.cleaned_at) $('source-note').append(document.createTextNode('Using a cached local playback copy.'));
  if (asset?.attribution?.source_url) {
    const link = element('a', '', 'Public demo · ' + (asset.attribution.creator || 'source attribution'));
    link.href = asset.attribution.source_url; link.target = '_blank'; link.rel = 'noopener'; $('source-note').append(link);
  }
  const enabled = !!item && !item.cleaned_at;
  $('play').disabled = !enabled;
  $('add-feedback').hidden = !!(cloudStorage && (!isLmsTeacher || publishedPlayback(item)));
  $('add-feedback').disabled = !enabled || reviewLocked(item) || !!teacherFeedbackTransition;
  $('student-preview').disabled = !enabled || (isLmsStudent && !item?.feedback?.length && !item?.correction);
  if (isLmsStudent) {
    syncStudentUploadControls();
    void renderPendingStudentUpload();
  }
  labelExportButtons();
  if (selectedAsset !== item?.asset_id) {
    feedbackHandoff.cancel();
    pausedAtFeedbackId = null;
    lastFeedbackPlaybackTime = 0;
    $('student-preview').checked = false; destroyPreview();
    clearMediaPlayer(video);
    hideCorrection(); video.pause(); markedIn = markedOut = null; looping = false;
    selectedAsset = item?.asset_id || null;
    authorizedReviewSource = null;
    $('expired-stage').hidden = true;
    $('download-older-video').hidden = true;
    if (selectedAsset && !item.cleaned_at) {
      const source = asset?.evaluated_version ? storage.evaluatedUrl(asset) : storage.mediaUrl(selectedAsset);
      if (source) video.src = source;
      else video.removeAttribute('src');
      // Recheck membership/permissions; R2 expiration does not invalidate locally cached bytes.
      if (cloudStorage && source && !String(selectedAsset).startsWith('local:') && navigator.onLine !== false) {
        const assetId = selectedAsset;
        // Reuse this existing playback permission check; Download adds no request.
        void storage.authorizeMedia(assetId).then(permission => {
          if (selectedAsset === assetId && video.getAttribute('src') === source && permission?.allowed !== false) {
            authorizedReviewSource = {assetId, source};
            syncReviewDownload();
          }
        }).catch(error => reportMediaUnavailable(error,assetId));
      }
      video.load();
      if (!source && cloudStorage && !asset?.evaluated_version) {
        void storage.bindPlayer(video,selectedAsset,{
          automatic:true,
          onDeferred: () => {
            if (selectedAsset === item.asset_id && !storage.getNoAutoDownload())
              $('download-older-video').hidden = false;
          },
          onError:error=>reportMediaUnavailable(error,item.asset_id)
        }).then(() => {if (selectedAsset === item.asset_id) updateTransport();});
      }
      if (!source && asset?.evaluated_version && !browserStorage) {
        void storage.cacheEvaluatedMedia(asset, url => {
          if (selectedAsset !== asset.id) return;
          video.src = url; video.load();
        }).catch(error => notify(error.message, true));
      }
    } else {video.removeAttribute('src'); video.load(); $('video-shell').style.removeProperty('--ar');}
  }
  if (cloudStorage && item && !item.cleaned_at && separateTimedManifest(item.timed_playback)) {
    const prompt = item.timed_playback;
    timedPlayback.load(item.id + ':' + item.asset_id + ':' + prompt.teacher_asset_id, prompt,
      () => storage.cachedPlaybackUrl(prompt.teacher_asset_id),
      {deferUntilPlay:storage.getNoAutoDownload()});
  } else if (timedPlayback.activeKey) timedPlayback.clear();
  updateTransport();
  syncStudentPreview(true);
  syncCorrectionControl();
}
// A selected timestamp and a playback-triggered pause are different states.
// Highlight the latter only while the main video is stopped at that marker.
function syncPausedFeedbackMarker() {
  const active = cloudStorage && video.paused && !showingCorrection &&
    (submission()?.feedback || []).some(item => item.id === pausedAtFeedbackId &&
      Math.abs(Number(item.start) - video.currentTime) < .15) ? pausedAtFeedbackId : null;
  for (const marker of $('timeline-markers').querySelectorAll('button[data-feedback-id]')) {
    const isActive = !!active && marker.dataset.feedbackId === String(active);
    marker.classList.toggle('is-playback-feedback', isActive);
    if (isActive) marker.setAttribute('aria-current', 'true');
    else marker.removeAttribute('aria-current');
  }
}
function renderSections(view = buildSubmissionView()) {
  $('timeline-markers').replaceChildren();
  for (const item of [...(view.submission?.feedback || [])].sort((a, b) => a.start - b.start)) {
    const label = `${clock(item.start)}${item.end > item.start ? '–' + clock(item.end) : ''}`;
    const marker = button(label, () => selectFeedback(item.id));
    marker.dataset.feedbackId = String(item.id);
    marker.setAttribute('aria-pressed', String(view.feedback?.id === item.id));
    $('timeline-markers').append(marker);
  }
  syncPausedFeedbackMarker();
  requestAnimationFrame(fitSofa);
}
function syncFeedbackClipPreview(clip) {
  const player = $('feedback-clip-video');
  const empty = $('feedback-clip-empty');
  const assetId = clip?.asset_id;
  const source = assetId && (!cloudStorage || String(assetId).startsWith('local:')) ? storage.mediaUrl(assetId) : '';
  if (player.dataset.asset !== (assetId || '')) {
    player.dataset.expiredVideo = '';
    empty.textContent = 'No video attached.';
  }
  // Keep the playback position when other parts of the editor re-render.
  // Clear the old clip immediately when the selected feedback changes.
  if (player.dataset.asset !== (assetId || '') || (source && player.getAttribute('src') !== source) || (!assetId && player.getAttribute('src'))) {
    clearMediaPlayer(player);
    player.pause();
    if (source) {
      player.src = source;
      player.dataset.asset = assetId;
      player.load();
    } else {
      player.removeAttribute('src');
      player.dataset.asset = '';
      player.load();
    }
  }
  player.hidden = !assetId;
  empty.hidden = !!assetId;
  if (!source && assetId && cloudStorage && player.dataset.asset !== assetId) {
    player.dataset.asset = assetId;
    void storage.bindPlayer(player,assetId,{onError:error=>{
      if (error?.status === 410 || error?.message === 'Video no longer available.') {
        expireFeedbackClip(assetId);
      } else notify(error.message,true);
    }}).then(() => {
      if (player.dataset.asset !== assetId || player.dataset.expiredVideo === 'true') return;
      player.hidden = false; empty.hidden = true;
    });
  }
}
function expireFeedbackClip(assetId) {
  const player = $('feedback-clip-video'), empty = $('feedback-clip-empty');
  if (!cloudStorage || !assetId || player.dataset.asset !== assetId) return;
  player.dataset.expiredVideo = 'true';
  player.pause();
  clearMediaPlayer(player);
  player.removeAttribute('src'); player.load();
  player.hidden = true;
  empty.textContent = 'Video not available.';
  empty.hidden = false;
}
$('feedback-clip-video').addEventListener('play', () => {
  const id = $('feedback-clip-video').dataset.asset;
  if (!cloudStorage || !id || String(id).startsWith('local:') || navigator.onLine === false) return;
  void storage.authorizeMedia(id).catch(error => {
    if (error?.status === 410 || error?.message === 'Video no longer available.') expireFeedbackClip(id);
  });
});
// A deliberate close is local to the currently viewed published submission.
let dismissedPublishedFeedbackId = null;
function clearPublishedFeedbackUi() {
  if (!cloudStorage || (!isLmsStudent && !isLmsTeacher)) return;
  dismissedPublishedFeedbackId = null;
  resetStudentFeedbackPanel({
    panel: $('feedback-panel'),
    workspace: document.querySelector('.workspace'),
    editor: $('feedback-editor'),
    empty: $('no-feedback'),
    note: $('feedback-note-display'),
    cancelPlayback: () => feedbackHandoff.cancel(),
    clearPreview: () => syncFeedbackClipPreview(null),
  });
}
function renderEditor(view = buildSubmissionView()) {
  if (keepOneSectionClip(state)) dirty();
  const item = view.feedback; $('no-feedback').hidden = !!item; $('feedback-editor').hidden = !item;
  // Update actions whenever feedback selection changes, including a new unsaved
  // teacher draft. render() is not called when beginTeacherFeedback opens a draft.
  // Only persisted or active draft feedback can be edited, and publication locks it.
  const canEditFeedback = !!item && !reviewLocked(view.submission) && !isLmsStudent;
  for (const id of ['editor-upload', 'editor-record', 'editor-library', 'remove-feedback']) {
    $(id).disabled = !canEditFeedback;
  }
  // Published reviews use the student read-only panel in both roles.
  const publishedViewer = publishedPlayback(view.submission);
  $('feedback-text-editor').hidden = publishedViewer || !!isLmsStudent;
  $('published-feedback-text').hidden = true; // Legacy teacher-only textarea; use the student text display.
  $('feedback-clip-edit-controls').hidden = publishedViewer || !!isLmsStudent;
  const note = String(item?.note || item?.clip_subtitle || item?.clips?.[0]?.subtitle || '');
  $('feedback-note-display').textContent = note;
  $('feedback-note-display').hidden = !publishedViewer || !note.trim();
  // Students see the published text response, never the instructor-only note.
  $('private-note').closest('details').hidden = publishedViewer || !!isLmsStudent;
  $('no-feedback').textContent = publishedViewer
    ? 'Press Play or select a timestamp to review your teacher’s feedback.'
    : 'Choose Add feedback to comment at the current video time, or select a timestamp below the seeker.';
  $('feedback-clip-empty').textContent = publishedViewer
    ? 'Text-only feedback · no signed video attached.'
    : 'No video clip attached. Record, upload, or choose a library clip below.';
  $('done-feedback').hidden = !(cloudStorage && isLmsTeacher && item && !publishedViewer);
  $('remove-feedback').hidden = !!(cloudStorage && reviewLocked(view.submission));
  $('feedback-save-library').hidden = !canEditFeedback || !item?.clips?.[0]?.asset_id;
  if (!item) {
    syncFeedbackClipPreview(null);
    return;
  }
  $('feedback-start').value = item.start.toFixed(2);
  $('feedback-note').value = item.note || '';
  $('published-feedback-note').value = item.note || item.clip_subtitle || item.clips?.[0]?.subtitle || '';
  $('private-note').value = item.private_note || '';
  $('attached-clips').replaceChildren();
  const clip = item.clips?.[0];
  $('feedback-clip-preview').hidden = publishedViewer && !clip?.asset_id;
  syncFeedbackClipPreview(clip);
  if (clip) {
    const card = element('div', 'attached-clip'); card.append(element('div', 'attached-clip-title', clip.title || 'Signed correction'));
    if (!reviewLocked(view.submission)) {
      const actions = element('div', 'row');
      actions.append(button('Remove clip', () => {
          if (feedbackDraft?.item === item) {item.clips = []; persistLifecycleTeacherDraft(); render(); return;}
          remember(); item.clips = []; touch(); dirty(); render();
        }));
      card.append(actions);
    }
    $('attached-clips').append(card);
  } else if (!publishedViewer) $('attached-clips').append(element('p', 'muted', view.submission?.cleaned_at ? 'Working media cleaned up. Timestamp and subtitle retained.' : 'Add a signed demonstration, a saved clip, or a written note.'));
  if (item.clip_subtitle && item.clip_subtitle !== item.note) $('attached-clips').append(element('p', 'muted', 'Clip subtitle: ' + item.clip_subtitle));
  syncCleanedControls(view.submission);
  if (publishedViewer || isLmsStudent) $('feedback-note').readOnly = true;
  $('editor-record').textContent = 'Record';
  $('editor-library').textContent = 'Add from Library';
  $('editor-upload').hidden = $('editor-record').hidden = $('editor-library').hidden = !!(cloudStorage && reviewLocked(view.submission));
}
function alignSubmissionToFolder() {
  if (!state) return;
  // A selected empty assignment is intentional, even if other assignments
  // have submissions in the all-classes sidebar.
  if (cloudStorage && isLmsStudent && state.session.assignment_id &&
      !state.submissions.some(item => item.assignment_id === state.session.assignment_id) &&
      lmsAssignmentContext(state.session.assignment_id)) {
    state.session.submission_id = null;
    state.session.feedback_id = null;
    return;
  }
  const visibleSubmissions = submissions();
  if (cloudStorage && isLmsStudent && lmsAssignmentContext(state.session.assignment_id)) {
    // Keep the selected assignment when its local submission becomes canonical.
    const own = visibleSubmissions.filter(item => item.assignment_id === state.session.assignment_id);
    if (own.some(item => item.id === state.session.submission_id)) return;
    if (own.length) {
      state.session.submission_id = own[0].id;
      state.session.feedback_id = null;
      selectedAsset = null;
      viewChanged();
      return;
    }
  }
  if (visibleSubmissions.some(item => item.id === state.session.submission_id)) return;
  const next = visibleSubmissions[0]?.id || null;
  if (state.session.submission_id === next) return;
  const previous = state.submissions.find(item => item.id === state.session.submission_id);
  if (previous && selectedAsset === previous.asset_id && video.readyState >= 1) {
    previous.position = Math.max(0, video.currentTime || 0); localPositions[previous.id] = previous.position;
  }
  state.session.submission_id = next;
  state.session.feedback_id = isLmsStudent || publishedPlayback(visibleSubmissions[0]) ? null : visibleSubmissions[0]?.feedback?.[0]?.id || null;
  selectedAsset = null; markedIn = markedOut = null; looping = false;
  viewChanged();
}
function assignmentDescriptionFallback(assignment) {
  return [assignment.instructions, assignment.description].find(value => typeof value === 'string' && value.trim()) || '';
}
function renderStudentAssignmentLanding() {
  const scheduledAssignment=lmsAssignmentContext(state?.session.assignment_id)?.assignment;
  const next=[scheduledAssignment?.response_policy?.next_change_at,scheduledAssignment?.closes_at,scheduledAssignment?.release_at].filter(value=>value!=null&&value>Date.now()).sort((a,b)=>a-b)[0];
  clearTimeout(policyTimer);if(next)policyTimer=setTimeout(()=>void refreshResponsePermissions(),Math.min(2147483647,Math.max(250,next-Date.now()+250)));
  const stage = $('review-stage');
  // Move the existing submission controls; their IDs, handlers and lock state
  // remain unchanged. Restore them before rebuilding the assignment landing.
  let submissionActions = $('student-submission-actions');
  if (!submissionActions) {
    submissionActions = element('span', 'video-transfer-actions student-submission-actions');
    submissionActions.id = 'student-submission-actions';
    submissionActions.append($('student-record'), $('student-upload'), $('record-upload-closed'));
  }
  submissionActions.hidden=false;
  const reviewActions = stage.querySelector(':scope > .stage-heading > .stage-actions');
  if (submissionActions.parentElement !== reviewActions) reviewActions.append(submissionActions);
  let landing = $('student-assignment-landing');
  if (!landing) {
    landing = element('section', 'student-assignment-landing');
    landing.id = 'student-assignment-landing';
    stage.append(landing);
  }
  const selectedAssignment = lmsAssignmentContext(state?.session.assignment_id);
  const isQuiz = Number(selectedAssignment?.assignment.quiz_question_count || 0) > 0;
  const isTimed = selectedAssignment?.assignment.extra_time_seconds != null;
  const special = isTimed || isQuiz;
  const timedReview = !!(cloudStorage && isLmsStudent && selectedAssignment && isTimed &&
    !isQuiz && !selectedAssignment.assignment.scheduled && submission() && !studentAssignmentDetailsOpen);
  const combined = !!(cloudStorage && isLmsStudent && selectedAssignment && !special && submission());
  const show = !!(cloudStorage && isLmsStudent && selectedAssignment &&
    (selectedAssignment.assignment.historical_review || combined || timedReview || studentAssignmentDetailsOpen || !submission() || isQuiz));
  landing.hidden = !show;
  stage.classList.toggle('student-assignment-combined', combined);
  stage.classList.toggle('student-assignment-active', show && !combined && !timedReview);
  stage.classList.toggle('student-assignment-timed', show && special && !timedReview);
  landing.classList.toggle('timed-review-description', timedReview);
  clearStudentAssignmentReview(landing);
  if (!show) return;
  const context = selectedAssignment;
  for (const player of landing.querySelectorAll('video')) {
    player.pause();
    clearMediaPlayer(player);
  }
  landing.replaceChildren();
  if(context.assignment.historical_review){
    submissionActions.hidden=true;
    void mountStudentAssignmentReview(landing,context.assignment,storage);
    return;
  }
  // In timed playback the existing review shell already contains both videos.
  // Append only the optional description below it, never a second player.
  if (timedReview) {
    const description = element('div','assignment-description student-rich-description');
    landing.append(description);
    renderVideoTextContent(stage, {
      videoNodes: [stage.querySelector(':scope > .video-fit'), stage.querySelector(':scope > .transport')],
      hasVideo: true, manageVideoVisibility: false, textSection: landing, textBody: description,
      nodes: context.assignment.description_rich, storage, notify, fallback: assignmentDescriptionFallback(context.assignment)
    });
    return;
  }
  if(context.assignment.response_policy){
    const policy=context.assignment.response_policy;
    if(policy.history_only){const notice=element('p','assignment-update-notice','This assignment is historical. Your previous work has been retained.');landing.append(notice);if(policy.applicable_assignment_id)landing.append(button('Open current assignment',()=>applyAssignmentSelection(policy.applicable_assignment_id)));}
    else if(context.assignment.replacement_group_id)landing.append(element('p','assignment-update-notice',context.assignment.replaces_assignment_id?'Your teacher updated this assignment. Complete these instructions.':policy.complete?'Your original submission still satisfies this assignment. No updated submission is required.':'Your teacher updated this assignment. You can continue the original instructions.'));
    if(policy.complete)landing.append(element('p','muted','Required response components submitted.'));
  }
  const originalHeading = combined ? element('h2', '', 'Original assignment') : null;
  if (originalHeading) {
    landing.append(originalHeading);
  } else {
    const heading = element('header', 'stage-heading student-assignment-heading');
    const title = element('div');
    title.append(element('p', 'eyebrow', context.course.name + ' / ' + context.unit.title),
      element('h1', '', context.assignment.title || 'Assignment'));
    heading.append(title, submissionActions);
    landing.append(heading);
  }
  if(context.assignment.scheduled){
    submissionActions.hidden=true;
    landing.append(element('p','muted','Available starting '+displayScheduleDate(context.assignment.release_at,context.course.schedule_timezone||'UTC')+'.'));
  } else {
    submissionActions.hidden=false;
  }
  if(context.assignment.text_response_required && !context.assignment.quiz_question_count){
    const writing=element('section','written-response');
    landing.append(writing);
    void mountWrittenResponse(writing,{
      assignment:context.assignment,
      accountId:storage.user.id,
      request:(...args)=>storage.request(...args),
      studentResponseStore:storage.studentResponseStore
    });
  }
  const assignmentDescription=element('div','assignment-description student-rich-description');
  const assignmentVideoNodes = [];
  const displayDescription = (hasVideo = !!context.assignment.video_asset_id && !timed) => renderVideoTextContent(landing,{
    videoNodes: assignmentVideoNodes, hasVideo,
    textSection: assignmentDescription, nodes: context.assignment.description_rich,storage,notify,
    fallback: assignmentDescriptionFallback(context.assignment)
  });
  const timed = context.assignment.extra_time_seconds !== null && context.assignment.extra_time_seconds !== undefined;
  if (context.assignment.quiz_question_count > 0) {
    const quizRoot = element('section', 'student-quiz-root');
    // The quiz owns every control and question checkpoint inside this slot.
    assignmentVideoNodes.push(quizRoot);
    displayDescription(true);
    void mountStudentQuiz(quizRoot, context.assignment, storage);
    return;
  }
  if (context.assignment.video_asset_id && !timed) {
    const assetId = context.assignment.video_asset_id;
    const lessonVideo = document.createElement('video');
    lessonVideo.controls = true;
    lessonVideo.preload = 'metadata';
    lessonVideo.playsInline = true;
    lessonVideo.style.cssText = 'display:block;width:100%;max-width:780px;max-height:55vh;margin:16px 0;border-radius:10px;background:#111';
    placeContentPanel(landing, {nodes: [lessonVideo]});
    assignmentVideoNodes.push(lessonVideo, attachPlaybackSpeedControls(lessonVideo));
    if(storage.authorizeMedia)mountMediaAvailability(landing,assetId,storage,lessonVideo);
    // Auto-download obeys the student's device retention preference. An
    // older lesson can still be requested explicitly without re-enabling
    // automatic downloads for other old videos.
    void storage.bindPlayer(lessonVideo,assetId,{
      automatic:true,
      onError:error => notify('Lesson video unavailable: '+error.message,true)
    });
  }
  const content = displayDescription();
  if (originalHeading && !content.hasVideo && !content.hasText) {
    originalHeading.remove();
    landing.hidden = true;
  }
  const actions = element('div', 'stage-actions');
  if (timed) {
    if (!context.assignment.video_asset_id) {
      landing.append(element('p', 'timed-attempt-status',
        'The teacher video is still synchronizing. You can start this timed evaluation once the video is ready.'));
      return;
    }
    const attempt = context.assignment.evaluation_attempt;
    if (!attempt&&!context.assignment.class_blobs&&!context.assignment.response_policy?.history_only) {
      // A teacher reset invalidates any pending recording from the previous attempt.
      const assignmentId = context.assignment.id;
      void storage.pendingSubmission(assignmentId).then(file => {
        if (file?.evaluationAttemptId) return storage.clearPendingEvaluation(assignmentId);
      }).catch(error => console.warn('Could not clear prior timed recording:', error.message));
    }
    const maxAttempts = Math.max(1, Number(context.assignment.max_attempts) || 1);
    const usedAttempts = Number(attempt?.attempt_count) || 0;
    landing.append(element('p', 'timed-attempt-count', `Attempts used: ${usedAttempts} of ${maxAttempts}`));
    if (attempt) {
      landing.append(element('p', 'timed-attempt-status', attempt.status === 'submitted'
        ? 'Your timed evaluation has been submitted.'
        : 'Your evaluation was started. Retry a saved upload below, or start a new attempt if any remain.'));
      if (attempt.status === 'started') {
        const assignmentId = context.assignment.id;
        void storage.pendingSubmission(assignmentId).then(file => {
          if (file?.evaluationAttemptId !== context.assignment.evaluation_attempt?.id ||
              state?.session.assignment_id !== assignmentId || !landing.isConnected) return;
          const retry = button('Retry saved evaluation upload', () => {void uploadStudentVideo(file, file.evaluationAttemptId).catch(() => {});}, 'primary small');
          actions.append(retry);
        }).catch(error => console.warn('Timed evaluation recovery:', error.message));
      }
    }
    if(context.assignment.class_blobs){
      // The old attempt API no longer exists. Do not start a recording or
      // fabricate an attempt without server-enforced limits and a durable claim.
      landing.append(element('p','timed-attempt-status','Timed evaluation is temporarily unavailable. Any existing recording remains saved on this device.'));
      void storage.pendingSubmission(context.assignment.id).then(file=>{
        if(file?.evaluationAttemptId&&landing.isConnected&&state?.session.assignment_id===context.assignment.id)
          actions.append(videoDownloadButton({filename:file.name,getBlob:async()=>file,notify}));
      }).catch(()=>{});
    }else if (usedAttempts < maxAttempts && !context.assignment.submission?.published && !context.assignment.submission?.locked) {
      const start = button('Start evaluation', () => {
        start.disabled = true;
        void startTimedEvaluation({assignment:context.assignment, storage,
          onClaim: async (next, removedAssetIds) => {
            context.assignment.evaluation_attempt = next;
            context.assignment.submission = null;
            await storage.clearPendingEvaluation(context.assignment.id);
            for (const id of removedAssetIds) await storage.evictMedia(id);
            await refreshLmsNavigation();
            const fresh = await storage.loadWorkspace(); applyWorkspace(fresh); render(); viewChanged();
          },
          onSubmit: async (file, attemptId) => {
            if (!await uploadStudentVideo(file, attemptId)) throw new Error('The evaluation was not submitted.');
          },
          onCancel: () => {start.disabled=false;},
          onError: error => {start.disabled=false; console.error('Timed evaluation:', error); void refreshCloudWorkspace();},
        }).catch(error => {start.disabled=false; notify(error.message, true);});
      }, 'primary small');
      actions.append(start);
    }
    // The timed launch screen and recording dialog retain their existing design.
    landing.append(actions); return;
  }
  // Record/Upload live in the assignment header; Download remains below.

}
// Reuse the full-workspace welcome panel for either mode. Membership, not
// assignment count, determines whether the user has any classes in this mode.
function emptyClassesMode() {
  if (!cloudStorage || !lmsDashboard) return null;
  if (isLmsTeacher && !studioLibraryEntry && !studioDraftTarget && lmsDashboard.classes_teaching?.length === 0) return 'teacher';
  if (isLmsStudent && lmsDashboard.classes_participating?.length === 0) return 'student';
  return null;
}
function syncWrittenReviewPanel(){
  let pane=$('written-review-panel');
  const context=lmsAssignmentContext(state?.session.assignment_id);
  const show=cloudStorage&&isLmsTeacher&&context&&(!studioTabbed()||studioKind==='assignments')&&!unitDiscussionContext&&!context.assignment?.class_blobs&&!studioLibraryEntry&&!studioDraftTarget;
  const writtenOnly=!!(show&&context.assignment.text_response_required&&!context.assignment.video_response_required&&!Number(context.assignment.quiz_question_count)&&!state.submissions.some(row=>row.assignment_id===context.assignment.id&&row.asset_id));
  document.body.classList.toggle('written-only-review',writtenOnly);
  if(!show){if(pane)pane.hidden=true;return;}
  if(!pane){pane=element('section','written-review-panel');pane.id='written-review-panel';document.querySelector('.workspace').after(pane);}
  pane.hidden=false;
  const workspace=document.querySelector('.workspace');if(writtenOnly&&pane.parentNode!==workspace)workspace.append(pane);else if(!writtenOnly&&pane.parentNode===workspace)workspace.after(pane);
  const key=String(context.assignment.id);
  if(pane.dataset.assignmentId===key)return;
  pane.dataset.assignmentId=key;pane.replaceChildren();
  const refresh=button('Refresh written responses',()=>void refreshWithReleaseCheck(()=>{pane.dataset.assignmentId='';syncWrittenReviewPanel();}));pane.append(refresh);
  void mountWrittenReviews(pane,{assignmentId:key,accountId:storage.user.id,request:(...args)=>storage.request(...args)});
}
function render() {
  syncTeacherContentPanel();
  storage?.lifecycle?.renderControls({assignmentId:state?.session.assignment_id});
  syncWrittenReviewPanel();
  const emptyMode = emptyClassesMode();
  $('studio-empty-content').hidden=true;
  const welcome = $('teacher-empty-classes');
  welcome.hidden = !emptyMode;
  $('video-path').hidden = !!emptyMode;
  if (emptyMode && unitDiscussion) {unitDiscussion.destroy(); unitDiscussion = null;}
  if (emptyMode) {
    welcome.querySelector('p').innerHTML = emptyMode === 'teacher'
      ? 'You are currently in Teacher mode. If you are a teacher, click on <strong>Classes</strong> and start creating teaching material.<br><br>If you are a student, select <strong>Switch to Student mode</strong> in your account menu to view the classes you are taking.'
      : 'You are currently in Student mode. You are not part of any class as a student.<br><br>If you are a teacher, select <strong>Switch to Teacher mode</strong> in your account menu to start creating assignments.';
    document.querySelector('.workspace').classList.remove('with-feedback');
    $('submission-view').hidden = true;
    $('video-list-panel').hidden = true;
    $('review-stage').hidden = true;
    $('unit-discussion').hidden = true;
    $('feedback-panel').hidden = true;
    document.querySelector('.workspace').classList.add('teacher-empty-workspace');
    video.pause();
    return;
  }
  document.querySelector('.workspace').classList.remove('teacher-empty-workspace');
  syncEvaluatedControls();
  syncStudentUploadControls();
  if (keepOneSectionClip(state)) dirty();
  if(!studioTabbed()||(!studioEmptyContext&&studioKind==='assignments'))alignSubmissionToFolder(); applyPreferences();
  if(studioTabbed()&&studioEmptyContext&&!studioDraftTarget&&!studioLibraryEntry){
    if(unitDiscussion){unitDiscussion.destroy();unitDiscussion=null;}
    clearPublishedFeedbackUi();clearTeacherQuizSheet();video.pause();correctionVideo.pause();clearMediaPlayer(video);
    const workspace=document.querySelector('.workspace');workspace.classList.remove('with-feedback','unit-discussion-active');
    for(const id of ['submission-view','review-stage','feedback-panel','unit-discussion'])$(id).hidden=true;
    $('video-list-panel').hidden=false;
    const empty=$('studio-empty-content');empty.hidden=false;empty.textContent=studioKind==='lessons'?'No lessons available in this unit':'No assignments available in this unit';
    renderProgress();renderTeacherClassPath();if (!isLmsStudent) applyShortcutLabels();return;
  }
  // A server-confirmed publication switches the teacher out of editing and
  // into the same read-only viewer used for student playback.
  if (cloudStorage && isLmsTeacher && publishedPlayback()) {
    if (teacherFeedbackOpen) {
      state.session.feedback_id = null;
      feedbackHandoff.cancel();
    }
    teacherFeedbackOpen = false;
    feedbackDraft = null;
  }
  if (cloudStorage && isLmsTeacher && !teacherFeedbackOpen && !publishedPlayback()) state.session.feedback_id = null;
  const view = buildSubmissionView();
  const pendingOverlay=$('replacement-pending-overlay');
  if(pendingOverlay)pendingOverlay.remove();
  if(cloudStorage && isLmsTeacher && view.submission?.replacement_pending) {
    const stage=$('review-stage');
    $('submission-view').hidden=true;
    $('video-list-panel').hidden=false;
    $('unit-discussion').hidden=true;
    $('feedback-panel').hidden=true;
    document.querySelector('.workspace').classList.remove('with-feedback');
    stage.hidden=false;
    stage.style.position='relative';
    const overlay=element('div','','Replacement pending');
    overlay.id='replacement-pending-overlay';
    overlay.setAttribute('role','status');
    overlay.style.cssText='position:absolute;inset:0;z-index:20;display:flex;align-items:center;justify-content:center;background:var(--surface,#171b22);font-size:1.25rem;font-weight:600';
    stage.append(overlay);
    video.pause();
    renderProgress(view);renderTeacherClassPath();if (!isLmsStudent) applyShortcutLabels();
    return;
  }
  syncVideoDownloadControl(view.submission);
  if (submissionMode && isLmsTeacher) { renderSubmissionView(); if (!isLmsStudent) applyShortcutLabels(); return; }
  $('submission-view').hidden = true;
  $('video-list-panel').hidden = false;
  const workspace = document.querySelector('.workspace');
  const blobAssignmentCtx = cloudStorage && !unitDiscussionContext && state?.session.assignment_id
    ? lmsAssignmentContext(state.session.assignment_id)
    : null;
  const useUnifiedAssignmentThread = Boolean(
    blobAssignmentCtx?.assignment?.class_blobs &&
    (isLmsTeacher || (!isTimedStudentAssignment() && !Number(blobAssignmentCtx.assignment.quiz_question_count || 0)))
  );
  const useLibraryDiscussion = Boolean(studioLibraryEntry && isLmsTeacher);
  const useDraftDiscussion = Boolean(studioDraftTarget && isLmsTeacher);
  const unifiedThreadActive = Boolean(useLibraryDiscussion || useDraftDiscussion || unitDiscussionContext || useUnifiedAssignmentThread);
  workspace.classList.toggle('unit-discussion-active', unifiedThreadActive);
  if (unifiedThreadActive) {
    clearPublishedFeedbackUi();
    clearTeacherQuizSheet();
    workspace.classList.remove('with-feedback');
    $('review-stage').hidden = true; $('feedback-panel').hidden = true; $('unit-discussion').hidden = false;
    renderProgress(view); renderTeacherClassPath();
    if (useLibraryDiscussion) {
      renderLibraryDiscussion();
    } else if (useDraftDiscussion) {
      renderDraftDiscussion();
    } else if (useUnifiedAssignmentThread) {
      renderAssignmentDiscussion(blobAssignmentCtx);
    } else {
      renderUnitDiscussion();
    }
    if (!isLmsStudent) applyShortcutLabels();
    return;
  }
  if (unitDiscussion) {unitDiscussion.destroy(); unitDiscussion = null;}
  $('unit-discussion').hidden = true;
  $('review-stage').hidden = false;
  // Show the assignment landing before any video/editor rendering: empty assignments
  // have no playable submission and must not depend on player initialization.
  if (cloudStorage && isLmsStudent && lmsAssignmentContext(state?.session.assignment_id) &&
      (lmsAssignmentContext(state.session.assignment_id)?.assignment.historical_review || !view.submission || (studentAssignmentDetailsOpen &&
        (isTimedStudentAssignment() || Number(currentAssignment()?.quiz_question_count || 0) > 0)))) {
    clearPublishedFeedbackUi();
    renderProgress(view);
    renderStudentAssignmentLanding();
    // The video player normally updates the class/unit/assignment breadcrumb.
    // Empty assignments skip the player, so refresh the breadcrumb explicitly.
    renderTeacherClassPath();
    if (!isLmsStudent) applyShortcutLabels();
    return;
  }
  const selectedQuiz = cloudStorage && isLmsTeacher ? lmsAssignmentContext(state?.session.assignment_id)?.assignment : null;
  if (selectedQuiz && Number(selectedQuiz.quiz_question_count || 0) > 0) {
    video.pause(); correctionVideo.pause();
    $('feedback-panel').hidden = true;
    renderProgress(view); renderTeacherClassPath(); showTeacherQuizSheet(selectedQuiz); if (!isLmsStudent) applyShortcutLabels();
    return;
  }
  clearTeacherQuizSheet();
  renderStudentAssignmentLanding();
  const publishedHasFeedback = publishedPlayback(view.submission) && hasPublishedStudentFeedback(view.submission);
  if (cloudStorage && (isLmsStudent || publishedPlayback(view.submission)) && !publishedHasFeedback) clearPublishedFeedbackUi();
  if (dismissedPublishedFeedbackId !== view.submission?.id) dismissedPublishedFeedbackId = null;
  const permanentFeedback = !!(cloudStorage && view.submission &&
    ((isLmsTeacher && teacherFeedbackOpen && view.feedback) ||
     (publishedHasFeedback && dismissedPublishedFeedbackId !== view.submission.id)));
  $('feedback-panel').hidden = !permanentFeedback;
  workspace.classList.toggle('with-feedback', permanentFeedback);
  $('close-feedback').hidden = false;
  renderProgress(view); renderPlayer(view); renderSections(view); renderEditor(view); if (!isLmsStudent) applyShortcutLabels(); syncEvaluatedControls(view.submission);
  if (cloudStorage) {
    const locked = reviewLocked(view.submission);
    for (const id of ['feedback-start', 'feedback-note', 'private-note']) $(id).readOnly = locked;
    if (locked && !permanentFeedback) hideFeedback();
    $('student-preview').disabled ||= locked;
  }
}
function syncEditedStudioItem(saved) {
  const updated = saved?.item;
  if (!updated) return;
  for (const course of lmsClassTree?.classes || []) {
    for (const unit of course.units || []) {
      for (const list of [unit.lessons, unit.assignments]) {
        const match = (list || []).find(item => item.id === updated.id);
        if (!match) continue;
        match.title = updated.title;
        match.publication_state = updated.publication_state;
        match.starts_at = updated.starts_at ?? match.starts_at;
        match.asset_id = updated.asset_id ?? null;
        if ('video_asset_id' in match) match.video_asset_id = updated.asset_id ?? null;
        if ('description_rich' in match) match.description_rich = updated.description;
        else match.description = updated.description;
        if (Array.isArray(updated.comments)) match.comments = updated.comments;
      }
    }
  }
  const lessonMatch = unitLessons.find(item => item.id === updated.id);
  if (lessonMatch) {
    lessonMatch.title = updated.title;
    lessonMatch.publication_state = updated.publication_state;
    lessonMatch.asset_id = updated.asset_id ?? null;
    lessonMatch.description = updated.description;
    if (Array.isArray(updated.comments)) lessonMatch.comments = updated.comments;
  }
  renderProgress();
  renderTeacherClassPath();
}
function chooseStudioFeedbackLibrary(onChoose){
  openSharedResponseLibrary({select:true,onChoose:entry=>{
    if(entry.job_id||String(entry.asset_id||'').startsWith('local:')){notify('Wait for the Library response to finish synchronizing.',true);return;}
    onChoose({...entry,note:flattenLessonText(entry.description).trim()});
  }});
}
function saveStudioFeedbackLibrary(clip,note){
  openSharedResponseLibrary({initial:{title:clip.title||'',asset_id:clip.asset_id,
    description:note?[{type:'p',children:[{type:'text',text:note}]}]:[]}});
}
function renderUnitDiscussion() {
  if (unitDiscussion) {unitDiscussion.destroy(); unitDiscussion = null;}
  const root = $('unit-discussion');
  const fromClasses = Boolean(pendingStudioFromClasses && isLmsTeacher);
  pendingStudioFromClasses = false;
  unitDiscussion=mountUnitDiscussion(root,{
    entry:selectedUnitLesson,isTeacher:!!isLmsTeacher,userId:lmsUser?.id,storage,
    onItemUpdated:syncEditedStudioItem,onReviewCounts:teacherReviewCountsChanged,fromClasses,onNavigateBack:navigateBackFromDiscussion,
    chooseFeedbackLibrary:chooseStudioFeedbackLibrary,saveFeedbackLibrary:saveStudioFeedbackLibrary,getFeedbackShortcuts:()=>state?.session?.shortcuts
  });
  if(typeof studioLiveSync!=='undefined')studioLiveSync?.targetChanged?.();
}
function renderAssignmentDiscussion(context) {
  if (unitDiscussion) {unitDiscussion.destroy(); unitDiscussion = null;}
  const root = $('unit-discussion');
  const assignment = context.assignment;
  const entry = {
    ...assignment,
    asset_id: assignment.video_asset_id || assignment.asset_id || null,
    description: assignment.description_rich || assignment.description || [],
    is_assignment: true,
    comments_private: true,
    class_blobs: true
  };
  const fromClasses = Boolean(pendingStudioFromClasses && isLmsTeacher);
  pendingStudioFromClasses = false;
  unitDiscussion = mountUnitDiscussion(root, {
    entry,
    isTeacher: !!isLmsTeacher,
    userId: lmsUser?.id,
    storage,
    onItemUpdated: syncEditedStudioItem,
    onReviewCounts: teacherReviewCountsChanged,
    chooseFeedbackLibrary:chooseStudioFeedbackLibrary,saveFeedbackLibrary:saveStudioFeedbackLibrary,getFeedbackShortcuts:()=>state?.session?.shortcuts,
    fromClasses,
    onNavigateBack: navigateBackFromDiscussion
  });
  if(typeof studioLiveSync!=='undefined')studioLiveSync?.targetChanged?.();
}
async function saveLibraryEntryContent(patch) {
  if (!studioLibraryEntry?.id) throw new Error('Library entry is unavailable.');
  if(studioBlobLibrary){
    const next=patchLibraryEntryContent(studioBlobDocument,patch,{nodeId:requestedLibraryNode});
    const result=await studioBlobLibrary.save(next);
    studioBlobDocument=await studioBlobLibrary.get(next.id);
    studioLibraryEntry=projectBlobLibraryNode(studioBlobDocument);
    if(result.error)notify('Saved locally: '+result.error.message,true);
    else if(result.status==='pending')notify('Saved locally; Library sync pending.');
    return {item:studioLibraryEntry};
  }
  const path = '/api/teaching-library/' + encodeURIComponent(studioLibraryEntry.id);
  const nextTitle = patch.title !== undefined ? patch.title : studioLibraryEntry.title;
  const nextDescription = patch.description !== undefined ? patch.description : (studioLibraryEntry.description || []);
  const nextAssetId = patch.asset_id !== undefined ? patch.asset_id : (studioLibraryEntry.asset_id ?? null);
  const nextComments = patch.comments !== undefined ? patch.comments : (studioLibraryEntry.comments || []);
  const body = {
    content_revision_id: studioLibraryEntry.content_revision_id,
    content: {
      title: nextTitle,
      description: nextDescription,
      asset_id: nextAssetId,
      comments: nextComments,
      ...(studioLibraryEntry.library_type === 'assignment'
        ? {assignment: studioLibraryEntry.assignment || {}, assessment: studioLibraryEntry.assessment || undefined}
        : {})
    }
  };
  const impact = await storage.request(path + '/edit-impact');
  if (impact?.conflicts?.length) {
    throw new Error('Resolve pending assignment replacements before saving this Library entry.');
  }
  if (impact?.assignments?.length) {
    const names = impact.assignments.map(row => `${row.assignment_title} (${row.unit_title} · ${row.class_name})`).join('\n');
    if (!window.confirm(`Students have started this linked assignment. Saving creates a new version in:\n${names}\n\nContinue?`)) {
      throw new Error('Save canceled.');
    }
    body.edit_impact_token = impact.token;
  }
  const result = await storage.request(path, {
    method: 'PATCH',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(body)
  });
  studioLibraryEntry = {
    ...studioLibraryEntry,
    content_revision_id: result.content_revision_id || studioLibraryEntry.content_revision_id,
    title: result.content?.title ?? nextTitle,
    description: result.content?.description ?? nextDescription,
    asset_id: result.content?.asset_id ?? nextAssetId,
    comments: result.content?.comments ?? nextComments,
    ...(result.content?.assessment ? {assessment: result.content.assessment} : {})
  };
  notifyLibraryUpdated(studioLibraryEntry.id, studioLibraryEntry.content_revision_id);
  return {item: studioLibraryEntry};
}
const librarySyncChannel = typeof BroadcastChannel === 'function'
  ? new BroadcastChannel('clipresponse:teaching-library:sync')
  : null;
function notifyLibraryUpdated(entryId, contentRevisionId = null) {
  try { librarySyncChannel?.postMessage({type: 'library-updated', entryId, content_revision_id: contentRevisionId}); } catch {}
}
if (librarySyncChannel) {
  librarySyncChannel.onmessage = event => {
    if (event?.data?.type !== 'library-updated') return;
    if (studioBlobLibrary) return;
    if (!studioLibraryEntry?.id || (event.data.entryId && event.data.entryId !== studioLibraryEntry.id)) return;
    void storage.request('/api/teaching-library/' + encodeURIComponent(studioLibraryEntry.id))
      .then(fresh => {
        if (!fresh?.id || studioLibraryEntry?.id !== fresh.id) return;
        studioLibraryEntry = fresh;
        renderLibraryDiscussion();
        renderProgress();
        renderTeacherClassPath();
      })
      .catch(() => {});
  };
}
storage.onTeacherClassUpdated = () => {
  if (!isLmsTeacher || studioLibraryEntry || studioTransition) return;
  if (studioDraftTarget) {
    const target = {
      itemId: studioDraftTarget.item?.id || null,
      classId: studioDraftTarget.course?.id || null,
      unitId: studioDraftTarget.unit?.id || null
    };
    void storage.findTeacherDraftTarget(target).then(found => {
      if (!found || !studioDraftTarget || studioDraftTarget.item?.id !== found.item?.id) return;
      studioDraftTarget = found;
      const item=found.item;
      if(!unitDiscussion?.updateEntryComments?.({...item,class_id:found.course?.id,
        asset_id:item.video_asset_id||item.asset_id||null,description:item.description_rich||item.description||[],
        comments_private:found.kind==='assignment'||Boolean(item.comments_private)}))renderDraftDiscussion();
      renderProgress();
      renderTeacherClassPath();
    }).catch(() => {});
    return;
  }
  void storage.loadTeacherClassBlobs({sync: false}).then(teacherData => {
    if (!teacherData || studioDraftTarget || studioLibraryEntry || studioTransition) return;
    lmsDashboard = {...(lmsDashboard || {}), content_lifecycle_active: true, class_blobs_teacher: true, classes_teaching: teacherData.classes_teaching};
    lmsClassTree = {classes: teacherData.classes_teaching};
    if (state) {
      state = {
        ...state,
        unit_lessons: teacherData.unit_lessons || [],
        videos: [...(teacherData.videos || []), ...((state.videos || []).filter(v => !v.class_blobs))]
      };
    }
    renderProgress();
    renderTeacherClassPath();
    if (unitDiscussion && state) {
      const activeId = activeLessonId();
      const updatedEntry = activeId ? (state.unit_lessons || []).find(item => item.id === activeId) : null;
      if (updatedEntry && !unitDiscussion.updateEntryComments?.(updatedEntry)) renderUnitDiscussion();
    }
  }).catch(() => {});
};
function renderLibraryDiscussion() {
  if (unitDiscussion) {unitDiscussion.destroy(); unitDiscussion = null;}
  const root = $('unit-discussion');
  const entry = {
    ...studioLibraryEntry,
    is_library_entry: true,
    is_assignment: studioLibraryEntry.library_type === 'assignment',
    video_asset_id: studioLibraryEntry.asset_id || null,
    comments_private: studioLibraryEntry.library_type === 'assignment'
  };
  const backHref = studioBlobLibrary?'/library?type='+requestedLibraryWorkspace:libraryUrl(studioLibraryEntry.library_type === 'assignment' ? 'assignment' : 'unit');
  pendingStudioFromLibrary = false;
  unitDiscussion = mountUnitDiscussion(root, {
    entry,
    isTeacher: true,
    userId: lmsUser?.id,
    storage,
    entries: [],
    backHref,
    backLabel: 'Back to Library',
    onNavigateBack: navigateBackFromDiscussion,
    chooseFeedbackLibrary:chooseStudioFeedbackLibrary,saveFeedbackLibrary:saveStudioFeedbackLibrary,getFeedbackShortcuts:()=>state?.session?.shortcuts,
    onSaveLibraryContent: studioBlobLibrary?saveLibraryEntryContent:null,
    onSaveLibraryComments: nextComments => saveLibraryEntryContent({comments: nextComments})
  });
}
function syncEditedDraftItem(saved) {
  const updated = saved?.item;
  if (!updated || !studioDraftTarget) return;
  studioDraftTarget = {
    ...studioDraftTarget,
    item: {
      ...studioDraftTarget.item,
      title: updated.title,
      publication_state: updated.publication_state,
      starts_at: updated.starts_at ?? studioDraftTarget.item.starts_at,
      asset_id: updated.asset_id ?? null,
      video_asset_id: updated.asset_id ?? null,
      description: updated.description,
      description_rich: updated.description,
      comments: Array.isArray(updated.comments) ? updated.comments : (studioDraftTarget.item.comments || [])
    }
  };
  renderProgress();
  renderTeacherClassPath();
}
function renderDraftDiscussion() {
  if (unitDiscussion) {unitDiscussion.destroy(); unitDiscussion = null;}
  const root = $('unit-discussion');
  const item = studioDraftTarget.item;
  const isAssignment = studioDraftTarget.kind === 'assignment';
  const entry = {
    ...item,
    asset_id: item.video_asset_id || item.asset_id || null,
    description: item.description_rich || item.description || [],
    comments: Array.isArray(item.comments) ? item.comments : [],
    is_assignment: isAssignment,
    comments_private: isAssignment ? true : Boolean(item.comments_private),
    class_blobs: true
  };
  const fromClasses = Boolean(pendingStudioFromClasses && isLmsTeacher);
  pendingStudioFromClasses = false;
  unitDiscussion = mountUnitDiscussion(root, {
    entry,
    isTeacher: true,
    userId: lmsUser?.id,
    storage,
    onItemUpdated: syncEditedDraftItem,
    chooseFeedbackLibrary:chooseStudioFeedbackLibrary,saveFeedbackLibrary:saveStudioFeedbackLibrary,getFeedbackShortcuts:()=>state?.session?.shortcuts,
    fromClasses,
    isDraftIsolated: true,
    onExitDraftMode: exitStudioDraftMode,
    onNavigateBack: navigateBackFromDiscussion
  });
}
async function exitStudioDraftMode() {
  if (!studioDraftTarget) return;
  const previousItemId = studioDraftTarget.item?.id || null;
  const previousKind = studioDraftTarget.kind || 'assignments';
  studioDraftTarget = null;
  if (unitDiscussion) {unitDiscussion.destroy(); unitDiscussion = null;}
  try {
    const teacherData = await storage.loadTeacherClassBlobs({sync: !studioConnectivity.isOffline()});
    lmsDashboard = {
      ...(lmsDashboard || {}),
      content_lifecycle_active: true,
      class_blobs_teacher: true,
      classes_teaching: teacherData.classes_teaching
    };
    lmsClassTree = {classes: teacherData.classes_teaching};
    unitLessons = teacherData.unit_lessons || [];
    if (state) state.assignments = teacherData.assignments || [];
    if (skippedOperationalStateOnBoot) {
      skippedOperationalStateOnBoot = false;
      const fullWorkspace = await storage.loadWorkspace();
      if (fullWorkspace?.state) {
        state = fullWorkspace.state;
        revision = fullWorkspace.revision;
        capabilities = fullWorkspace.capabilities || capabilities;
        lastServerWorkspace = clone(state);
        assets = new Map((fullWorkspace.assets || []).map(asset => [asset.id, asset]));
        ({unitLessons} = workspaceUnitEntries(fullWorkspace));
      }
    }
  } catch (error) {
    console.warn('Could not refresh published classes when exiting draft mode:', error.message);
  }
  const publishedClasses = lmsClassTree?.classes || [];
  const publishedLesson = previousKind === 'lesson' && previousItemId
    ? unitLessons.find(item => item.id === previousItemId) || null
    : null;
  const publishedAssignment = previousKind === 'assignment' && previousItemId
    ? lmsAssignmentContext(previousItemId)
    : null;
  if (publishedLesson) {
    studioKind = 'lessons';
    selectedUnitLesson = publishedLesson;
    lmsClassId = publishedLesson.class_id;
    unitDiscussionContext = studioUnit({classId: publishedLesson.class_id, unitId: publishedLesson.unit_id});
    studioEmptyContext = null;
    if (state) state.session.assignment_id = state.session.submission_id = state.session.feedback_id = null;
  } else if (publishedAssignment) {
    studioKind = 'assignments';
    selectedUnitLesson = unitDiscussionContext = null;
    studioEmptyContext = null;
    lmsClassId = publishedAssignment.course.id;
    if (state) {
      state.session.assignment_id = publishedAssignment.assignment.id;
      state.session.submission_id = state.submissions.find(row => row.assignment_id === publishedAssignment.assignment.id)?.id || null;
      state.session.feedback_id = null;
    }
  } else {
    const firstCourse = publishedClasses[0] || null;
    const firstUnit = firstCourse ? studioUnits(firstCourse)[0] || null : null;
    lmsClassId = firstCourse?.id || null;
    const context = {classId: firstCourse?.id || null, unitId: firstUnit?.id || null};
    studioKind = 'assignments';
    selectedUnitLesson = unitDiscussionContext = null;
    const target = studioResolve('assignments', context, false);
    if (!target.itemId) {
      setStudioEmpty('assignments', context);
    } else {
      studioEmptyContext = null;
      if (state) {
        state.session.assignment_id = target.itemId;
        state.session.submission_id = target.submissionId;
        state.session.feedback_id = null;
      }
    }
  }
  render();
  if (studioTabbed()) studioUrl();
  else historyReplace('/studio?view=teaching');
}
function navigateUnitEntry(entry){if(entry)selectUnitLesson(entry.item.id);}
function selectUnitLesson(id){
  if(studioTabbed()){
    const row=studioLessons().find(entry=>entry.item.id===id)?.item;
    if(row)return requestStudioNavigation({kind:'lessons',classId:row.class_id,unitId:row.unit_id,itemId:id});
    return;
  }
  if(cloudStorage&&isLmsTeacher&&teacherFeedbackOpen){
    void requestTeacherAction({kind:'close'}).then(ok=>{if(ok)applyUnitLessonSelection(id);});
    return;
  }
  applyUnitLessonSelection(id);
}
function applyUnitLessonSelection(id){
  const item=studioTabbed()?studioLessons().find(entry=>entry.item.id===id)?.item:unitLessons.find(row=>row.id===id);
  if(!item)return;
  video.pause();correctionVideo.pause();pausePreview();
  const course=(lmsClassTree?.classes||[]).find(row=>row.id===item.class_id)
    ||allLmsClasses().find(row=>row.id===item.class_id);
  const unit=course?.units.find(row=>row.id===item.unit_id);
  if(!course||!unit)return;
  if(studioTabbed()){studioKind='lessons';studioEmptyContext=null;state.session.assignment_id=state.session.submission_id=state.session.feedback_id=null;}
  selectedUnitLesson=item;
  unitDiscussionContext={course,unit};lmsClassId=course.id;
  requestedUnitId=unit.id;requestedUnitLessonId=item.id;
  const query=new URLSearchParams({view:storage.view||(isLmsStudent?'participating':'teaching'),
    class:course.id,unit:unit.id,unit_lesson:item.id});
  historyReplace('/studio?'+query);
  render();cacheCurrentTeacherAssignment();
}
function selectUnitContext(course, unit) {
  if (!course || !unit) return;
  const firstEntry=unitTeachingEntries({classes:lmsClassTree?.classes||[],lessons:unitLessons}).find(entry=>entry.item.unit_id===unit.id);
  if(firstEntry){selectUnitLesson(firstEntry.item.id);return;}
  selectedUnitLesson=null;requestedUnitLessonId=null;
  unitDiscussionContext = {course, unit}; lmsClassId = course.id; requestedUnitId = unit.id;
  const query = new URLSearchParams({view: storage.view || (isLmsStudent ? 'participating' : 'teaching'), class: course.id, unit: unit.id});
  historyReplace(`/studio?${query}`); render();
}
function historyReplace(url) {
  if(responseLibraryReturnUrl){responseLibraryReturnUrl=url;return;}
  window.history.replaceState(null, '', url);
}
function setSubmissionMode(enabled) {
  if (!isLmsTeacher) return;
  submissionMode = enabled;
  $('submission-mode').textContent = enabled ? 'Review' : 'Submission';
  $('submission-mode').setAttribute('aria-pressed', String(enabled));
  render();
}
async function submitEvaluated(item, button) {
  if (!item?.last_export?.filename || submittingEvaluated.has(item.id)) return;
  submittingEvaluated.add(item.id); button.disabled = true; button.textContent = 'Submitting…';
  try {
    await saveNow();
    const evaluated = await storage.evaluatedExport(item);
    await storage.submitEvaluated(item, evaluated);
    const data = await storage.loadWorkspace();
    applyWorkspace({...data, r2_hierarchy: true});
    submissionMode = true;
    notify(`${evaluated.filename} submitted. Student uploads are now locked for this assignment.`);
    renderSubmissionView();
  } catch (error) {notify(error.message, true); button.disabled = false; button.textContent = 'Submit';}
  finally {submittingEvaluated.delete(item.id);}
}
const submittingEvaluated = new Set();
async function renderSubmissionView() {
  $('submission-view').hidden = false;
  $('video-list-panel').hidden = true; $('review-stage').hidden = true;
  $('submit-all').disabled = true;
  const token = ++submissionRenderToken;
  const assignment = currentAssignment();
  const active = lmsClassTree?.classes?.flatMap(course => course.units.flatMap(unit => unit.assignments.map(row => ({course, unit, assignment: row}))))
    .find(entry => entry.assignment.id === assignment?.id);
  $('submission-view-breadcrumb').textContent = active ? `${active.course.name} / ${active.unit.title} / ${assignment.title}` : (assignment?.title || 'Choose an assignment');
  const root = $('submission-view-list'); root.replaceChildren();
  const cached = new Set();
  const items = state.submissions.filter(item => item.assignment_id === assignment?.id)
    .sort((a, b) => String(a.name).localeCompare(String(b.name), undefined, {numeric: true, sensitivity: 'base'}));
  if (!items.length) root.append(element('p', 'muted', 'No student submissions for this assignment.'));
  const buttons = [];
  for (const item of items) {
    const row = element('article', 'submission-row');
    const details = element('div', 'submission-row-details');
    details.append(element('strong', '', item.name), element('span', 'muted', item.last_export?.filename || 'No evaluated MP4 exported yet'));
    const status = element('span', 'submission-row-status', item.submission_locked ? 'Submitted · uploads locked' : item.last_export?.filename ? 'Evaluated video ready' : 'Waiting for export');
    const action = button('Submit', () => submitEvaluated(item, action), 'primary small');
    action.disabled = !item.last_export?.filename?.toLowerCase().endsWith('.mp4') || !!item.submission_locked || submittingEvaluated.has(item.id);
    action.title = item.submission_locked ? 'An evaluated video has already been submitted.' : item.last_export?.filename ? 'Send the evaluated MP4 while preserving the student’s original upload.' : 'Export this review first.';
    buttons.push(action);
    row.append(details, status, action); root.append(row);
    if (item.last_export?.filename && !item.submission_locked) {
      status.textContent = 'Checking evaluated cache…';
      try {await storage.evaluatedExport(item); if (token !== submissionRenderToken) return; cached.add(item.id); status.textContent = 'Evaluated video ready in Chrome cache';}
      catch (error) {if (token !== submissionRenderToken) return; status.textContent = error.message; action.disabled = true;}
    }
  }
  $('submit-all').disabled = !items.some(item => cached.has(item.id) && !item.submission_locked) || submittingEvaluated.size > 0;
  $('submit-all').onclick = async () => {
    const ready = items.filter(item => cached.has(item.id) && !item.submission_locked && !submittingEvaluated.has(item.id));
    for (const item of ready) {
      const action = buttons[items.indexOf(item)];
      await submitEvaluated(item, action);
    }
  };
}
function showFeedback() {
  if (cloudStorage && isLmsStudent && !submission()?.published) return;
  if (cloudStorage && isLmsTeacher && !publishedPlayback()) teacherFeedbackOpen = true;
  dismissedPublishedFeedbackId = null;
  $('close-feedback').hidden = false;
  $('feedback-panel').hidden = false;
  document.querySelector('.workspace').classList.add('with-feedback');
  renderEditor();
  requestAnimationFrame(fitSofa);
}
function hideFeedback() {
  if (publishedPlayback() && hasPublishedStudentFeedback(submission())) {
    dismissedPublishedFeedbackId = submission().id;
  }
  if (cloudStorage && isLmsTeacher && teacherFeedbackOpen) {
    void requestTeacherAction({kind: 'close'});
    return;
  }
  feedbackHandoff.cancel();
  $('feedback-panel').hidden = true;
  document.querySelector('.workspace').classList.remove('with-feedback');
  requestAnimationFrame(fitSofa);
}
function closeTeacherFeedbackPanel() {
  teacherFeedbackOpen = false;
  feedbackHandoff.cancel();
  $('feedback-clip-video').pause();
  state.session.feedback_id = null;
  $('feedback-panel').hidden = true;
  document.querySelector('.workspace').classList.remove('with-feedback');
  renderSections();
  renderEditor();
  viewChanged();
  requestAnimationFrame(fitSofa);
}
function setTeacherFeedbackBusy(active) {
  $('feedback-panel').inert = active;
  $('done-feedback').disabled = active;
  $('add-feedback').disabled = active || !submission() || reviewLocked();
}
function applyTeacherAction(action) {
  if (!action) return true;
  if (action.kind === 'close') return true;
  if (action.kind === 'transport') {
    seek(action.time);
    if (action.playing) video.play().catch(error => {if (error.name !== 'AbortError') notify('Video could not play: ' + error.message, true);});
    else video.pause();
    return true;
  }
  if (action.kind === 'feedback') {
    const item = submission()?.feedback.find(row => row.id === action.id);
    if (!item) return false;
    feedbackDraft = null;
    state.session.feedback_id = item.id;
    video.pause();
    seek(item.start, item.id);
    pausedAtFeedbackId = null;
    teacherFeedbackOpen = true;
    showFeedback();
    renderSections();
    renderEditor();
    viewChanged();
    return true;
  }
  if (action.kind === 'submission') {
    applySubmissionSelection(action.id);
    return true;
  }
  if (action.kind === 'assignment') {
    applyAssignmentSelection(action.id);
    return true;
  }
  if (action.kind === 'new-feedback') {
    video.pause();
    correctionVideo.pause();
    return !!beginTeacherFeedback(action.time);
  }
  return false;
}
async function requestTeacherAction(action) {
  // Clicking an existing timestamp is navigation within the feedback editor,
  // not an implicit Done. Keep the panel open, and retain an unsaved new
  // section in the local review draft before selecting another section.
  if (cloudStorage && isLmsTeacher && action?.kind === 'feedback' && !teacherFeedbackTransition) {
    return navigateTeacherFeedbackTimestamp({
      review: submission(), id: action.id, draft: feedbackDraft,
      captureInputs: captureTeacherFeedbackInputs, hasContent: enteredFeedback,
      beforeStage: remember, afterStage: dirty,
      select: () => applyTeacherAction(action)
    });
  }
  if (!cloudStorage || !isLmsTeacher || !teacherFeedbackOpen) return applyTeacherAction(action);
  pendingTeacherAction = action;
  if (teacherFeedbackTransition) return teacherFeedbackTransition;
  const originSubmissionId = submission()?.id;
  const originAssetId = submission()?.asset_id;
  setTeacherFeedbackBusy(true);
  teacherFeedbackTransition = (async () => {
    const completed = await completeTeacherFeedback();
    if (!completed) {
      pendingTeacherAction = null;
      updateTransport();
      return false;
    }
    if (submission()?.id !== originSubmissionId || submission()?.asset_id !== originAssetId) {
      pendingTeacherAction = null;
      return false;
    }
    const next = pendingTeacherAction;
    pendingTeacherAction = null;
    // A timestamp selected during an already-running Done transition must
    // reopen the chosen section without briefly hiding the feedback panel.
    if (next?.kind !== 'feedback') closeTeacherFeedbackPanel();
    return applyTeacherAction(next);
  })().finally(() => {
    teacherFeedbackTransition = null;
    setTeacherFeedbackBusy(false);
    renderPlayer();
  });
  return teacherFeedbackTransition;
}
// Playback stops at each feedback timestamp once per pass. Text-only notes
// stay paused for reading; attached videos auto-play in the side panel.
let lastFeedbackPlaybackTime = 0;
let pausedAtFeedbackId = null;
function pauseForFeedbackTimestamp() {
  if (!publishedPlayback() || video.paused || showingCorrection || unitDiscussionContext) return;
  const now = video.currentTime;
  const candidates = (submission().feedback || []).filter(item => Number.isFinite(Number(item.start)))
    .sort((a, b) => Number(a.start) - Number(b.start));
  const hit = candidates.find(item => item.id !== pausedAtFeedbackId && Number(item.start) > lastFeedbackPlaybackTime + .0001 && Number(item.start) <= now + .06);
  if (hit) {
    video.pause();
    pausedAtFeedbackId = hit.id;
    video.currentTime = Number(hit.start);
    lastFeedbackPlaybackTime = Number(hit.start);
    state.session.feedback_id = hit.id;
    showFeedback();
    renderSections();
    const clipId = hit.clips?.[0]?.asset_id;
    if (clipId) {
      const submissionId = submission().id;
      void feedbackHandoff.start(clipId, () => submission()?.id === submissionId &&
        pausedAtFeedbackId === hit.id && feedback()?.id === hit.id && video.paused &&
        Math.abs(video.currentTime - Number(hit.start)) < .15);
    } else feedbackHandoff.cancel();
  } else if (now < lastFeedbackPlaybackTime - .15) {
    // A seek backwards should re-arm all markers.
    pausedAtFeedbackId = null;
    lastFeedbackPlaybackTime = now;
  } else if (!video.paused) lastFeedbackPlaybackTime = now;
}
function studentPosition() {return Math.max(0, video.readyState >= 1 ? video.currentTime : submission()?.position || 0);}
function position() {return showingCorrection ? Math.max(0, (correctionVideo.currentTime || 0) - ((browserStorage || cloudStorage) ? Number(assets.get(submission()?.correction?.asset_id)?.trim_start) || 0 : 0)) : studentPosition();}
function seek(seconds, feedbackId) {
  if (submission()?.cleaned_at) return;
  feedbackHandoff.cancel();
  const duration = activeDuration();
  const target = Math.max(0, Math.min(duration, seconds));
  if (showingCorrection) {correctionVideo.currentTime = target + ((browserStorage || cloudStorage) ? Number(assets.get(submission()?.correction?.asset_id)?.trim_start) || 0 : 0); updateTransport(); return;}
  if (studentPreviewOn() && previewPlayback) {
    const timeline = previewTimeline();
    if (timeline) {setPreviewTime(feedbackId ? previewOutputTime(timeline, target, previewPlayback.time, feedbackId) : previewPlayback.time + seconds - studentPosition(), timeline); return;}
  }
  video.currentTime = target;
  lastFeedbackPlaybackTime = target;
  pausedAtFeedbackId = null;
  syncPausedFeedbackMarker();
  rememberPosition();
  updateTransport();
}
function stepVideo(delta) {
  if (!submission()) return;
  if (showingCorrection) {correctionVideo.pause(); seek(position() + delta); return;}
  if (video.readyState < 1) return;
  if (studentPreviewOn() && previewPlayback) {previewPlayback.playing = false; setPreviewTime(previewPlayback.time + delta); return;}
  if (cloudStorage && isLmsTeacher && teacherFeedbackOpen) {
    const base = pendingTeacherAction?.kind === 'transport' ? pendingTeacherAction.time : studentPosition();
    const target = Math.max(0, Math.min(activeDuration(), base + delta));
    void requestTeacherAction({kind: 'transport', time: target, playing: false});
    return;
  }
  video.pause();
  const target = Math.max(0, Math.min(activeDuration(), studentPosition() + delta));
  if (looping && feedback() && (target < feedback().start || target >= feedback().end)) looping = false;
  seek(target);
}
function updateTransport() {
  syncReviewDownload();
  const player = showingCorrection ? correctionVideo : video;
  const timeline = studentPreviewOn() && previewPlayback ? previewTimeline() : null;
  const current = timeline ? previewPlayback.time : player.currentTime || 0;
  const end = timeline?.end ?? activeDuration();
  const paused = timeline ? !previewPlayback.playing : player.paused;
  $('time').textContent = clock(current); $('duration').textContent = clock(end);
  $('seek').min = timeline?.start ?? 0; $('seek').max = end || 1; $('seek').value = current;
  $('play').textContent = paused ? '▶' : 'Ⅱ';
  $('play').setAttribute('aria-label', showingCorrection ? (paused ? 'Play correction' : 'Pause correction') : (paused ? 'Play video' : 'Pause video'));
  const range = markedIn !== null ? `Start ${clock(markedIn, true)}${markedOut !== null ? ' · End ' + clock(markedOut, true) : ' · mark an end or add a point'}` : feedback() ? `Selected ${clock(feedback().start, true)}–${clock(feedback().end, true)}` : '';
  $('range-label').textContent = showingCorrection ? (range ? `Signed correction · ${range}` : 'Signed correction') : range;
}
function playPause() {
  if (!submission() || submission().cleaned_at) return;
  // Play from the browser cache immediately; reconcile D1 review status in
  // parallel so a paused student player sees In progress / Published updates.
  if (cloudStorage && isLmsStudent && video.paused && !showingCorrection)
    void requestStudentReviewLockFromD1(currentAssignment()?.id, {force: true});
  if (cloudStorage && !showingCorrection && video.paused) {
    const pending = requestMediaPlayerPlay(video);
    if (pending) {void pending.catch(error=>notify(error.message,true));return;}
  }
  if (cloudStorage && isLmsTeacher && teacherFeedbackOpen && !showingCorrection) {
    const pending = pendingTeacherAction?.kind === 'transport' ? pendingTeacherAction : null;
    void requestTeacherAction({kind: 'transport', time: pending?.time ?? studentPosition(),
      playing: pending ? !pending.playing : video.paused});
    return;
  }
  if (showingCorrection) {
    const pending = correctionVideo.paused && requestMediaPlayerPlay(correctionVideo);
    if (pending) {void pending.catch(error=>notify(error.message,true));return;}
    if (correctionVideo.paused) correctionVideo.play().catch(error => notify('Correction could not play: ' + error.message, true));
    else correctionVideo.pause();
    return;
  }
  if (studentPreviewOn() && previewPlayback) {
    if (previewPlayback.time >= (previewTimeline()?.end || 0) - .01) setPreviewTime(previewTimeline().start);
    previewPlayback.playing = !previewPlayback.playing;
    previewPlayback.wall = performance.now();
    applyPreviewFrame(); updateTransport(); syncPlayback(true);
    return;
  }
  if (video.paused) {
    lastFeedbackPlaybackTime = video.currentTime;
    if (pausedAtFeedbackId && !(submission()?.feedback || []).some(item => item.id === pausedAtFeedbackId && Math.abs(Number(item.start) - video.currentTime) < .15)) pausedAtFeedbackId = null;
    video.play().catch(error => {if (error.name !== 'AbortError') notify('Video could not play: ' + error.message, true);});
  }
  else video.pause();
}
function selectSubmission(id) {
  if(studioTabbed()){const row=state.submissions.find(item=>item.id===id);if(row)return navigateStudioAssignment(row.assignment_id,id);return;}
  if (cloudStorage && isLmsTeacher && storage.lifecycle) {
    void selectTeacherReviewTile(id);
    return;
  }
  if (cloudStorage && isLmsTeacher && teacherFeedbackOpen) {
    void requestTeacherAction({kind: 'submission', id});
    return;
  }
  applySubmissionSelection(id);
  if (cloudStorage && isLmsStudent)
    void requestStudentReviewLockFromD1(submission()?.assignment_id, {force: true});
}
async function syncSelectedTeacherTile() {
  const selected=submission();
  if(selected) {
    const checked=await storage.lifecycle.syncTile(selected);
    if(checked?.winner==='replacement' && !checked.pending) {
      // The replacement is committed. Reload its canonical source instead
      // of binding the superseded cached asset to the old review object.
      const fresh=await storage.loadWorkspace();
      applyWorkspace(fresh);
      cacheCurrentTeacherAssignment();
      return;
    }
    if(checked?.winner==='replacement' && checked.pending) {
      feedbackHandoff.cancel();
      closeTeacherFeedbackPanel();
      clearMediaPlayer(video);
      video.pause();
      video.removeAttribute('src');
      video.load();
      selectedAsset=null;
    }
  }
  render();
}
let teacherTileSelection = null;
async function selectTeacherReviewTile(id) {
  if(teacherTileSelection)return teacherTileSelection;
  const sidebar=$('video-list-panel'),stage=$('review-stage');
  sidebar.inert=true;stage.inert=true;
  sidebar.setAttribute('aria-busy','true');
  teacherTileSelection=(async()=>{
    try {
      const previous=submission();
      const different=previous?.id!==id;
      if(teacherFeedbackOpen) {
        if(!await completeTeacherFeedback())return;
        closeTeacherFeedbackPanel();
      }
      // Leaving a changed video implicitly presses Save (which includes Done).
      if(different && previous && await storage.lifecycle.hasUnsaved(previous)) {
        try {await storage.lifecycle.saveCloud(previous,{onlyIfUnsaved:true});}
        catch(error) {
          // The full local review is already in IndexedDB and queued for retry.
          console.warn('Implicit cloud Save deferred:',error.message);
          $('save-state').textContent='Cloud Save queued · local copy retained';
        }
      }
      applySubmissionSelection(id);
      await syncSelectedTeacherTile();
      render();
    } catch(error) {
      // Local work stays durable; retry cloud operations on reconnection.
      console.warn('Teacher tile navigation:',error.message);
      $('save-state').textContent='Cloud check deferred · local copy available';
    }
  })().finally(()=>{
    sidebar.inert=false;stage.inert=false;
    sidebar.removeAttribute('aria-busy');
    teacherTileSelection=null;
  });
  return teacherTileSelection;
}
function applySubmissionSelection(id) {
  if(studioTabbed()){studioKind='assignments';studioEmptyContext=null;}
  feedbackHandoff.cancel();
  clearPublishedFeedbackUi();
  selectedUnitLesson = null; unitDiscussionContext = null;
  requestedUnitLessonId = requestedUnitId = null;
  hideCorrection(); video.pause();
  rememberPosition();
  const item = state.submissions.find(row => row.id === id); if (!item) return;
  feedbackDraft = null;
  teacherFeedbackOpen = false;
  studentAssignmentDetailsOpen = false;
  state.session.submission_id = id; state.session.assignment_id = item.assignment_id; state.session.feedback_id = isLmsStudent || publishedPlayback(item) ? null : item.feedback[0]?.id || null;
  const context = lmsAssignmentContext(item.assignment_id);
  if (context) {
    lmsClassId = context.course.id;
    if (cloudStorage) {
      if (studioTabbed()) studioUrl(); else if (allParticipating) historyReplace(storage.lifecycle?'/studio?view=participating':'/studio');
      else {const query = new URLSearchParams({view: storage.view, class: context.course.id, unit: context.unit.id, assignment: item.assignment_id}); historyReplace(`/studio?${query}`);}
    }
  }
  state.session.marked_in = state.session.marked_out = null;
  selectedAsset = null;
  if (isLmsStudent) lastRequestedStudentReviewAssignment = null;
  render(); viewChanged(); cacheCurrentTeacherAssignment();
}
function applyAssignmentSelection(id) {
  if(studioTabbed()){studioKind='assignments';studioEmptyContext=null;}
  const assignment = state.assignments.find(item => item.id === id);
  if (!assignment) return;
  clearPublishedFeedbackUi();
  feedbackHandoff.cancel();
  selectedUnitLesson = null; unitDiscussionContext = null;
  requestedUnitLessonId = requestedUnitId = null;
  studentAssignmentDetailsOpen = false;
  teacherFeedbackOpen = false;
  feedbackDraft = null;
  if (cloudStorage && isLmsTeacher && state.session.assignment_id !== id) resetTeacherSidebarScroll = true;
  state.session.assignment_id = id;
  state.session.source_folder = '';
  state.session.submission_id = state.submissions.find(item => item.assignment_id === id)?.id || null;
  state.session.feedback_id = null;
  const classes = allParticipating ? lmsClassTree?.classes || [] : allLmsClasses();
  const entry = classes.find(course => course.units.some(unit => unit.assignments.some(item => item.id === id)));
  if (entry) lmsClassId = entry.id;
  if (allParticipating) promotedParticipatingAssignment = id;
  if(studioRestoringScroll)resetTeacherSidebarScroll=false;
  viewChanged();
  if (cloudStorage) {
    const context = lmsAssignmentContext(id);
    if (context) {
      if (studioTabbed()) studioUrl(); else if (allParticipating) historyReplace(storage.lifecycle?'/studio?view=participating':'/studio');
      else {const query = new URLSearchParams({view: storage.view, class: context.course.id, unit: context.unit.id, assignment: id}); historyReplace(`/studio?${query}`);}
    }
  }
  if (isLmsStudent) lastRequestedStudentReviewAssignment = null;
  render();
  cacheCurrentTeacherAssignment();
  if (cloudStorage && isLmsStudent)
    void requestStudentReviewLockFromD1(id, {force: true});
}
function nextStudent(direction) {if(studioTabbed()&&(studioKind==='lessons'||studioEmptyContext))return;const list = submissions(); if (!list.length) return; const index = list.findIndex(item => item.id === submission()?.id); selectSubmission(list[(index + direction + list.length) % list.length].id);}
configureVideoInterface({mode: isLmsStudent ? 'student' : 'teacher', previousButton: $('previous-student'), nextButton: $('next-student'), onNavigate: nextStudent, canUseShortcut: event => !busy && !!state && !currentDialog() && !event.target.closest('.teacher-overlay')});
function selectFeedback(id) {
  if (cloudStorage && isLmsTeacher && !publishedPlayback()) {
    void requestTeacherAction({kind: 'feedback', id});
    return;
  }
  applyFeedbackSelection(id);
}
function applyFeedbackSelection(id) {
  feedbackDraft = null;
  state.session.feedback_id = id;
  if (!feedback()) return;
  if (cloudStorage) video.pause();
  seek(feedback().start, id);
  // Clicking a timestamp intentionally pauses at that same feedback moment.
  // Mark it active just like a timestamp reached during normal playback.
  if (publishedPlayback()) {
    pausedAtFeedbackId = id;
    lastFeedbackPlaybackTime = video.currentTime;
  }
  showFeedback(); renderSections(); renderEditor(); viewChanged();
}
function nextFeedback(direction) {
  const list = [...(submission()?.feedback || [])].sort((a, b) => a.start - b.start);
  if (!list.length) return;
  const index = list.findIndex(item => item.id === feedback()?.id);
  if (index < 0) {selectFeedback(direction < 0 ? list.at(-1).id : list[0].id); return;}
  selectFeedback(list[(index + direction + list.length) % list.length].id);
}
function mark(which) {
  if (!submission() || reviewLocked()) return;
  const at = position();
  if (which === 'in') {markedIn = at; markedOut = null;} else {markedOut = at; if (markedIn === null) markedIn = markedOut;}
  state.session.marked_in = markedIn; state.session.marked_out = markedOut; viewChanged(); updateTransport();
  notify(which === 'in' ? 'Section start marked' : 'Section end marked');
}
// Add feedback is the only Cloud teacher action that creates a local draft.
// Its timestamp stays anchored until the teacher edits the timestamp field.
function beginTeacherFeedback(seconds = position()) {
  const active = submission();
  if (!cloudStorage || !isLmsTeacher || !active || reviewLocked(active) || showingCorrection || currentDialog()) return null;
  if (feedbackDraft?.submissionId === active.id) {
    teacherFeedbackOpen = true;
    showFeedback();
    return feedbackDraft.item;
  }
  const at = Math.max(0, Math.min(activeDuration(), seconds));
  const item = makeFeedback(at, at);
  feedbackDraft = {submissionId: active.id, item};
  state.session.feedback_id = item.id;
  teacherFeedbackOpen = true;
  showFeedback();
  renderEditor();
  updateTransport();
  requestAnimationFrame(() => $('feedback-note').focus());
  return item;
}
function enteredFeedback(item) {
  return !!item && (!!String(item.note || '').trim() || !!String(item.private_note || '').trim() || !!item.clips?.length);
}
function persistLifecycleTeacherDraft() {
  if(!storage.lifecycle || !isLmsTeacher || !submission())return;
  const active=clone(submission());
  if(feedbackDraft?.submissionId===active.id && enteredFeedback(feedbackDraft.item) &&
    !active.feedback.some(row=>row.id===feedbackDraft.item.id))active.feedback.push(clone(feedbackDraft.item));
  storage.lifecycle.captureReview(active);
}
// The seek bar can move focus before a final input/change event is delivered.
// Take the editor values directly before closing so navigation always saves
// the text the teacher actually sees, including an uncommitted first draft.
function captureTeacherFeedbackInputs() {
  if (!teacherFeedbackOpen || reviewLocked()) return;
  const item = feedback();
  if (!item) return;
  const note = $('feedback-note').value, privateNote = $('private-note').value;
  if ((item.note || '') === note && (item.private_note || '') === privateNote) return;
  const draft = feedbackDraft?.item === item;
  if (!draft) remember();
  item.note = note;
  item.private_note = privateNote;
  if (!draft) {touch(); dirty();}
}
async function completeTeacherFeedback() {
  if (!cloudStorage || !isLmsTeacher) return true;
  const active = submission();
  if (!active) return true;
  try {
    captureTeacherFeedbackInputs();
    const pending = feedbackDraft?.submissionId === active.id ? feedbackDraft.item : null;
    if (pending) {
      // Stage the local feedback before closing; D1 Save is explicit.
      if (enteredFeedback(pending)) {
        remember();
        if (!active.feedback.some(item => item.id === pending.id)) active.feedback.push(pending);
        touch();
        dirty();
      } else {
        // Discard the placeholder: no timestamp block, server edit, or review lock.
        state.session.feedback_id = null;
      }
    }
    if(storage.lifecycle) {
      // Done is a durable IndexedDB commit, never a synchronous D1 review save.
      await storage.lifecycle.localDone(active);
    } else await saveNow();
    if (!storage.lifecycle && !studioConnectivity.isOffline() && !active.generic && !active.published && !active.in_progress_locked) {
      // Legacy protocol: only this panel Done can initiate the one-way lock.
      // Save feedback first so a failed metadata write never locks an unsaved review.
      await storage.request('/api/teacher/review-in-progress', {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({submission_id: active.id, asset_id: active.asset_id})
      });
      active.in_progress_locked = true;
      active.status = 'In progress';
    }
    feedbackDraft = null;
    return true;
  } catch (error) {
    notify('Could not finish feedback: ' + error.message, true);
    renderSections();
    renderEditor();
    return false;
  }
}
function addFeedback() {
  if (cloudStorage && isLmsTeacher) {
    if (!submission() || reviewLocked() || teacherFeedbackTransition || studioTransition) return null;
    if (teacherFeedbackOpen && feedbackDraft?.submissionId === submission().id) {
      requestAnimationFrame(() => $('feedback-note').focus());
      return feedbackDraft.item;
    }
    void requestTeacherAction({kind: 'new-feedback', time: position()});
    return null;
  }
  if (!submission() || reviewLocked()) return null;
  hideCorrection(); video.pause();
  correctionVideo.pause();
  pausePreview();
  updateTransport();
  if (markedIn !== null && markedOut !== null && markedOut < markedIn) {notify('Mark an end after the start of the section.', true); return null;}
  const at = position();
  remember(); const start = markedIn ?? at, end = markedOut ?? start;
  const item = makeFeedback(start, end); submission().feedback.push(item); state.session.feedback_id = item.id;
  markedIn = markedOut = null; state.session.marked_in = state.session.marked_out = null;
  touch(); dirty(); render(); showFeedback(); $('feedback-note').focus(); return item;
}
function ensureFeedback() {return feedback() || (cloudStorage && isLmsTeacher ? null : addFeedback());}
function hasResponseRange() {
  if (!submission()) return false;
  const item = feedback();
  if (item) {
    if (Number.isFinite(item.start) && Number.isFinite(item.end) && item.end >= item.start) return true;
    notify('Mark an end after the start of the section.', true);
    return false;
  }
  if (markedIn === null) {
    notify('Add feedback at a moment or mark a section on the original video before adding a teacher response.', true);
    return false;
  }
  if (markedOut === null) {
    notify('Mark an end on the original video, or press Feedback to use this moment.', true);
    return false;
  }
  if (markedOut < markedIn) {
    notify('Mark an end after the start of the section.', true);
    return false;
  }
  return true;
}
function willReplaceSectionClip() {return !!feedback()?.clips?.length;}
function undo() {if (reviewLocked()) return; if (!undoHistory.length) return notify('No earlier edit to undo.'); state = undoHistory.pop(); selectedAsset = null; dirty(); render(); notify('Last edit undone.');}
function updateFolderPaths(data) {
  folderPaths.source = state.session.source_folder || '';
  folderPaths.output = folderPaths.source || data.output_folder || '';
  notSubmitted = data.not_submitted || [];
}
function acceptFolderWorkspace(data) {
  state = data.state; revision = data.revision;
  assets = new Map(data.assets.map(asset => [asset.id, asset]));
  undoHistory = []; savedCount = editCount; clearTimeout(saveTimer);
  updateFolderPaths(data); selectedAsset = null;
  for (const item of state.submissions) if (Number.isFinite(localPositions[item.id])) item.position = localPositions[item.id];
  $('save-state').textContent = 'Saved locally'; $('save-state').classList.remove('failed');
  render(); viewChanged(); cacheCurrentTeacherAssignment(); scheduleEvaluatedRefresh(); scheduleSourceRefresh();
}
async function browseForVideo() {
  if (isLmsTeacher) return notify('Choose a class and assignment to review server stored submissions.', true);
  await work('Choose a video folder…', async () => {
    await saveNow();
    if (browserStorage) renderTask?.controller.abort();
    const data = await storage.chooseFolder({assignmentId: state.session.assignment_id,
      revision: evaluatedFolderSelected() ? null : revision, localView: true,
      initial: folderPaths.source || state.session.source_folder || ''});
    if (data.cancelled) return;
    acceptFolderWorkspace(data);
    if (!submission() || submission().assignment_id !== state.session.assignment_id) {
      const first = submissions()[0];
      if (first) {selectSubmission(first.id); await saveNow();}
    }
    const errors = data.errors || [];
    const message = `${data.imported} video${data.imported === 1 ? '' : 's'} loaded${data.skipped ? ` · ${data.skipped} already loaded` : ''}${errors.length ? '. ' + errors.join(' · ') : '.'}`;
    notify(message + (data.storage_migration_deferred ? ' Reopen this folder after exports finish to move older working files.' : ''), !!errors.length);
  });
}
async function upload(file, kind) {
  const asset = cloudStorage
    ? kind === 'reference'
      ? await storage.saveVideo(file, {kind:'reference',filename:file.name || 'library-video.webm'})
      : await storage.lifecycle.stageFeedback(file)
    : await storage.saveAsset(file, kind, state.session.source_folder || '');
  assets.set(asset.id, asset); if (asset.warning) notify(asset.warning, true); return asset;
}
async function uploadStudentVideo(file, evaluationAttemptId = file?.evaluationAttemptId || null) {
  if (!isLmsStudent || !file || !currentAssignment()) return false;
  if (isTimedStudentAssignment() && !evaluationAttemptId) {
    notify('Timed assignments must be completed using Start evaluation. Ordinary video uploads are disabled.', true);
    return false;
  }
  const blobAssignment = currentAssignment();
  const assignmentId = blobAssignment.id;
  const source = evaluationAttemptId ? 'recorded' : file.recordingSource === 'recorded' ? 'recorded' : 'uploaded';
  const continuousOnly = !!currentAssignment().continuous_recording_only && !evaluationAttemptId && currentAssignment().extra_time_seconds == null;
  const existing = state.submissions.find(item => item.assignment_id === assignmentId && !item.id.endsWith('-evaluated'));
  if (studentReviewClosed(assignmentId, existing) ||
      (isTimedStudentAssignment() && (existing?.submission_locked || existing?.evaluated_asset_id))) {
    await storage.savePendingEvaluation(assignmentId,file);
    notify('This assignment is now read-only. Your recording was saved on this device.',true);
    return false;
  }
  // A regular student may freely replace their own saved recording until the
  // teacher's first Done; the server rechecks that lock atomically.
  const result = await work('Saving your video…', async () => {
    const uploadReceipt = await storage.request('/api/student/submit', {
      method: 'POST',
      headers: {
        'Content-Type': file.type || 'application/octet-stream',
        'X-Assignment-Id': assignmentId,
        'X-Filename': encodeURIComponent(file.name || 'submission.mp4'),
        'X-Recording-Source': source,
        ...(evaluationAttemptId ? {'X-Evaluation-Attempt-Id':evaluationAttemptId,
          'X-Evaluation-Manifest':encodeURIComponent(JSON.stringify(file.evaluationManifest || {}))} : {}),
      },
      body: file,
    });
    if(uploadReceipt?.draft) {
      void refreshCloudWorkspace();
      return true;
    }
    if (uploadReceipt?.pending) {
      // A normal Save pins a final take in IndexedDB before any R2 transfer.
      // Render that exact local asset with the existing submission player now,
      // rather than waiting for a network workspace refresh.
      if (!evaluationAttemptId && uploadReceipt.submitted && uploadReceipt.mediaId &&
          currentAssignment()?.id === assignmentId &&
          !studentReviewClosed(assignmentId, state.submissions.find(item => item.assignment_id === assignmentId))) {
        const assetId = 'local:' + uploadReceipt.mediaId;
        const asset = {id:assetId,kind:'submission',job_id:uploadReceipt.job_id,filename:file.name || 'submission.mp4'};
        assets.set(assetId, asset);
        storage.records.set(assetId, asset);
        const previous = state.submissions.find(item => item.assignment_id === assignmentId && !item.id.endsWith('-evaluated'));
        const local = {id:previous?.id || 'local-submission:'+assignmentId,assignment_id:assignmentId,
          asset_id:assetId,name:'Your submission',feedback:[],position:0,status:'Submitted · video synchronizing',
          local_pending:true,read_only:true,submission_locked:false};
        if (previous) state.submissions[state.submissions.indexOf(previous)] = local;
        else state.submissions.push(local);
        state.session.submission_id = local.id;
        state.session.feedback_id = null;
        localPositions[local.id] = 0;
        studentAssignmentDetailsOpen = false;
        selectedAsset = null;
        viewChanged();
        render();
        $('review-stage').scrollTop = 0;
      }
      // The IndexedDB receipt is enough to close Save. The upload and final
      // selection resume from the journal after a reload or reconnect.
      const responseStore=storage.studentResponseStore;
      if (blobAssignment?.class_blobs && !evaluationAttemptId && storage.studentResponseStore) {
        const version = String(blobAssignment.definition_revision || blobAssignment.content_revision_id || blobAssignment.version || 'v1');
        await responseStore.trackUpload(assignmentId,{kind:'Video',jobId:uploadReceipt.job_id,
          recording_source:source==='recorded'?'camera':'uploaded',class_id:blobAssignment.class_id,assignment_version:version});
        void responseStore.markStarted({
          assignment_id: assignmentId,
          class_id: blobAssignment.class_id,
          assignment_version: version
        }).catch(() => {});
      }
      void storage.mediaSession.awaitSynced(uploadReceipt.job_id).then(async syncResult => {
        if(responseStore!==storage.studentResponseStore)return;
        if (blobAssignment?.class_blobs && !evaluationAttemptId && responseStore) {
          const syncedAssetId = syncResult?.asset_id || syncResult?.asset?.id || syncResult?.receipt?.asset_id;
          if (syncedAssetId) {
            const version = String(blobAssignment.definition_revision || blobAssignment.content_revision_id || blobAssignment.version || 'v1');
            await responseStore.submitVideo({
              assignment_id: assignmentId,
              class_id: blobAssignment.class_id,
              assignment_version: version,
              asset_id: syncedAssetId,
              recording_source: source === 'recorded' ? 'camera' : 'uploaded'
            }).then(()=>responseStore.finishUpload(assignmentId,uploadReceipt.job_id)).catch(async error=>{
              await responseStore.finishUpload(assignmentId,uploadReceipt.job_id,{kind:'Video',asset_id:syncedAssetId,
                recording_source:source==='recorded'?'camera':'uploaded',class_id:blobAssignment.class_id,assignment_version:version});
              notify('Video saved on this device. Contact your teacher and open Saved work. '+error.message,true);
            });
          }
        }
        const synced = await storage.loadWorkspace();
        if (currentAssignment()?.id !== assignmentId) return;
        applyWorkspace(synced); selectedAsset = null;
        render(); viewChanged(); cacheCurrentTeacherAssignment();
      }).catch(error => console.warn('Background student upload:', error.message));
      void renderPendingStudentUpload();
      return true;
    }
    const data = await readWorkspace();
    state.session.assignment_id = assignmentId;
    applyWorkspace(data);
    state.session.assignment_id = assignmentId;
    const submitted = state.submissions.find(item => item.assignment_id === assignmentId && !item.id.endsWith('-evaluated'));
    state.session.submission_id = submitted?.id || null;
    state.session.feedback_id = submitted?.feedback?.[0]?.id || null;
    studentAssignmentDetailsOpen = false;
    if (submitted) await storage.cacheUploadedMedia(submitted.asset_id, file);
    selectedAsset = null;
    render(); viewChanged(); cacheCurrentTeacherAssignment();
    $('review-stage').scrollTop = 0;
    notify('Video submitted and saved in this browser.');
    if (continuousOnly && source === 'uploaded' && submitted) {
      // Optional, nonblocking analysis: results are associated with this exact asset.
      const submissionId = submitted.id, assetId = submitted.asset_id;
      scheduleContinuityInspection(file, async result => {
        await storage.request(`/api/student/submissions/${encodeURIComponent(submissionId)}/continuity-analysis`, {
          method: 'POST', headers: {'Content-Type':'application/json'},
          body: JSON.stringify({asset_id: assetId, ...result}),
        });
      });
    }
    return true;
  });
  void renderPendingStudentUpload();
  if (result === 'locked') return true;
  if (result !== true) throw new Error('The video was not submitted. Your recording is available to retry.');
  return true;
}
async function importSubmissions(files) {
  await work('Importing your videos…', async () => {
    if (!currentAssignment()) {remember(); const id = uid(); state.assignments.push({id, title: 'My ASL class', instructions: '', target: ''}); state.session.assignment_id = id; dirty();}
    const assignmentId = state.session.assignment_id; let firstId = null, count = 0; const failures = [];
    for (const [index, file] of [...files].entries()) {
      $('busy-label').textContent = `Importing ${index + 1} of ${files.length} · ${file.name}`;
      try {
        const asset = await upload(file, 'submission'); const id = uid();
        remember(); state.submissions.push({id, assignment_id: assignmentId, asset_id: asset.id, name: file.name.replace(/\.[^.]+$/, ''), status: 'Unreviewed', position: 0, feedback: []});
        firstId ||= id; count++; dirty(); await saveNow();
      } catch (error) {failures.push(file.name + ': ' + error.message);}
    }
    if (firstId) selectSubmission(firstId); else render();
    notify(`${count} video${count === 1 ? '' : 's'} imported${failures.length ? '. ' + failures.join(' · ') : ''}`, !!failures.length);
  });
}

async function importLibraryFolder(files) {
  if (!files.length || !state) return;
  const paths = [...files].map(file => ({file, path: (file.webkitRelativePath || file.name).replaceAll('\\', '/')}));
  const catalogs = paths.filter(item => /(?:^|\/)(?:catalog|library)\.json$/i.test(item.path));
  if (catalogs.length !== 1) return notify('Select a library folder containing one catalog.json (or library.json) and a media folder.', true);
  let catalog;
  try {catalog = JSON.parse(await catalogs[0].file.text());}
  catch {return notify('The library JSON file could not be read.', true);}
  if (!Array.isArray(catalog.library) || !Array.isArray(catalog.assets)) return notify('The JSON must contain library and assets arrays.', true);
  const prefix = catalogs[0].path.slice(0, catalogs[0].path.lastIndexOf('/') + 1);
  const media = new Map(paths.filter(item => item.path.startsWith(prefix + 'media/') && !item.path.slice(prefix.length + 6).includes('/'))
    .map(item => [item.path.slice((prefix + 'media/').length), item.file]));
  const sourceAssets = new Map(catalog.assets.map(asset => [asset.id, asset]));
  const candidates = [];
  const errors = [];
  for (const entry of catalog.library) {
    const source = sourceAssets.get(entry.asset_id);
    const filename = source?.filename || source?.name;
    const file = filename && media.get(filename);
    if (!entry || !source || !file || !entry.id || !entry.asset_id) {
      errors.push((entry?.title || entry?.id || 'Unknown clip') + ': missing metadata or media file');
      continue;
    }
    if (state.library.some(saved => saved.id === entry.id)) continue;
    candidates.push({entry, file});
  }
  if (!candidates.length) return notify(errors.length ? errors.slice(0, 3).join(' · ') : 'No new clips to import.', !!errors.length);
  const importFiles = async () => {
    if (!cloudStorage) await saveNow();
    let imported = 0;
    for (const {entry, file} of candidates) {
      try {
        $('busy-label').textContent = 'Importing library clip ' + (imported + 1) + ' of ' + candidates.length;
        const asset = await upload(file, 'reference');
        remember();
        state.library.push({
          id: uid(), asset_id: asset.id, ...(asset.job_id ? {job_id:asset.job_id} : {}), title: String(entry.title || file.name).slice(0, 200),
          description: String(entry.description || ''), tags: Array.isArray(entry.tags) ? entry.tags.filter(tag => typeof tag === 'string') : [],
          aliases: Array.isArray(entry.aliases) ? entry.aliases.filter(alias => typeof alias === 'string') : [],
          category: entry.category || 'General feedback', favorite: !!entry.favorite,
          archived: !!entry.archived, inbox: !!entry.inbox, version: entry.version || 1, used_at: 0
        });
        dirty();
        if (!cloudStorage) await saveNow();
        imported++;
      } catch (error) {
        errors.push((entry.title || file.name) + ': ' + error.message);
        // A failed save may leave an unsaved entry. Do not continue with a dirty workspace.
        if (!cloudStorage && savedCount < editCount) break;
      }
    }
    renderLibrary();
    if (errors.length) notify(imported + ' clip(s) imported; ' + errors.length + ' skipped/failed. ' + errors.slice(0, 2).join(' · '), true);
    else if (!cloudStorage) notify(imported + ' clip(s) imported.');
  };
  if (cloudStorage) await importFiles();
  else await work('Importing library folder…', importFiles);
}

let sharedResponseLibrary=null,sharedResponseAccount=null,responseLibraryReturnUrl=null,responseLibraryChooseOverride=null;
function leaveResponseLibraryRoute(){
  if(!responseLibraryReturnUrl)return;
  const url=responseLibraryReturnUrl;responseLibraryReturnUrl=null;
  window.history.replaceState(null,'',url);
}
function openSharedResponseLibrary({select=false,initial=null,onChoose=null}={}) {
  if(!state||!cloudStorage||!isLmsTeacher)return;
  responseLibraryChooseOverride=onChoose;
  const dialog=$('shared-response-library-dialog');
  if(!sharedResponseLibrary) {
    const responseRequest=createResponseLibraryRequest({
      read:()=>state.library,
      write:async library=>{
        const previous=state.library;
        state.library=library;dirty();
        try {await saveNow();}
        catch(error){state.library=previous;dirty();throw error;}
      },
      remove:async entry=>{
        // The existing deletion endpoint retains assets referenced by reviews.
        await saveNow();
        const result=await storage.request('/api/library/'+encodeURIComponent(entry.id),{
          method:'DELETE',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision})});
        revision=result.revision;
        state.library=state.library.filter(row=>row.id!==entry.id);
        if(lastServerWorkspace)lastServerWorkspace.library=clone(state.library);
      }
    });
    sharedResponseLibrary=createTeachingLibrary({
      request:responseRequest,storage,pendingNamespace:'response',
      notify:(message,error=false)=>{
        const status=$('response-library-status');status.textContent=message;
        status.classList.toggle('error',error);notify(message,error);
      },
      canChoose:entry=>!!(entry.asset_id||entry.local_id||flattenLessonText(entry.description).trim()),
      onOpen:()=>{
        if(!responseLibraryReturnUrl){
          responseLibraryReturnUrl=location.pathname+location.search+location.hash;
          window.history.replaceState(null,'',libraryUrl('response'));
        }
        openDialog('shared-response-library-dialog');
      },
      onClose:()=>{leaveResponseLibraryRoute();closeDialog(dialog);},
      onChoose:entry=>{
        if(responseLibraryChooseOverride){const choose=responseLibraryChooseOverride;responseLibraryChooseOverride=null;choose(entry);return;}
        if(reviewLocked()||!feedback()||!submission())return;
        const text=flattenLessonText(entry.description).trim();
        const assetId=entry.asset_id||entry.local_id;
        const saved=state.library.find(row=>row.id===entry.id&&row.asset_id===assetId);
        if(assetId) {
          // Pending uploads remain reusable via their local asset/job. Do not
          // reference an entry ID until its metadata is acknowledged in D1.
          if(!attachLibraryEntry(assetId,entry.title,saved&&!entry.job_id?saved.id:null))return;
        }
        if(text&&feedback()) {
          remember();feedback().note=text;
          if(feedbackDraft?.item!==feedback()){touch();dirty();}
          persistLifecycleTeacherDraft();render();showFeedback();
        }
      }
    });
    dialog.addEventListener('click',event=>{
      if(event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
      if(event.target?.closest?.('.library-brand')){
        event.preventDefault();
        sharedResponseLibrary?.close();
      }
    });
    dialog.addEventListener('cancel',event=>{event.preventDefault();sharedResponseLibrary.close();});
    dialog.addEventListener('close',leaveResponseLibraryRoute);
  }
  if(sharedResponseAccount!==storage.user?.id) {
    sharedResponseAccount=storage.user?.id;sharedResponseLibrary.setUser();
  }
  $('response-library-status').textContent='';
  sharedResponseLibrary.open('response',{select,navigate:false,initial});
}

function openLibrary(search = true, target = 'section') {
  libraryTarget = target;
  if(cloudStorage&&isLmsTeacher) {
    openSharedResponseLibrary({select:target==='section'&&!!submission()&&!reviewLocked()});
    return;
  }
  if (!submission() && !$('library-dialog').open) notify('You can organize the shelf before selecting a student.');
  renderLibrary(); openDialog('library-dialog', search ? 'library-search' : null);
  if (!search) requestAnimationFrame(() => $('library-tabs').querySelector('button')?.focus());
}
function libraryUseLabel() {
  return submission()?.correction?.asset_id ? 'Replace correction' : 'Use this clip';
}
function applyLibraryTarget() {
  const correction = libraryTarget === 'correction';
  $('library-help').textContent = correction
    ? 'Choose a saved clip. It plays beside Record a correction, and its subtitle fills the correction feedback.'
    : 'Teacher responses are kept separately from student submissions. Preview a response, then attach it to this section.';
  if (browserStorage) $('library-help').textContent += ' Archive a clip to hide it; automatic cleanup and physical deletion are unavailable.';
  $('clip-attach').textContent = correction ? libraryUseLabel() : (willReplaceSectionClip() ? "Replace this section's clip" : 'Attach to this section');
  $('library-save-add').textContent = correction ? 'Save and use this clip' : (willReplaceSectionClip() ? "Save and replace this section's clip" : 'Save and add to this section');
}
function renderLibrary() {
  applyLibraryTarget();
  renderLibraryTagFilters();
  const entries = searchClips(state.library, $('library-search').value, libraryFilter, [...libraryTags]);
  $('library-count').textContent=entries.length+' clips';
  $('library-favorites').setAttribute('aria-pressed',String(libraryFilter==='favorites'));
  $('library-favorites').textContent=libraryFilter==='favorites'?'★ Favorites':'☆ Favorites';
  document.querySelectorAll('#library-tabs [data-filter]').forEach(node => node.setAttribute('aria-pressed', String(node.dataset.filter === libraryFilter)));
  document.querySelectorAll('[data-library-view]').forEach(node => node.setAttribute('aria-pressed', String(node.dataset.libraryView === libraryView)));
  const list = $('library-results'); list.dataset.view = libraryView; list.replaceChildren();
  for (const entry of entries) {
    const card = element('article', 'library-card');
    if (libraryView !== 'list') {
      const image = element('img'); image.alt = ''; image.loading = 'lazy';
      const thumbnail = storage.thumbnailUrl(entry.asset_id);
      if (thumbnail) image.src = thumbnail;
      else void storage.ensureThumbnail(entry.asset_id).then(url => {
        if (url && image.isConnected) image.src = url;
      }).catch(() => {});
      image.onerror = () => {
        const local = storage.thumbnailUrl(entry.asset_id);
        if (cloudStorage && local && image.src !== local) {image.src = local; return;}
        image.removeAttribute('src'); image.style.visibility = 'hidden';
      };
      card.append(image);
    }
    const content = element('div', 'library-card-content');
    content.append(element('h3', 'library-card-title', entry.title || 'Waiting for a title'), element('p', 'library-card-description', entry.description || `${clock(assets.get(entry.asset_id)?.duration)} · v${entry.version || 1}`));
    const tags = element('div', 'tag-row'); (entry.tags || []).slice(0, 5).forEach(tag => tags.append(element('span', 'tag', tag))); content.append(tags);
    const actions = element('div', 'row'); actions.append(button('Preview', () => previewLibrary(entry.id)), button('Edit', () => editLibrary(entry.id)), button(entry.favorite ? '★' : '☆', () => {remember(); entry.favorite = !entry.favorite; dirty(); renderLibrary();}));
    actions.children[2].setAttribute('aria-label', entry.favorite ? 'Remove favorite' : 'Favorite clip');
    if (submission() && !reviewLocked() && !entry.inbox && !entry.archived) actions.append(button(libraryTarget === 'correction' ? libraryUseLabel() : (willReplaceSectionClip() ? "Replace this section's clip" : 'Add to this section'), () => {
      if (attachLibraryEntry(entry.asset_id, entry.title, entry.id)) closeDialog($('library-dialog'));
    }, 'small primary'));
    content.append(actions); card.append(content); list.append(card);
  }
  if (!entries.length) {
    const empty = element('div', 'library-empty'); empty.append(element('h3', '', 'Your next good explanation belongs here.'), element('p', '', $('library-search').value ? 'No matching clips. Try fewer words, another tag, or record a new explanation.' : 'Import a prerecorded clip, or save a correction after recording it.'));
    empty.append(button('Import a clip', () => beginReferenceImport())); list.append(empty);
  }
}
if (cloudStorage) window.addEventListener('still-library-thumbnail-ready', event => {
  // Recover cards that previously showed 404 before an older clip was previewed.
  if ($('library-dialog')?.open && state?.library?.some(entry => entry.asset_id === event.detail?.assetId)) renderLibrary();
});
function previewLibrary(id) {const entry = state.library.find(item => item.id === id); if (!entry) return; previewEntry = id; previewAsset(entry.asset_id, entry.title, entry.description, entry.tags); $('clip-edit').hidden = false; $('clip-attach').disabled = !submission() || entry.inbox || entry.archived;}
function librarySubtitle(libraryId) {
  if (!libraryId || !state) return '';
  return (state.library.find(entry => entry.id === libraryId)?.description || '').trim();
}
function previewAsset(assetId, title, description = '', tags = []) {
  const entry = state.library.find(item => item.asset_id === assetId);
  previewEntry = entry?.id || null;
  $('clip-title').textContent = title || 'Signed feedback';
  if (browserStorage || cloudStorage) $('clip-video').addEventListener('loadedmetadata', () => {
    if ($('clip-video').dataset.asset === String(assetId)) $('clip-video').currentTime = Number(assets.get(assetId)?.trim_start) || 0;
  }, {once: true});
  const caption = (description || entry?.description || '').trim();
  $('clip-description').textContent = caption; $('clip-description').hidden = !caption;
  $('clip-tags').replaceChildren(); tags.forEach(tag => $('clip-tags').append(element('span', 'tag', tag)));
  $('clip-edit').hidden = !previewEntry;
  $('clip-attach').textContent = libraryTarget === 'correction' ? libraryUseLabel() : (willReplaceSectionClip() ? "Replace this section's clip" : 'Attach to this section');
  $('clip-attach').disabled = !submission(); openDialog('clip-dialog', 'clip-attach');
  // Only the explicit Preview action starts the cache lookup/download.
  libraryPreviewPlayer.preview(assetId);
}
function attachAsset(assetId, title, libraryId = null) {
  if (reviewLocked()) return false;
  if (cloudStorage && isLmsTeacher && (!teacherFeedbackOpen || !feedback())) {
    notify('Choose Add feedback or select a feedback timestamp before attaching a clip.', true);
    return false;
  }
  if (!hasResponseRange()) return false;
  const item = ensureFeedback(); if (!item) return false;
  const entry = libraryId ? state.library.find(row => row.id === libraryId) : null;
  const subtitle = (entry?.description || '').trim();
  const replaced = Array.isArray(item.clips) && item.clips.length > 0;
  remember(); item.clips = [{id: uid(), asset_id: assetId, title: (title || entry?.title || 'Signed correction').slice(0, 200), library_id: libraryId}];
  if (subtitle) item.note = subtitle;
  if (entry) entry.used_at = now();
  if (feedbackDraft?.item !== item) {touch(); dirty();}
  persistLifecycleTeacherDraft();
  render(); showFeedback(); notify(replaced ? 'Correction clip replaced.' : 'Correction clip attached to this section.');
  return true;
}
function correctionFeedbackText(correction) {
  if (!correction) return '';
  if (Object.hasOwn(correction, 'note')) return String(correction.note || '');
  return librarySubtitle(correction.library_id);
}
function attachSavedCorrection(assetId, title, libraryId = null) {
  if (reviewLocked()) return false;
  const item = submission();
  if (!item || !assetId) return false;
  const entry = libraryId ? state.library.find(row => row.id === libraryId) : null;
  const subtitle = (entry?.description || '').trim();
  remember();
  const correction = {asset_id: assetId, title: (title || entry?.title || 'Signed correction').slice(0, 200)};
  if (libraryId) correction.library_id = libraryId;
  if (subtitle) correction.note = subtitle;
  item.correction = correction;
  if (entry) entry.used_at = now();
  touch(); dirty(); render();
  hideCorrection();
  correctionVideo.removeAttribute('src'); correctionVideo.dataset.asset = '';
  notify(subtitle ? 'Saved clip ready. Its subtitle is in the correction feedback.' : 'Saved clip ready.');
  return true;
}
function attachLibraryEntry(assetId, title, libraryId = null) {
  const attached = libraryTarget === 'correction'
    ? attachSavedCorrection(assetId, title, libraryId)
    : attachAsset(assetId, title, libraryId);
  if (attached && cloudStorage && assetId && !storage.getNoAutoDownload()) {
    // Attach and Preview both explicitly trigger the same cache-first
    // download. The feedback panel may already be binding this asset;
    // the playback manager coalesces those requests into one transfer.
    void storage.cacheMediaOnDemand(assetId).catch(error =>
      notify('The attached clip could not be cached: ' + error.message, true));
  }
  return attached;
}
function editLibrary(id = null, assetId = null, clipId = null) {
  editEntryId = id; newEntryAsset = assetId; libraryClipId = clipId; const entry = state.library.find(item => item.id === id);
  $('library-title').value = entry?.title || ''; $('library-tags').value = '';
  $('library-description').value = entry?.description || ''; $('library-aliases').value = entry?.aliases?.join(', ') || '';
  $('library-favorite').checked = !!entry?.favorite; renderTagChoices(entry);
  $('replace-library-video').hidden = !entry; $('archive-library').hidden = !entry;
  const deleteButton = $('delete-library');
  deleteButton.hidden = !entry;
  deleteButton.disabled = !!browserStorage;
  deleteButton.title = browserStorage ? 'Physical deletion is unavailable. Archive this clip to hide it.' : '';
  $('library-delete-error').hidden = true;
  $('library-delete-error').textContent = '';
  $('archive-library').textContent = entry?.archived ? 'Restore clip' : 'Archive clip';
  $('library-save-add').hidden = !!entry || !assetId || !submission() || !!clipId;
  openDialog('library-edit-dialog', 'library-title');
}
function beginReferenceImport(replaceId = null) {
  referenceReplace = replaceId;
  $('reference-import').click();
}
function applyWorkspace(data) {
  const retained=studioTabbed()&&studioInitialized?{kind:studioKind,...studioContext(),itemId:studioKind==='lessons'?selectedUnitLesson?.id:state.session.assignment_id,submissionId:state.session.submission_id,directSubmission:!!state.session.submission_id&&!lmsAssignmentContext(state.session.assignment_id)}:null;
  const assetId = selectedAsset;
  // Background server refreshes must not erase foreground library or feedback edits.
  const unsaved = cloudStorage && state && editCount > savedCount;
  const rebased = unsaved ? rebaseMediaWorkspace({base:lastServerWorkspace || data.state,
    local:state, remote:data.state}) : null;
  state = rebased?.state || data.state;
  if(isLmsStudent&&storage?.studentResponseStore&&lmsUser?.id)
    mountSavedWork({storage,accountId:lmsUser.id,classes:()=>lmsClassTree?.classes||[],currentAssignment});
  const restoredPendingLibrary = restorePendingLibrary();
  if (rebased?.conflicts?.length) console.warn('Foreground edits preserved over background media refresh:',rebased.conflicts);
  lastServerWorkspace = cloudStorage ? clone(data.state) : null;
  revision = data.revision;
  ({unitLessons}=workspaceUnitEntries(data));
  selectedUnitLesson = unitLessons.find(item=>item.id===(requestedUnitLessonId||selectedUnitLesson?.id))||null;
  if (selectedUnitLesson) {
    const course=(lmsClassTree?.classes||[]).find(item=>item.id===selectedUnitLesson.class_id);
    const unit=course?.units.find(item=>item.id===selectedUnitLesson.unit_id);
    if(course&&unit)unitDiscussionContext={course,unit};
  } else if (requestedUnitId) {
    const course = (lmsClassTree?.classes || []).find(item => item.id === lmsClassId);
    const unit = course?.units.find(item => item.id === requestedUnitId);
    if (course && unit) unitDiscussionContext = {course, unit};
  }
  restoreWindowView();
  assets = new Map(data.assets.map(item => [item.id, item]));
  const lostAssignmentAccess = Boolean(cloudStorage && isLmsStudent && retained?.kind === 'assignments' && retained.itemId && !lmsAssignmentContext(retained.itemId));
  if (lostAssignmentAccess) {
    state.session.assignment_id = null;
    state.session.submission_id = null;
    state.session.feedback_id = null;
    setStudioEmpty('assignments', {classId: retained.classId || studioContext().classId, unitId: retained.unitId || studioContext().unitId});
  } else if (!currentAssignment()) {
    state.session.assignment_id = state.assignments[0]?.id || null;
  }
  const preserveEmpty = cloudStorage && isLmsStudent && !state.session.submission_id && !!lmsAssignmentContext(state.session.assignment_id);
  if (!submission() && !preserveEmpty && !lostAssignmentAccess) state.session.submission_id = submissions()[0]?.id || null;
  // Loading a workspace must not select unrelated content behind an empty unit.
  if(studioTabbed() && !(typeof studioDraftTarget !== 'undefined' && studioDraftTarget) && !(typeof studioLibraryEntry !== 'undefined' && studioLibraryEntry)){
    if(studioEmptyContext)setStudioEmpty(studioKind,studioContext());
    if((isLmsTeacher&&lmsDashboard?.content_lifecycle_active||isLmsStudent&&lmsDashboard?.class_blobs_student)&&!studioEmptyContext){
      const valid=studioKind==='lessons'?studioLessons().some(row=>row.item.id===selectedUnitLesson?.id):!!lmsAssignmentContext(state.session.assignment_id);
      if(!valid){unitDiscussionContext=null;selectedUnitLesson=null;state.session.assignment_id=state.session.submission_id=state.session.feedback_id=null;setStudioEmpty(studioKind,studioContext());}
    }
  }
  undoHistory = []; savedCount = editCount; clearTimeout(saveTimer);
  updateFolderPaths(data);
  selectedAsset = assetId === submission()?.asset_id ? assetId : null;
  $('save-state').textContent = 'Saved locally'; $('save-state').classList.remove('failed');
  if (isLmsStudent) {
    checkedStudentReview = null;
    lastRequestedStudentReviewAssignment = null;
  }
  render();
  cacheCurrentTeacherAssignment();
  if(typeof studioLiveSync!=='undefined')studioLiveSync?.targetChanged?.();
  if (restoredPendingLibrary) dirty();
}
function deletedClipUseCount(entry) {
  let count = 0;
  for (const row of state.submissions || []) {
    for (const item of row.feedback || []) count += (item.clips || []).filter(clip => clip.asset_id === entry.asset_id).length;
    const correction = row.correction;
    if (correction?.asset_id === entry.asset_id) count += 1;
  }
  return count;
}
async function deleteLibraryClip(id) {
  if (browserStorage) return notify('Physical library deletion is unavailable. Archive the clip to hide it.', true);
  const entry = state.library.find(item => item.id === id);
  if (!entry) return;
  const count = deletedClipUseCount(entry);
  const message = cloudStorage
    ? count
      ? `Remove this clip from the Library? It is attached to ${count} review section${count === 1 ? '' : 's'}. Those reviews will keep their video; unreferenced cloud media will be cleaned up.`
      : 'Delete this clip from the Library? Unreferenced cloud media will be queued for cleanup.'
    : count
      ? `Delete this clip? It is used in ${count} student response${count === 1 ? '' : 's'}. The video moves to deleted files and those responses are removed.`
      : 'Delete this clip? The video moves to deleted files.';
  if (!confirm(message)) return;
  await work(cloudStorage ? 'Removing Library clip…' : 'Moving the clip to deleted files…', async () => {
    let data;
    try {
      await saveNow();
      data = await storage.deleteLibraryClip(id, revision);
    } catch (error) {
      const status = $('library-delete-error');
      status.textContent = error.message || 'Could not delete this clip. Please try again.';
      status.hidden = false;
      throw error;
    }
    if ($('library-edit-dialog').open) closeDialog($('library-edit-dialog'));
    if ($('clip-dialog').open) closeDialog($('clip-dialog'));
    applyWorkspace(data);
    if ($('library-dialog').open) renderLibrary();
    notify(cloudStorage ? 'Clip removed from Library. Existing review attachments are preserved.' : 'Clip deleted. The video is in deleted files.');
  });
}
async function openCleanup() {
  if (browserStorage || cloudStorage) return notify('Automatic cleanup is unavailable in this edition.', true);
  const ready = await work('Checking evaluated reviews…', async () => {
    await saveNow();
    const data = await storage.cleanupStatus();
    if (data.revision !== revision) throw new Error('The workspace changed in another window. Reload before cleanup.');
    const list = $('cleanup-reviews'); list.replaceChildren();
    for (const review of data.reviews) {
      const label = element('label', 'checkbox');
      const input = document.createElement('input'); input.type = 'checkbox'; input.value = review.id; input.disabled = !!review.reason;
      input.addEventListener('change', () => {$('cleanup-confirm').disabled = !list.querySelector('input:checked');});
      label.append(input, document.createTextNode(review.name + (review.reason ? ' — ' + review.reason : ' — evaluated MP4 saved'))); list.append(label);
    }
    $('cleanup-empty').hidden = data.reviews.some(review => !review.reason);
    $('cleanup-confirm').disabled = true;
    return true;
  });
  if (ready) openDialog('cleanup-dialog');
}
async function cleanSelectedReviews() {
  if (browserStorage || cloudStorage) return notify('Automatic cleanup is unavailable in this edition.', true);
  const ids = [...$('cleanup-reviews').querySelectorAll('input:checked')].map(input => input.value);
  if (!ids.length) return;
  await work('Cleaning up working media…', async () => {
    await saveNow();
    const data = await storage.cleanupReviews(ids, revision);
    closeDialog($('cleanup-dialog'));
    selectedAsset = null; destroyPreview();
    applyWorkspace(data);
    if ($('library-dialog').open) renderLibrary();
    notify(`${data.cleaned_reviews} review${data.cleaned_reviews === 1 ? '' : 's'} cleaned up. ${(data.removed_bytes / 1048576).toFixed(1)} MB freed. Timestamps and subtitles kept.`);
  });
}
async function pickReference() {
  if (browserStorage) return notify('Choose a clip file in the browser.', true);
  const replacing = referenceReplace;
  await work(replacing ? 'Choose a new clip version…' : 'Choose a clip…', async () => {
    const data = await storage.pickReference();
    if (data.cancelled) {referenceReplace = null; return;}
    const asset = data.asset;
    assets.set(asset.id, asset);
    if (asset.warning) notify(asset.warning, true);
    if (replacing) {
      remember();
      const entry = state.library.find(item => item.id === replacing);
      if (entry) {entry.asset_id = asset.id; entry.version = (entry.version || 1) + 1;}
      dirty(); await saveNow();
      notify('New version saved. Previously attached feedback keeps its original video.');
    } else editLibrary(null, asset.id);
    referenceReplace = null; renderLibrary();
  });
}
async function importReference(file) {
  let asset;
  const save = async () => {
    asset = await upload(file, 'reference');
    if (referenceReplace) {remember(); const entry = state.library.find(item => item.id === referenceReplace); if (entry) {entry.asset_id = asset.id; entry.job_id = asset.job_id; entry.version = (entry.version || 1) + 1;} dirty(); if (!cloudStorage) await saveNow();}
  };
  if (cloudStorage) await save();
  else await work(referenceReplace ? 'Saving a new clip version…' : 'Importing your reference clip…', save);
  if (asset && !referenceReplace) {
    if (cloudStorage) {
      remember();
      const entry={id:uid(),asset_id:asset.id,job_id:asset.job_id,
        title:file.name || 'Library clip',tags:[],description:'',aliases:[],
        category:'General feedback',favorite:false,archived:false,inbox:false,version:1,used_at:0};
      state.library.push(entry); dirty(); renderLibrary(); editLibrary(entry.id);
    } else editLibrary(null, asset.id);
  }
  referenceReplace = null; renderLibrary();
}
// All ordinary camera captures use recordStudentSubmission. These callbacks
// only decide where the resulting clip is saved and how it is attached.
function syncCorrectionSubtitle() {
  const caption = $('correction-subtitle');
  if (!caption) return;
  const correction = showingCorrection ? submission()?.correction : null;
  const note = correction ? correctionFeedbackText(correction).trim() : '';
  caption.textContent = note;
  caption.hidden = !note;
}
async function openRecorder(mode = 'section') {
  const target = mode === 'library' ? 'library' : mode === 'submission' ? 'submission' : 'section';
  if (teacherRecorderActive || busy || (target !== 'library' && (reviewLocked() || !submission()))) return;
  if (target === 'library' && isLmsStudent) return;
  if (target === 'section' && cloudStorage && isLmsTeacher && (!teacherFeedbackOpen || !feedback())) {
    notify('Choose Add feedback or select a feedback timestamp before recording a response.', true);
    return;
  }
  if (target === 'section' && (!hasResponseRange() || !ensureFeedback())) return;
  const sourceSubmission = submission()?.id || null;
  const sourceFeedback = target === 'section' ? feedback()?.id || null : null;
  let uploadedAsset = null, uploadedFile = null;
  hideCorrection(); pausePreview();
  teacherRecorderActive = true;
  try {
    await recordStudentSubmission({
      // Feedback clips use the student assignment recorder's exact camera UI and
      // defaults. Only the action label and attachment destination are different.
      ...(target === 'section' ? {} : {
        title: target === 'library' ? 'Record a library clip' : 'Record a correction',
        defaultNoAudio: true,
        countdownSeconds: Number(state?.session?.countdown ?? 3),
      }),
      submitLabel: 'Save',
      onClose: () => {teacherRecorderActive = false; if (!isLmsStudent) applyShortcutLabels();},
      onError: error => console.error('Teacher recording:', error),
      onSubmit: async file => {
        let committed = !!cloudStorage;
        const save = async () => {
          if (target !== 'library' && submission()?.id !== sourceSubmission)
            throw new Error('The selected submission changed. The recording was not attached.');
          if (target === 'section' && feedback()?.id !== sourceFeedback)
            throw new Error('The selected feedback changed. The recording was not attached.');
          // A failed workspace save can be retried with the same uploaded asset.
          if (uploadedFile !== file) {
            uploadedAsset = await upload(file, target === 'library' ? 'reference' : 'correction');
            uploadedFile = file;
          }
          const asset = uploadedAsset, title = file.name || 'Signed correction';
          const tags = [];
          if (target === 'library') {
            if (!state.library.some(item => item.asset_id === asset.id)) {
              remember();
              state.library.push({id:uid(),asset_id:asset.id,job_id:asset.job_id,title,tags,description:'',
                aliases:[],category:'General feedback',favorite:false,archived:false,
                inbox:false,version:1,used_at:now()});
              dirty();
            }
            renderLibrary();
          } else if (target === 'submission') {
            remember();
            submission().correction = {asset_id:asset.id,title};
            if (tags.length) {
              let entry = state.library.find(item => item.asset_id === asset.id);
              if (!entry) {
                entry = {id:uid(),asset_id:asset.id,title,tags,description:'',
                  aliases:[],category:'General feedback',favorite:false,archived:false,
                  inbox:false,version:1,used_at:now()};
                state.library.push(entry);
              }
              submission().correction.library_id = entry.id;
            }
            touch(); dirty(); render();
          } else {
            if (feedback()?.clips?.[0]?.asset_id !== asset.id && !attachAsset(asset.id,title))
              throw new Error('Could not attach the signed feedback clip.');
            if (tags.length) {
              let entry = state.library.find(item => item.asset_id === asset.id);
              if (!entry) {
                entry = {id:uid(),asset_id:asset.id,title,tags,description:'',
                  aliases:[],category:feedback()?.category || 'General feedback',
                  favorite:false,archived:false,inbox:false,version:1,used_at:now()};
                state.library.push(entry);
              }
              if (feedback()?.clips?.[0]) feedback().clips[0].library_id = entry.id;
              dirty(); renderEditor();
            }
          }
          if (target === 'library') editLibrary(state.library.find(item => item.asset_id === asset.id)?.id || null);
          if (!cloudStorage) {await saveNow(); committed = true;}
        };
        if (cloudStorage) await save();
        else await work('Saving your signed correction…', save);
        if (!committed) throw new Error('The recording could not be saved. Retry without re-recording.');
      },
    });
  } catch (error) {
    teacherRecorderActive = false;
    notify('Could not open the recorder: '+error.message,true);
  }
}
function syncCorrectionControl() {
  const correction = submission()?.correction;
  const ready = !!(submission() && correction?.asset_id);
  if (!ready && showingCorrection) hideCorrection();
  else if (ready && showingCorrection && correctionVideo.dataset.asset !== correction.asset_id) hideCorrection();
}
function hideCorrection() {
  if (!showingCorrection) return;
  correctionVideo.pause();
  showingCorrection = false;
  videoShell().classList.remove('showing-correction');
  correctionVideo.hidden = true;
  syncCorrectionSubtitle();
  syncCorrectionControl();
  updateTransport();
  syncStudentPreview(true);
}
function deleteCorrection() {
  const item = submission();
  if (!item?.correction?.asset_id) return;
  if (!confirm('Delete this correction? Library clips stay available.')) return;
  remember();
  delete item.correction;
  correctionVideo.pause();
  correctionVideo.removeAttribute('src');
  correctionVideo.dataset.asset = '';
  touch();
  dirty();
  render();
}
function playCorrection() {
  if (showingCorrection) {hideCorrection(); return;}
  const correction = submission()?.correction;
  if (!correction?.asset_id) return;
  video.pause();
  if (correctionVideo.dataset.asset !== correction.asset_id) {
    correctionVideo.dataset.asset = correction.asset_id;
    const cached = storage.mediaUrl(correction.asset_id);
    if (cached) correctionVideo.src = cached;
    else if (cloudStorage) {
      void storage.bindPlayer(correctionVideo,correction.asset_id,{
        userInitiated:true,onError:error=>notify('Correction could not load: '+error.message,true)
      }).then(()=>{if (showingCorrection && correctionVideo.getAttribute('src')) void correctionVideo.play().catch(()=>{});});
    }
  }
  destroyPreview();
  showingCorrection = true;
  videoShell().classList.add('showing-correction');
  correctionVideo.hidden = false;
  correctionVideo.currentTime = (browserStorage || cloudStorage) ? Number(assets.get(correction.asset_id)?.trim_start) || 0 : 0;
  syncCorrectionSubtitle();
  syncCorrectionControl();
  updateTransport();
  if (correctionVideo.getAttribute('src'))
    correctionVideo.play().catch(error => notify('Correction could not play: ' + error.message, true));
}
function rememberExport(id, data) {
  const local = state.submissions.find(row => row.id === id);
  if (!local) return;
  if (data.last_export) local.last_export = data.last_export;
  if (Number.isInteger(data.export_count)) local.export_count = data.export_count;
  if (data.submission_status && local.status !== 'In progress') local.status = data.submission_status;
  // A newer revision may include another window's edits. Keep conflict
  // protection until the entire local snapshot can be refreshed safely.
}
async function applyFinishedExport(id, data) {
  if (evaluatedFolderSelected()) {await refreshEvaluatedFolder(); return;}
  const fresh = await readWorkspace();
  if (savedCount !== editCount) {
    rememberExport(id, data);
    applyExportIndicators(fresh);
    render(); return;
  }
  state = fresh.state; revision = fresh.revision;
  restoreWindowView();
  assets = new Map(fresh.assets.map(asset => [asset.id, asset]));
  render();
}
function applyExportIndicators(data) {
  const indicators = new Map(data.state.submissions.map(item => [item.id, item]));
  let changed = false;
  for (const item of state.submissions) {
    const count = indicators.get(item.id)?.evaluated_export_count || 0;
    const uploaded = !!indicators.get(item.id)?.evaluated_uploaded;
    if (item.evaluated_export_count !== count || !!item.evaluated_uploaded !== uploaded) changed = true;
    item.evaluated_export_count = count;
    item.evaluated_uploaded = uploaded;
  }
  return changed;
}
async function refreshExportIndicators() {
  if (!state) return;
  const path = state.session.source_folder;
  try {
    const data = await readWorkspace();
    if (path !== state.session.source_folder) return;
    if (applyExportIndicators(data)) renderProgress();
    labelExportButtons();
  }
  catch (error) {console.error('Could not refresh evaluated files:', error);}
}
function scheduleEvaluatedRefresh() {
  clearTimeout(evaluatedRefresh);
  if (evaluatedFolderSelected()) evaluatedRefresh = setTimeout(refreshEvaluatedFolder, 2000);
}
function scheduleSourceRefresh() {
  clearTimeout(sourceRefresh);
  if (state?.session.source_folder && !evaluatedFolderSelected()) sourceRefresh = setTimeout(refreshSourceFolder, 10000);
}
async function refreshSourceFolder() {
  clearTimeout(sourceRefresh);
  if (!state?.session.source_folder || evaluatedFolderSelected()) return;
  if (sourceLoading || document.hidden || busy || saving || savedCount !== editCount) {scheduleSourceRefresh(); return;}
  const path = state.session.source_folder;
  const assignmentId = state.session.assignment_id;
  const startingEditCount = editCount;
  const startingRevision = revision;
  try {
    sourceLoading = true;
    const data = await storage.openFolder(path, assignmentId, startingRevision);
    if (busy || path !== state.session.source_folder || assignmentId !== state.session.assignment_id || startingEditCount !== editCount) return;
    revision = data.revision;
    const known = new Set(state.submissions.map(item => item.id));
    const added = data.state.submissions.filter(item => !known.has(item.id));
    const missing = data.not_submitted || [];
    const availabilityChanged = data.assets.some(asset => !!asset.source_missing !== !!assets.get(asset.id)?.source_missing);
    const exportsChanged = applyExportIndicators(data);
    const libraryChanged = browserStorage && JSON.stringify(data.state.library) !== JSON.stringify(state.library);
    if (!added.length && !availabilityChanged && !exportsChanged && !libraryChanged && JSON.stringify(missing) === JSON.stringify(notSubmitted)) return;
    state.submissions.push(...added);
    if (libraryChanged) state.library = data.state.library;
    assets = new Map(data.assets.map(asset => [asset.id, asset]));
    notSubmitted = missing;
    render();
  } catch (error) {
    // Empty folders stop importing once their optional log is removed.
    // Refresh the roster separately so old informational tiles still disappear.
    try {
      const data = await readWorkspace();
      if (!busy && path === state.session.source_folder && assignmentId === state.session.assignment_id) {
        assets = new Map(data.assets.map(asset => [asset.id, asset]));
        notSubmitted = data.not_submitted || [];
        applyExportIndicators(data);
        render();
      }
    } catch {}
    console.error('Could not refresh source folder:', error);
  }
  finally {sourceLoading = false; scheduleSourceRefresh();}
}
async function refreshEvaluatedFolder() {
  clearTimeout(evaluatedRefresh);
  if (!evaluatedFolderSelected()) return;
  if (evaluatedLoading) {scheduleEvaluatedRefresh(); return;}
  const path = state.session.source_folder;
  try {
    if (document.hidden || busy) return;
    evaluatedLoading = true;
    const data = await storage.openFolder(path);
    if (busy || state.session.source_folder !== path) return;
    const oldVersions = JSON.stringify([...assets.values()].map(asset => [asset.id, asset.evaluated_version]));
    const newVersions = JSON.stringify(data.assets.map(asset => [asset.id, asset.evaluated_version]));
    if (oldVersions === newVersions) return;
    const currentVersion = assets.get(selectedAsset)?.evaluated_version;
    rememberPosition();
    state.submissions = data.state.submissions;
    assets = new Map(data.assets.map(asset => [asset.id, asset]));
    for (const item of state.submissions) item.position = localPositions[item.id] || 0;
    if (currentVersion !== assets.get(selectedAsset)?.evaluated_version) selectedAsset = null;
    render(); viewChanged();
  } catch (error) {console.error('Could not refresh evaluated folder:', error);}
  finally {evaluatedLoading = false; scheduleEvaluatedRefresh();}
}
async function saveCloudReview({publish=false}={}) {
  const item=submission();
  if(!item||item.published||!storage.lifecycle||cloudReviewWrites.has(item.id))return;
  try {
    if(teacherFeedbackOpen) {
      if(!await completeTeacherFeedback())return;
      closeTeacherFeedbackPanel();
    }
    cloudReviewWrites.add(item.id);
    const stage=$('review-stage'),feedbackPanel=$('feedback-panel');
    stage.inert=true;feedbackPanel.inert=true;
    let result;
    try {
      result=publish ? await storage.lifecycle.publish(item)
        : await storage.lifecycle.saveCloud(item);
    }finally{
      cloudReviewWrites.delete(item.id);
      stage.inert=false;feedbackPanel.inert=false;
    }
    $('save-state').textContent=result?.queued
      ? (publish?'Publish queued on device':'Save queued on device')
      : (publish?'Publication queued':'Saved to cloud');
    if(publish && !result?.queued) {
      applyWorkspace(await storage.loadWorkspace());
      selectedAsset=null;
    }
    render();
  }catch(error) {
    // The local snapshot and cloud intent are retained for the retry queue.
    $('save-state').textContent=(publish?'Publish':'Save')+' queued · local copy retained';
    console.warn('Cloud review write deferred:',error.message);
  }
}
async function publishCloudReview() {
  if(storage.lifecycle) return saveCloudReview({publish:true});
  const item=submission();
  if (!item || reviewLocked(item) || !!feedbackDraft || !canExport(item) || (!item.generic && !item.in_progress_locked) || publishingReviews.has(item.id)) return;
  publishingReviews.add(item.id);
  renderPlayer(); renderEditor();
  try {
    await saveNow();
    // Publication is a D1 metadata transition. The existing browser playback
    // timeline is shared by both views; no MP4 is rendered or uploaded.
    await storage.publishReview(item);
    applyWorkspace(await storage.loadWorkspace());
    selectedAsset = null;
    render();
  } catch (error) {console.error('Could not publish review:', error); notify(error.message, true);}
  finally {publishingReviews.delete(item.id); render();}
}


async function exportFeedback() {
  const item = submission();
  if (!item || exportJobs.has(item.id) || reviewLocked(item)) return;
  if (!canExport(item)) {notify('Add a correction clip or written note before exporting feedback.', true); return;}
  const folder = state.session.source_folder || '';
  exportJobs.set(item.id, null); labelExportButtons();
  try {
    await saveNow();
    const snapshotRevision = revision;
    const snapshotEdits = editCount;
    const composition = await currentComposition(item);
    notify('Export started. Rendering video in this browser.');
    const result = await renderExportVideo(composition);
    if (revision !== snapshotRevision || editCount !== snapshotEdits) throw new Error('The review changed during rendering. Export again.');
    const exportOptions = {submissionId: item.id, sourceFolder: folder, revision: snapshotRevision,
      filename: exportFilename(item), exportCount: exportCount(item) + 1,
      submissionStatus: item.feedback.every(row => row.note?.trim() || row.clips?.length) ? 'Exported' : 'In progress'};
    if (cloudStorage) exportOptions.renderKey = await storage.fingerprint(item, state.library);
    const previousExport = item.last_export;
    const data = await storage.saveExport(exportOptions, result.blob);
    if (browserStorage) await applyFinishedExport(item.id, data);
    else {
      try {
        if (revision !== snapshotRevision || editCount !== snapshotEdits) throw new Error('The review changed while saving the export. Export again.');
        const exportedState = clone(state);
        const exported = exportedState.submissions.find(row => row.id === item.id);
        if (!exported) throw new Error('The review is no longer available.');
        exported.last_export = data.last_export;
        exported.export_count = data.export_count;
        exported.status = data.submission_status;
        const saved = await storage.saveWorkspace(exportedState, snapshotRevision);
        state = exportedState;
        revision = saved.revision;
        $('save-state').textContent = 'Saved locally';
        $('save-state').classList.remove('failed');
      } catch (error) {
        await storage.discardExport(data).catch(() => {});
        throw error;
      }
      await storage.discardExport({last_export: previousExport}).catch(() => {});
      render();
    }
    const drafts = item.feedback.filter(row => !row.note.trim() && !row.clips.length).length;
    notify(`${data.filename} exported. Saved in ${data.saved_directory}.${drafts ? ' Empty drafts remain saved for later.' : ''}`);
  } catch (error) {if (error.name !== 'AbortError') notify(error.message, true);}
  finally {exportJobs.delete(item.id); labelExportButtons();}
}
async function currentComposition(item = submission()) {
  if (!browserStorage && !cloudStorage) return videoComposition(item, assets, state.library);
  const ids = new Set([item.asset_id, ...(item.feedback || []).flatMap(row => (row.clips || []).map(clip => clip.asset_id)), item.correction?.asset_id].filter(Boolean));
  const media = await storage.resolveExportMedia(ids);
  return videoComposition(item, assets, state.library, id => media.get(id));
}
async function renderExportVideo(composition, {showProgress = true} = {}) {
  if (renderTask) throw new Error('Wait for the current export to finish rendering, or cancel it first.');
  const task = {controller: new AbortController()};
  renderTask = task;
  if (showProgress) {
    $('render-status').hidden = false; $('render-progress').value = 0;
    $('render-message').textContent = 'Preparing final export in this browser…';
  }
  try {
    return await renderVideo(composition, {signal: task.controller.signal, onProgress: showProgress ? value => {
      $('render-progress').value = value; $('render-message').textContent = `Rendering final export · ${Math.floor(value * 100)}%`;
    } : undefined});
  } finally {if (renderTask === task) {renderTask = null; if (showProgress) $('render-status').hidden = true;}}
}
function pausePreview() {
  if (previewPlayback) previewPlayback.playing = false;
  video.pause();
  for (const entry of previewOverlays) entry.video.pause();
  previewTail?.video.pause();
  updateTransport();
}
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
function studentPreviewOn() {
  const item = submission();
  if (!item || item.cleaned_at || showingCorrection) return false;
  // With no inserted feedback, use native source-video playback instead of an
  // empty overlay timeline. This also restores Play after automatic Undo.
  // Cloudflare never previews a draft. Only final published reviews use the
  // logical playback timeline (legacy rendered publications have no clips).
  if (cloudStorage) return false; // Always use native student media; feedback is a pause marker, not an inserted timeline.
  return $('student-preview').checked;
}
function previewTimeline() {
  const item = submission();
  if (!item) return null;
  const duration = activeDuration();
  const condensed = studentPreviewTimeline(item.feedback, duration, clip => {
    const entry = previewOverlays.find(row => row.clip.asset_id === clip.asset_id);
    return entry ? clipDuration(entry) : assets.get(clip.asset_id)?.duration || 0;
  });
  // This timeline is only used for finalized, published cloud reviews.
  // Unpublished teacher playback always stays on the unmodified source video.
  let timeline = condensed || {start: 0, end: 0, items: []};
  if (item.correction?.asset_id) {
    const length = previewTail ? clipDuration(previewTail) : assets.get(item.correction.asset_id)?.duration || 0;
    const start = timeline.end;
    const note = correctionFeedbackText(item.correction);
    timeline.items.push({tail: true, item: {id: 'correction', note, clips: [item.correction]},
      sectionStart: start, start, end: start + length, sourceStart: activeDuration(), sourceEnd: activeDuration(), clipLength: length});
    timeline.end += length;
  }
  return timeline.items.length ? timeline : null;
}
function applyPreviewFrame(timeline = previewTimeline()) {
  if (!previewPlayback || !timeline || video.readyState < 1) return;
  const mapped = previewStudentTime(timeline, previewPlayback.time, activeDuration());
  if (mapped.holding || !previewPlayback.playing) video.pause();
  if (mapped.holding) previewWaiting = false;
  if (Math.abs(video.currentTime - mapped.student) > (mapped.holding || !previewPlayback.playing ? .005 : .15)) {
    previewSeeking = true;
    video.currentTime = mapped.student;
  }
  if (!mapped.holding && previewPlayback.playing && video.paused && !video.seeking && !video.ended) {
    video.play().catch(error => {previewPlayback.playing = false; notify('Video could not play: ' + error.message, true);});
  }
}
function setPreviewTime(time, timeline = previewTimeline()) {
  if (!previewPlayback || !timeline) return;
  previewPlayback.time = clamp(time, timeline.start, timeline.end);
  previewPlayback.wall = performance.now();
  if (previewPlayback.time >= timeline.end - .01) {previewPlayback.time = timeline.end; previewPlayback.playing = false;}
  applyPreviewFrame(timeline); syncPlayback(true); updateTransport();
}
function advancePreview() {
  const timeline = previewTimeline();
  if (!previewPlayback || !timeline) return;
  const now = performance.now(), elapsed = Math.max(0, (now - previewPlayback.wall) / 1000);
  previewPlayback.wall = now;
  if (previewPlayback.playing) {
    const mapped = previewStudentTime(timeline, previewPlayback.time, activeDuration());
    const section = previewSectionAt(timeline, previewPlayback.time);
    if (mapped.holding && !video.seeking) previewPlayback.time += elapsed * video.playbackRate;
    else if (!video.paused && !video.seeking && !previewWaiting) {
      // Stop at the hold boundary before advancing the response on wall time.
      previewPlayback.time = section.sectionStart + Math.min(video.currentTime, section.sourceEnd) - section.sourceStart;
    } else if (video.ended) {
      previewPlayback.time = section.sectionStart + section.sourceEnd - section.sourceStart;
    }
    const selected = looping && timeline.items.find(row => row.item.id === feedback()?.id);
    if (selected && previewPlayback.time >= selected.end) previewPlayback.time = selected.start;
    else if (previewPlayback.time >= timeline.end) {previewPlayback.time = timeline.end; previewPlayback.playing = false;}
  }
  applyPreviewFrame(timeline); syncPlayback(); updateTransport();
}
function destroyPreview() {
  previewPlayback = null; previewWaiting = false;
  cancelAnimationFrame(previewRaf); previewRaf = 0;
  if (previewTail) {previewTail.video.pause(); previewTail.box.remove(); previewTail = null;}
  for (const entry of previewOverlays) {entry.video.pause(); entry.box.remove(); entry.tools.remove();}
  previewOverlays = []; previewKey = '';
  $('feedback-subtitle').textContent = ''; $('feedback-subtitle').hidden = true;
  $('feedback-timestamp').textContent = ''; $('feedback-timestamp').hidden = true;
  $('preview-controls').replaceChildren(); $('preview-controls').hidden = true;
}
function previewSignature() {
  const item = submission();
  if (!item) return '';
  return item.id + '\n' + [...item.feedback].sort((a, b) => a.start - b.start || String(a.id).localeCompare(String(b.id))).map(row => [row.id, row.start, row.end, ...row.clips.map(clip => `${clip.id || ''}:${clip.asset_id}`)].join('|')).join('\n') + '\ntail:' + (item.correction?.asset_id || '');
}
function rebindPreview() {
  const rows = submission()?.feedback || [];
  for (const entry of previewOverlays) {
    const item = rows.find(row => row.id === entry.item.id);
    const clip = item?.clips.find(row => row.id === entry.clip.id);
    if (!item || !clip) return false;
    entry.item = item; entry.clip = clip;
  }
  if (previewTail) previewTail.clip = submission().correction;
  return true;
}
function clipDuration(entry) {
  if (browserStorage || cloudStorage) return clipAssetDuration(entry.clip.asset_id);
  if (Number.isFinite(entry.video.duration) && entry.video.duration > 0) return entry.video.duration;
  return assets.get(entry.clip.asset_id)?.duration || 0;
}
function latestPreviewItem(current, timeline) {
  return timeline?.items.reduce((latest, row) => row.start <= current && current < row.end && (!latest || row.start >= latest.start) ? row : latest, null);
}
function subtitleText(row) {
  if (!row) return '';
  if (row.tail) return row.item.note;
  const clip = row.item.clips?.at(-1);
  return (clip && (clip.subtitle || librarySubtitle(clip.library_id))) || (row.item.note || '').trim();
}
function positionOverlay(entry, commit = false) {
  if (entry === previewTail) return;
  const shell = $('video-shell');
  const width = shell.clientWidth, height = shell.clientHeight;
  let x = entry.x, y = entry.y;
  if (video.readyState >= 1 && entry.video.readyState >= 1 && width && height && entry.video.videoWidth) {
    const videoHeight = (width * entry.size - 2) * entry.video.videoHeight / entry.video.videoWidth + 2;
    x = clamp(x, 0, Math.max(0, 1 - entry.size));
    y = clamp(y, 0, Math.max(0, 1 - videoHeight / height));
  }
  if (commit) {entry.x = x; entry.y = y;}
  entry.box.style.left = x * 100 + '%';
  entry.box.style.top = y * 100 + '%';
}
function resizeOverlay(entry, delta, commit = true) {
  entry.size = clamp(entry.size + delta, .1, .8);
  entry.box.style.width = entry.size * 100 + '%';
  positionOverlay(entry, commit);
  if (commit) saveOverlay(entry);
}
function saveOverlay(entry) {
  if (reviewLocked() || isLmsStudent) return;
  rebindPreview();
  const overlay = {x: entry.x, y: entry.y, size: entry.size};
  if (![overlay.x, overlay.y, overlay.size].every(Number.isFinite) || overlay.x < 0 || overlay.x > 1 || overlay.y < 0 || overlay.y > 1 || overlay.size < .1 || overlay.size > .8) return;
  if (JSON.stringify(entry.clip.overlay) === JSON.stringify(overlay)) return;
  remember(); entry.clip.overlay = {...overlay}; dirty();
}
function moveOverlay(entry, dx, dy) {if (reviewLocked() || isLmsStudent) return; entry.x += dx; entry.y += dy; positionOverlay(entry, true); saveOverlay(entry);}
function setPreviewMediaSource(player, assetId) {
  const local = storage.mediaUrl(assetId);
  if (local) {player.src = local; return;}
  if (!cloudStorage) return;
  // Do not prefetch teacher overlays when the user disabled automatic
  // downloads. The main Play action can request an active feedback clip.
  if (storage.getNoAutoDownload()) return;
  void storage.cachedPlaybackUrl(assetId,{automatic:true}).then(url => {
    if (player.isConnected && !player.getAttribute('src')) {player.src = url; player.load();}
  }).catch(error => console.warn('Feedback media unavailable:', error.message));
}
function makeTeacherOverlay(item, clip, index) {
  const box = element('div', 'teacher-overlay overlay-handle');
  box.hidden = true; box.tabIndex = 0; box.setAttribute('role', 'group');
  box.setAttribute('aria-label', (clip.title || 'Teacher response') + ' - drag or use arrow keys to move');
  const player = element('video');
  setPreviewMediaSource(player, clip.asset_id); player.playsInline = true; player.muted = true; player.preload = 'auto';
  box.append(player); $('video-shell').append(box);
  const tools = element('div', 'overlay-tools'), label = element('span', 'response-title', clip.title || 'Teacher response');
  const smaller = element('button', 'small', '-'), larger = element('button', 'small', '+'), audio = element('button', 'small', 'Unmute');
  for (const node of [smaller, larger, audio]) node.type = 'button';
  const editable = !isLmsStudent && !reviewLocked();
  smaller.hidden = larger.hidden = !editable;
  if (!editable) box.style.pointerEvents = 'none';
  smaller.setAttribute('aria-label', 'Shrink teacher response'); larger.setAttribute('aria-label', 'Enlarge teacher response');
  audio.setAttribute('aria-label', 'Unmute teacher response'); audio.setAttribute('aria-pressed', 'false');
  tools.append(label, smaller, larger); tools.hidden = true;
  const defaults = {x: .65 - (index % 2) * .34, y: .04 + (index % 3) * .22, size: .32};
  const entry = {item, clip, box, video: player, tools, label, ...defaults, ...clip.overlay, pending: false, failed: false};
  previewOverlays.push(entry); resizeOverlay(entry, 0, false);
  smaller.addEventListener('click', () => resizeOverlay(entry, -.05));
  larger.addEventListener('click', () => resizeOverlay(entry, .05));
  for (const [name, text, x, y] of [['left', '←', -.02, 0], ['up', '↑', 0, -.02], ['down', '↓', 0, .02], ['right', '→', .02, 0]]) {
    const control = element('button', 'small', text); control.type = 'button';
    control.setAttribute('aria-label', 'Move teacher response ' + name);
    control.hidden = !editable;
    control.addEventListener('click', () => moveOverlay(entry, x, y)); tools.append(control);
  }
  tools.append(audio); $('preview-controls').append(tools);
  audio.addEventListener('click', () => {
    player.muted = !player.muted; audio.textContent = player.muted ? 'Unmute' : 'Mute';
    audio.setAttribute('aria-label', audio.textContent + ' teacher response'); audio.setAttribute('aria-pressed', String(!player.muted));
  });
  let drag = null;
  box.addEventListener('pointerdown', event => {
    if (!editable || event.button !== 0) return;
    event.preventDefault(); drag = {x: event.clientX, y: event.clientY, left: entry.x, top: entry.y}; box.setPointerCapture(event.pointerId); box.focus();
  });
  box.addEventListener('pointermove', event => {
    if (!drag) return;
    entry.x = drag.left + (event.clientX - drag.x) / $('video-shell').clientWidth;
    entry.y = drag.top + (event.clientY - drag.y) / $('video-shell').clientHeight;
    positionOverlay(entry, true);
  });
  const endDrag = () => {if (!drag) return; drag = null; saveOverlay(entry);};
  box.addEventListener('pointerup', endDrag); box.addEventListener('pointercancel', endDrag); box.addEventListener('lostpointercapture', endDrag);
  box.addEventListener('keydown', event => {
    const shifts = {ArrowLeft: [-.02, 0], ArrowRight: [.02, 0], ArrowUp: [0, -.02], ArrowDown: [0, .02]};
    if (!shifts[event.key]) return;
    event.preventDefault(); event.stopPropagation(); moveOverlay(entry, ...shifts[event.key]);
  });
  player.addEventListener('loadedmetadata', () => syncPlayback(true));
  player.addEventListener('seeked', () => syncPlayback());
  player.addEventListener('error', () => {entry.failed = true; label.textContent = 'Teacher video unavailable';});
}
function rebuildPreview() {
  const key = previewSignature();
  if (key === previewKey) return;
  for (const entry of previewOverlays) {entry.video.pause(); entry.box.remove(); entry.tools.remove();}
  if (previewTail) {previewTail.video.pause(); previewTail.box.remove(); previewTail = null;}
  previewOverlays = []; previewKey = key; $('preview-controls').replaceChildren();
  if (!key) return;
  let index = 0;
  for (const item of [...submission().feedback].sort((a, b) => a.start - b.start || String(a.id).localeCompare(String(b.id)))) {
    for (const clip of item.clips.slice(-1)) makeTeacherOverlay(item, clip, index++);
  }
  const correction = submission().correction;
  if (correction?.asset_id) {
    const box = element('div', 'preview-tail'), player = element('video');
    box.hidden = true; setPreviewMediaSource(player, correction.asset_id);
    player.playsInline = true; player.muted = true; player.preload = 'auto';
    box.append(player); $('video-shell').append(box);
    previewTail = {box, video: player, clip: correction, tools: element('div'), label: element('span')};
    player.addEventListener('loadedmetadata', () => syncStudentPreview(true));
    player.addEventListener('seeked', () => syncPlayback());
    player.addEventListener('error', () => {if (previewTail?.video === player) {previewTail.failed = true; notify('The final correction could not play.', true);}});
  }
}
function syncPlayback(force = false) {
  if (!studentPreviewOn()) return;
  if (!rebindPreview()) {previewKey = ''; rebuildPreview(); if (!rebindPreview()) return;}
  const timeline = previewTimeline();
  const current = previewPlayback?.time ?? (video.currentTime || 0);
  const section = timeline ? previewSectionAt(timeline, current) : null;
  const timestamp = $('feedback-timestamp'), stamp = section && !section.tail ? feedbackTimestamp(section.item) : '';
  if (timestamp.textContent !== stamp) timestamp.textContent = stamp;
  timestamp.hidden = !stamp;
  const activeItem = latestPreviewItem(current, timeline);
  const activeEntry = activeItem?.tail ? previewTail : activeItem?.item.clips?.length ? previewOverlays.find(entry => entry.item === activeItem.item) : null;
  for (const entry of [...previewOverlays, ...(previewTail ? [previewTail] : [])]) {
    const active = activeEntry === entry;
    entry.box.hidden = !active; entry.tools.hidden = !active;
    if (!active) {entry.video.pause(); continue;}
    positionOverlay(entry);
    if (!Number.isFinite(entry.video.duration) || entry.video.duration <= 0 || entry.failed) continue;
    const elapsed = current - activeItem.start;
    const trimStart = (browserStorage || cloudStorage) ? Number(assets.get(entry.clip.asset_id)?.trim_start) || 0 : 0;
    const target = trimStart + clamp(elapsed, 0, Math.max(0, clipDuration(entry) - .001));
    if (!entry.video.seeking && (force || Math.abs(entry.video.currentTime - target) > .08)) entry.video.currentTime = target;
    try {entry.video.playbackRate = video.playbackRate;} catch {}
    const shouldPlay = (previewPlayback?.playing ?? !video.paused) && !previewWaiting && elapsed < clipDuration(entry);
    if (shouldPlay && cloudStorage && storage.getNoAutoDownload() &&
        !entry.video.getAttribute('src') && !entry.pendingDownload) {
      entry.pendingDownload = true;
      void storage.cachedPlaybackUrl(entry.clip.asset_id).then(url => {
        if (!entry.video.isConnected || !url) return;
        entry.video.src=url;
        entry.video.load();
      }).catch(error=>console.warn('Feedback will be available when downloaded:',error.message))
        .finally(()=>{entry.pendingDownload=false;});
    }
    if (!shouldPlay) entry.video.pause();
    else if (entry.video.paused && !entry.pending) {
      entry.pending = true;
      entry.video.play().catch(() => {entry.failed = true; entry.label.textContent = 'Teacher playback unavailable';}).finally(() => {entry.pending = false;});
    }
  }
  const note = subtitleText(activeItem), caption = $('feedback-subtitle');
  if (caption.textContent !== note) caption.textContent = note;
  caption.hidden = !note;
  $('preview-controls').hidden = !previewOverlays.some(entry => !entry.tools.hidden);
}
function startPreviewLoop() {
  if (previewRaf) return;
  const tick = () => {
    if (!studentPreviewOn()) {previewRaf = 0; return;}
    if (previewPlayback) advancePreview(); else syncPlayback(false);
    previewRaf = requestAnimationFrame(tick);
  };
  previewRaf = requestAnimationFrame(tick);
}
function syncStudentPreview(force = false) {
  if (!studentPreviewOn()) {previewPlayback = null; destroyPreview(); updateTransport(); return;}
  rebuildPreview();
  const timeline = previewTimeline();
  if (!timeline) {previewPlayback = null; video.pause(); syncPlayback(force); updateTransport(); return;}
  if (!previewPlayback || previewPlayback.submissionId !== submission().id) {
    const playing = !video.paused;
    previewPlayback = {submissionId: submission().id, time: timeline.start, playing, wall: performance.now()};
    applyPreviewFrame(timeline);
  }
  if (previewPlayback.time > timeline.end) setPreviewTime(timeline.end, timeline);
  syncPlayback(force); startPreviewLoop(); updateTransport();
}
function renderBindings() {
  $('pad-labels').value = state.session.pad_labels || 'positions'; $('countdown-setting').value = String(state.session.countdown ?? 3);
  $('pad-bindings').replaceChildren();
  for (const [key, label] of Object.entries(padNames)) {
    const row = element('div', 'binding-row'); const index = state.session.gamepad?.[key] ?? DEFAULT_PAD[key];
    row.append(element('span', '', label), button(bindCapture === key ? 'Press controller button…' : `Button ${index} · remap`, () => {bindCapture = key; renderBindings(); notify('Press the controller button to use for ' + label.toLowerCase());})); $('pad-bindings').append(row);
  }
  $('shortcut-bindings').replaceChildren();
  for (const [key, defaultValue] of Object.entries(DEFAULT_KEYS)) {
    const row = element('label', 'binding-row', key.replace(/[A-Z]/g, letter => ' ' + letter.toLowerCase()));
    const input = element('input'); input.maxLength = 1; input.value = state.session.shortcuts?.[key] || defaultValue; input.setAttribute('aria-label', `Shortcut for ${key}`);
    input.addEventListener('change', () => {
      const value = input.value.toLowerCase(); const others = {...DEFAULT_KEYS, ...state.session.shortcuts};
      if (!/^[a-z]$/.test(value) || Object.entries(others).some(([name, shortcut]) => name !== key && shortcut === value)) {notify('Choose a unique letter shortcut.', true); input.value = others[key]; return;}
      state.session.shortcuts ||= {}; state.session.shortcuts[key] = value; dirty(); applyShortcutLabels(); syncCorrectionControl();
    }); row.append(input); $('shortcut-bindings').append(row);
  }
}
function openControls() {renderBindings(); openDialog('controller-dialog');}
function padDispatch(command, argument) {
  if (busy || !state || teacherRecorderActive || document.querySelector('dialog.student-record-dialog[open]')) return;
  if (isLmsStudent && !['confirm', 'back', 'navigate', 'seek'].includes(command)) return;
  if (evaluatedFolderSelected() && !['confirm', 'back', 'navigate', 'seek'].includes(command)) return;
  if (command === 'back') {
    if (currentDialog()?.id==='shared-response-library-dialog') sharedResponseLibrary?.close();
    else if (currentDialog()) closeDialog(); else hideFeedback(); return;
  }
  if (command === 'menu') {openServer(); return;}
  const modal = currentDialog();
  if (!modal && unitDiscussionContext && ['confirm', 'seek'].includes(command)) {
    const activePlayer = $('unit-discussion').querySelector('video');
    if (!activePlayer) return; // Text-only lessons have no seekable player.
    if (command === 'confirm') {if (activePlayer.paused) void activePlayer.play().catch(() => {}); else activePlayer.pause();}
    else activePlayer.currentTime = Math.max(0, activePlayer.currentTime + argument);
    return;
  }
  if (command === 'confirm') {
    if (modal) {const active = document.activeElement; if (active?.tagName === 'BUTTON' && modal.contains(active)) active.click(); else modal.querySelector('button:not([disabled])')?.focus();}
    else if (padFocused && document.activeElement?.tagName === 'BUTTON' && document.activeElement.getClientRects().length) {document.activeElement.click(); padFocused = false;}
    else playPause(); return;
  }
  if (command === 'navigate') {navigateController(argument); return;}
  if (modal) return;
  if (command === 'feedback') addFeedback();
  if (command === 'library') openLibrary(false, 'section');
  // Mark range controller shortcuts temporarily disabled.
  // if (command === 'markIn') mark('in');
  // if (command === 'markOut') mark('out');
  if (command === 'seek') {
    if (cloudStorage && isLmsTeacher && teacherFeedbackOpen) {
      const base = pendingTeacherAction?.kind === 'transport' ? pendingTeacherAction.time : position();
      void requestTeacherAction({kind: 'transport', time: Math.max(0, Math.min(activeDuration(), base + argument)), playing: false});
    } else seek(position() + argument);
  }
}
function navigateController({vertical, horizontal}) {
  const modal = currentDialog();
  if (!modal && unitDiscussionContext && horizontal) {
    const activePlayer = $('unit-discussion').querySelector('video');
    if (activePlayer) activePlayer.currentTime = Math.max(0, activePlayer.currentTime + horizontal * .1);
    return; // No video player in text-only lessons.
  }
  if (!modal && horizontal) {
    if (cloudStorage && isLmsTeacher && teacherFeedbackOpen) {
      const base = pendingTeacherAction?.kind === 'transport' ? pendingTeacherAction.time : position();
      void requestTeacherAction({kind: 'transport', time: Math.max(0, Math.min(activeDuration(), base + horizontal * .1)), playing: false});
    } else seek(position() + horizontal * .1);
    return;
  }
  const scope = modal || document.querySelector('.workspace');
  const active = document.activeElement;
  if (modal && horizontal && active?.matches('input[type=range]')) {const step = Number(active.step) || .1; active.value = Math.max(Number(active.min), Math.min(Number(active.max), Number(active.value) + horizontal * step)); active.dispatchEvent(new Event('input', {bubbles: true})); return;}
  if (modal && horizontal && active?.tagName === 'SELECT') {active.selectedIndex = Math.max(0, Math.min(active.options.length - 1, active.selectedIndex + horizontal)); active.dispatchEvent(new Event('change', {bubbles: true})); return;}
  const targets = [...scope.querySelectorAll('button:not([disabled]), input[type=range], select')].filter(node => node.getClientRects().length && !node.closest('[hidden]'));
  if (!targets.length) return; const index = targets.indexOf(active); const direction = vertical || horizontal || 1;
  targets[(index + direction + targets.length) % targets.length].focus();
  padFocused = true;
}
function bindClick(id, callback) {$(id).addEventListener('click', callback);}
async function openServer() {
  if (browserStorage) {
    const status = await storage.status();
    $('server-heading').textContent = 'Storage';
    $('server-address').textContent = status.folder ? `Video folder: ${status.folder} (${status.folderAccess}) · Reusable library: ${status.library || 'not selected'} (${status.libraryAccess})` : 'Choose a video folder to begin.';
    $('server-status').textContent = status.ok ? 'Folder access is available.' : 'Folder access needs to be connected.';
    $('storage-reconnect').hidden = false;
    $('storage-library').hidden = false;
    $('browser-limits').hidden = false;
    openDialog('server-dialog');
    return;
  }
  $('server-heading').textContent = 'Cloud storage';
  $('server-address').textContent = location.origin;
  $('server-status').textContent = navigator.onLine ? 'Connected to the Cloudflare application.' : 'This browser is offline.';
  $('storage-reconnect').hidden = true;
  $('storage-library').hidden = true;
  $('browser-limits').hidden = true;
  openDialog('server-dialog');
}

async function setupBrowserLibrary() {
  if (!browserStorage) return;
  try {
    await saveNow();
    renderTask?.controller.abort();
    const data = await storage.chooseLibrary();
    applyWorkspace(data);
    notify('Reusable library folder connected.');
  } catch (error) {if (error.name !== 'AbortError') notify(error.message, true);}
}

async function signOut() {
  try {
    await fetch('/api/auth/logout', {method: 'POST', credentials: 'same-origin'});
  } finally {
    studioTabListener?.close();
    studioTabListener = null;
    activeStudioSession?.release();
    activeStudioSession = null;
    verifiedStudioAccountId = null;
    releaseStudioWindowName(window);
    await clearOfflineShells();
    location.assign('/login');
  }
}

function readEmbeddedStudioUser() {
  try {
    const raw = document.querySelector('meta[name="studio-user"]')?.getAttribute('content');
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && parsed.id && !parsed.submission_defaults_pending) return parsed;
  } catch {}
  return null;
}

async function loadLmsContext() {
  if (browserStorage) {isLmsTeacher = isLmsStudent = false; return;}
  try {
    const embeddedUser = cloudStorage ? readEmbeddedStudioUser() : null;
    const status = embeddedUser ? {user: embeddedUser} : await getAccountStatus();
    lmsUser = status?.user || null;

    if (cloudStorage) {
      if (!lmsUser) {location.assign('/login'); throw new Error('Sign in to open the studio.');}
      disposeActivity();
      storage.setUser(lmsUser);
      disposeActivity=mountBackgroundActivity($('background-activity'),{session:storage.mediaSession,connectivity:studioConnectivity});
      const params = new URLSearchParams(location.search);
      const preferredView = lmsUser.studio_view === 'participating' ? 'participating' : 'teaching';
      const explicitView = ['teaching', 'participating'].includes(params.get('view')) ? params.get('view') : null;
      const resolvedView = explicitView || preferredView;
      const requestedAssignment = params.get('assignment'), requestedClass = params.get('class');
      requestedUnitLessonId = params.get('unit_lesson'); requestedUnitId = params.get('unit');
      if (resolvedView === 'participating') {
        let studentData = await storage.loadStudentClassBlobs({sync:false});
        const cached=storage.lastStudentSyncAt>0||studentData.classes_participating.length>0;
        if(!studioConnectivity.isOffline()){
          if(cached)studentBackgroundStartupSync=true;
          else studentData=await storage.loadStudentClassBlobs({sync:true,maxAgeMs:45_000});
        }
        lmsDashboard = {
          content_lifecycle_active: false,
          class_blobs_student: true,
          studio_view: preferredView,
          user: lmsUser,
          classes_teaching: [],
          classes_participating: studentData.classes_participating,
          pending_media: []
        };
        allParticipating = true;
        storage.view = 'participating';
        lmsClassId = null;
        lmsRequestedAssignment = null;
        windowViewKey = `still-window-view:${lmsUser.id}:${storage.view}`;
        lmsClassTree = {classes: lmsDashboard.classes_participating};
        if (requestedClass || requestedUnitLessonId || requestedUnitId || requestedAssignment || params.get('tab')) {
          const next = new URLSearchParams({view: storage.view, class: requestedClass || '', unit: requestedUnitId || ''});
          if (requestedUnitLessonId) next.set('unit_lesson', requestedUnitLessonId);
          if (requestedAssignment) next.set('assignment', requestedAssignment);
          if (['lessons', 'assignments'].includes(params.get('tab'))) next.set('tab', params.get('tab'));
          window.history.replaceState(null, '', `/studio?${next}`);
          lmsClassId = requestedClass || null;
        } else {
          window.history.replaceState(null, '', storage.lifecycle ? '/studio?view=participating' : '/studio');
        }
        isLmsTeacher = false;
        isLmsStudent = true;
      } else {
        let teacherData;
        if (requestedLibraryEntryId) {
          skippedOperationalStateOnBoot = true;
          teacherData = await storage.loadTeacherClassBlobs({sync: false});
        } else if (requestedUnitLessonId || requestedAssignment) {
          // Local-first check: when opening a draft from Classes or refreshing a draft URL,
          // IndexedDB already holds the latest saved class, so we can render immediately without
          // blocking on remote class sync or teacher metadata.
          const localData = await storage.loadTeacherClassBlobs({sync: false});
          const localTarget = typeof storage.findTeacherDraftTarget === 'function'
            ? await storage.findTeacherDraftTarget({
              classId: requestedClass || null,
              unitId: requestedUnitId || null,
              lessonId: requestedUnitLessonId || null,
              assignmentId: requestedAssignment || null
            })
            : null;
          const unlockedDraft = await resolveUnlockedDraftTarget(localTarget, lmsUser, notify);
          if (unlockedDraft) {
            studioDraftTarget = unlockedDraft;
            skippedOperationalStateOnBoot = true;
            teacherData = localData;
            if (!studioConnectivity.isOffline() && storage.teacherClassStore?.sync) {
              void storage.teacherClassStore.sync().catch(error => console.warn('Background teacher class sync deferred:', error.message));
            }
          } else {
            storage.prefetchTeacherWorkspaceMetadata();
            teacherData = await storage.loadTeacherClassBlobs({sync: !studioConnectivity.isOffline()});
          }
        } else {
          storage.prefetchTeacherWorkspaceMetadata();
          teacherData = await storage.loadTeacherClassBlobs({sync: !studioConnectivity.isOffline()});
        }
        lmsDashboard = {
          content_lifecycle_active: true,
          class_blobs_teacher: true,
          studio_view: preferredView,
          user: lmsUser,
          classes_teaching: teacherData.classes_teaching,
          classes_participating: [],
          pending_media: []
        };
        allParticipating = false;
        storage.view = 'teaching';
        const classes = lmsDashboard.classes_teaching;
        const byAssignment = classes.find(course => course.units.some(unit => unit.assignments.some(item => item.id === requestedAssignment)));
        const byClass = classes.find(course => course.id === requestedClass);
        const saved = savedLmsSelection();
        const savedClass = classes.find(course => course.id === saved?.class_id && saved?.view === 'teaching');
        const chosen = byClass || byAssignment || savedClass || classes[0] || null;
        lmsClassId = chosen?.id || null;
        const chosenAssignments = chosen?.units.flatMap(unit => unit.assignments) || [];
        lmsRequestedAssignment = chosenAssignments.some(item => item.id === requestedAssignment) ? requestedAssignment
          : chosenAssignments.some(item => item.id === saved?.assignment_id) && chosen === savedClass ? saved.assignment_id
          : chosenAssignments[0]?.id || null;
        windowViewKey = `still-window-view:${lmsUser.id}:${storage.view}`;
        lmsClassTree = {classes: lmsDashboard.classes_teaching};
        if (params.get('view') !== storage.view) {
          params.set('view', storage.view);
          if (!requestedClass && !requestedUnitLessonId && !requestedAssignment && !requestedLibraryEntryId) {
            if (lmsClassId) params.set('class', lmsClassId);
            if (lmsRequestedAssignment) params.set('assignment', lmsRequestedAssignment);
          }
          window.history.replaceState(null, '', `${location.pathname}?${params}`);
        }
        isLmsTeacher = true;
        isLmsStudent = false;
      }
    }
  } catch (error) {
    isLmsTeacher = isLmsStudent = false;
    console.warn('Could not load LMS navigation:', error);
    if(cloudStorage){
      accountMenu.setUser(lmsUser,{allowModeSwitch:false});
      throw error;
    }
  }
  accountMenu.setUser(lmsUser,{teacher:isLmsTeacher});
  if(sharedResponseLibrary&&sharedResponseAccount!==storage.user?.id){
    sharedResponseAccount=storage.user?.id;sharedResponseLibrary.setUser();
  }
  if(!isLmsTeacher&&$('shared-response-library-dialog').open)closeDialog($('shared-response-library-dialog'));
}
// Readiness is based on the complete eligible prefetch set, not on network
// status or a successful download alone. Revalidate on grant expiry and when
// the browser becomes active, without triggering any network requests.
async function refreshStudentOfflineIndicator() {
  const badge=$('studio-offline-ready'), revision=++offlineReadinessRevision;
  clearTimeout(offlineReadinessTimer);
  offlineReadinessTimer=null;
  badge.hidden=true;
  if (!cloudStorage || !isLmsStudent || !state || !studentOfflineTargetIds.length) return;
  const accountId=String(storage.user?.id || ''), expectedTargets=studentOfflineTargetIds;
  if (!accountId) return;
  try {
    const result=await checkStudentOfflineReadiness({storage,assetIds:expectedTargets});
    if (revision!==offlineReadinessRevision || expectedTargets!==studentOfflineTargetIds ||
        String(storage.user?.id || '')!==accountId || !isLmsStudent) return;
    badge.hidden=!result.ready;
    if (result.ready) {
      badge.title=result.count+' automatically downloaded student files are cached with valid offline permissions until '+
        new Date(result.expiresAt).toLocaleString()+'. Older videos excluded by your retention setting may still require internet.';
      offlineReadinessTimer=setTimeout(() => {
        badge.hidden=true;
        void refreshStudentOfflineIndicator();
      },Math.max(1,result.expiresAt-Date.now()+1));
    }
  } catch (error) {
    if (revision===offlineReadinessRevision) badge.hidden=true;
    console.warn('Could not verify student offline readiness:',error.message);
  }
}
function scheduleStudentMediaPrefetch() {
  if (archiveViewing || !cloudStorage || !isLmsStudent || !state || !lmsUser?.id) return;
  // /api/state contains only the student's authorized asset records.
  studentOfflineTargetIds=collectStudentPrefetchAssets({
    classes: lmsClassTree?.classes || [],
    submissions: state.submissions || [],
    unitVideos:unitLessons,
    knownAssetIds: new Set(assets.keys()),registerAttachment:node=>storage.registerAttachment(node),
    selectedAssignmentId: state.session.assignment_id,
    selectedSubmissionId: state.session.submission_id,
    selectedUnitVideoId: selectedUnitLesson?.id,
  });
  $('studio-offline-ready').hidden=true;
  ++offlineReadinessRevision;
  clearTimeout(offlineReadinessTimer);
  studentMediaPrefetch ||= createStudentMediaPrefetch({
    storage,
    isOnline: () => !studioConnectivity.isOffline(),
    getAccountId: () => storage.user?.id,
    onError: (id, error) => console.warn('Student offline media download:', id, error.message),
    onIdle: () => {void refreshStudentOfflineIndicator();},
  });
  // The shared storage layer enforces the separate retention setting.
  void studentMediaPrefetch.update(studentOfflineTargetIds);
}
function cacheCurrentTeacherAssignment() {
  if (browserStorage || !state) return;
  if (isLmsStudent) {scheduleStudentMediaPrefetch(); return;}
  if (studioConnectivity.isOffline() || studioDraftTarget || studioLibraryEntry) return;
  // Teacher pre-warming remains limited to the selected submission;
  // Library media and unpublished feedback are still on demand.
  const assetId = submission()?.asset_id;
  if (assetId) void storage.cacheTeacherMedia([assetId]);
}

function showStudioStartupError(error) {
  if (!document.documentElement.hasAttribute('data-studio-startup')) return;
  $('studio-startup-message').textContent = 'Unable to open Studio: ' + error.message;
  $('studio-startup-retry').hidden = false;
}
async function boot() {
  if (cloudStorage) {
    studioTabListener?.close();
    studioTabListener = listenForStudioTabRequests({
      getAccountId: () => lmsUser?.id || verifiedStudioAccountId || null,
      isActiveOwner: () => !activeStudioSession || activeStudioSession.snapshot().active,
      getCurrentHref: () => (responseLibraryReturnUrl ? new URL(responseLibraryReturnUrl, location.origin).href : location.href),
      canNavigate: () => !hasPendingStudioWork()
    });
  }
  try {
    await loadLmsContext();
    if (isLmsStudent) applyVideoMode('student');
    $('studio-archive-preview-open').hidden = !(cloudStorage && isLmsStudent);
    $('studio-archive-export').hidden = !(cloudStorage && isLmsStudent);
    $('classes-link').hidden = browserStorage || !(isLmsTeacher||isLmsStudent);
    if (!browserStorage && isLmsTeacher && !cloudStorage) for (const id of ['ready-review', 'publish-review']) $(id).hidden = false;
    if (cloudStorage && isLmsTeacher) {
      $('ready-review').hidden = true;
      $('publish-review').hidden = false;
      $('student-status').hidden = true;
    }
    if (isLmsTeacher) {
      $('submission-mode').hidden = cloudStorage;
      for (const id of ['video-folders', 'empty-import']) $(id).hidden = true;
      $('video-import').disabled = true;
      $('video-import').value = '';
    }
    if (isLmsStudent) {
      $('student-upload').hidden = false;
      $('student-preview').closest('.preview-toggle').hidden = true;
      $('student-status').hidden = true;
      $('review-kicker').hidden = false;
      $('review-kicker').textContent = 'YOUR ASSIGNMENT';
      const empty = $('empty-stage');
      empty.querySelector('h2').textContent = 'No video selected';
      empty.querySelector('p').innerHTML = 'Upload your assignment video,<br>or choose an existing video from the list.';
    }
    if (cloudStorage) {
      $('server').textContent = 'Cloud storage';
      $('library-cleanup').hidden = true; $('library-cleanup').disabled = true;
      $('library-help').textContent = 'Recordings are stored privately in R2. Export saves an MP4 in Chrome; Publish sends it to the student.';
    }
    if (browserStorage) {
      $('server').textContent = 'Storage';
      $('library-setup').hidden = false;
      $('library-cleanup').hidden = true; $('library-cleanup').disabled = true;
      $('library-help').textContent = 'Reviews and recordings stay on this computer. Archive clips that should no longer appear in the library.';
    }
    let data = await readWorkspace({skipOperational: skippedOperationalStateOnBoot}); state = data.state; revision = data.revision; capabilities = data.capabilities;
    if(cloudStorage)lastServerWorkspace=clone(state);
    ({unitLessons}=workspaceUnitEntries(data));
    selectedUnitLesson = requestedUnitLessonId ? unitLessons.find(item=>item.id===requestedUnitLessonId)||null : null;
    if (selectedUnitLesson) {
      const course=(lmsClassTree?.classes||[]).find(item=>item.id===selectedUnitLesson.class_id);
      const unit=course?.units.find(item=>item.id===selectedUnitLesson.unit_id);
      if(course&&unit)unitDiscussionContext={course,unit};
    } else if (requestedUnitId) {
      const course = (lmsClassTree?.classes || []).find(item => item.id === lmsClassId);
      const unit = course?.units.find(item => item.id === requestedUnitId);
      if (course && unit) unitDiscussionContext = {course, unit};
    }
    if (browserStorage) {
      $('reconnect-folder').hidden = !(storage.folders.root && !storage.folders.folder);
      $('download-draft').hidden = !storage.pendingDraft;
    }
    restoreWindowView();
    if (isLmsTeacher || isLmsStudent) state.session.source_folder = '';
    const requestedAssignment = cloudStorage ? (allParticipating ? new URLSearchParams(location.search).get('assignment') : lmsRequestedAssignment) : new URLSearchParams(location.search).get('assignment');
    if (requestedAssignment && state.assignments.some(item => item.id === requestedAssignment)) {
      state.session.source_folder = '';
      state.session.assignment_id = requestedAssignment;
      state.session.submission_id = state.submissions.find(item => item.assignment_id === requestedAssignment)?.id || null;
      state.session.feedback_id = null;
    } else if (cloudStorage && lmsClassId) {
      state.session.assignment_id = state.session.submission_id = state.session.feedback_id = null;
    }
    assets = new Map(data.assets.map(asset => [asset.id, asset]));
    if (state.session.source_folder) {
      try {
        data = await storage.openFolder(state.session.source_folder, state.session.assignment_id, revision);
        state = data.state; revision = data.revision;
        assets = new Map(data.assets.map(asset => [asset.id, asset])); restoreWindowView();
      } catch (error) {console.error('Could not refresh folder on reload:', error);}
    }
    updateFolderPaths(data);
    state.session.gamepad ||= {}; state.session.shortcuts ||= {};
    const selectedLmsClass = allLmsClasses().find(course => course.id === lmsClassId);
    if (!allParticipating && !currentAssignment() && (!cloudStorage || !selectedLmsClass || selectedLmsClass.units.some(unit => unit.assignments.length))) state.session.assignment_id = state.assignments[0]?.id || null;
    if (allParticipating) {
      promotedParticipatingAssignment = requestedAssignment || null;
      const newest = (requestedAssignment && state.assignments.some(item => item.id === requestedAssignment)
        ? state.submissions.find(item => item.assignment_id === requestedAssignment) : null) || submissions()[0] || null;
      state.session.submission_id = newest?.id || null;
      if (newest) state.session.assignment_id = newest.assignment_id;
    } else if (!submission()) state.session.submission_id = submissions()[0]?.id || null;
    if (isLmsTeacher || isLmsStudent) state.session.source_folder = '';
    if (isLmsTeacher && requestedLibraryEntryId) {
      try {
        studioLibraryEntry = requestedLibraryWorkspace?await openBlobLibrary():await storage.request('/api/teaching-library/' + encodeURIComponent(requestedLibraryEntryId));
      } catch (error) {
        notify('Could not open Library entry in Studio: ' + error.message, true);
      }
    } else if (isLmsTeacher && !studioDraftTarget && lmsDashboard?.class_blobs_teacher && typeof storage.findTeacherDraftTarget === 'function') {
      const requestedDraftLessonId = studioStartupParams.get('unit_lesson');
      const requestedDraftAssignmentId = studioStartupParams.get('assignment');
      const hasPublishedLesson = requestedDraftLessonId && studioLessons().some(row => row.item.id === requestedDraftLessonId);
      const hasPublishedAssignment = requestedDraftAssignmentId && Boolean(lmsAssignmentContext(requestedDraftAssignmentId));
      if ((requestedDraftLessonId && !hasPublishedLesson) || (requestedDraftAssignmentId && !hasPublishedAssignment)) {
        try {
          const found = await storage.findTeacherDraftTarget({
            classId: studioStartupParams.get('class') || null,
            unitId: studioStartupParams.get('unit') || null,
            lessonId: requestedDraftLessonId || null,
            assignmentId: requestedDraftAssignmentId || null
          });
          const unlockedDraft = await resolveUnlockedDraftTarget(found, lmsUser, notify);
          if (unlockedDraft) {
            studioDraftTarget = unlockedDraft;
          }
        } catch (error) {
          console.warn('Could not resolve Studio draft target:', error.message);
        }
      }
    }
    if(studioTabbed()){
      initStudioTabs();
      if(studioDraftTarget || studioLibraryEntry){
        studioEmptyContext=null;
        if(studioDraftTarget)studioKind=studioDraftTarget.kind==='lesson'?'lessons':'assignments';
        studioInitialized=true;
      }else{
        const params=studioStartupParams, explicitLesson=studioLessons().find(row=>row.item.id===params.get('unit_lesson'))?.item;
        const explicitAssignment=lmsAssignmentContext(params.get('assignment'));
        const typed=['lessons','assignments'].includes(params.get('tab'))?params.get('tab'):null;
        const requestedCourse=(lmsClassTree?.classes||[]).find(row=>row.id===params.get('class'));
        const requestedUnit=requestedCourse?.units.find(row=>row.id===params.get('unit'));
        if(explicitLesson){studioKind='lessons';selectedUnitLesson=explicitLesson;lmsClassId=explicitLesson.class_id;unitDiscussionContext=studioUnit({classId:explicitLesson.class_id,unitId:explicitLesson.unit_id});state.session.assignment_id=state.session.submission_id=state.session.feedback_id=null;}
        else if(explicitAssignment&&state.assignments.some(row=>row.id===explicitAssignment.assignment.id)){studioKind='assignments';selectedUnitLesson=unitDiscussionContext=null;lmsClassId=explicitAssignment.course.id;state.session.assignment_id=explicitAssignment.assignment.id;state.session.submission_id=state.submissions.find(row=>row.assignment_id===explicitAssignment.assignment.id)?.id||null;state.session.feedback_id=null;}
        else if(typed || requestedUnit || (isLmsStudent&&requestedCourse)){
          const kind=typed||(requestedUnit?'lessons':'assignments'),context=requestedCourse?{classId:requestedCourse.id,unitId:requestedUnit?.id||studioUnits(requestedCourse)[0]?.id||null}:studioContext();
          studioKind=kind;const target=studioResolve(kind,context,false);
          if(!target.itemId)setStudioEmpty(kind,context);
          else if(kind==='lessons'){selectedUnitLesson=studioLessons().find(row=>row.item.id===target.itemId)?.item;unitDiscussionContext=studioUnit(context);state.session.assignment_id=state.session.submission_id=state.session.feedback_id=null;}
          else{selectedUnitLesson=unitDiscussionContext=null;state.session.assignment_id=target.itemId;state.session.submission_id=target.submissionId;state.session.feedback_id=null;}
        }else if(unitDiscussionContext){studioKind='lessons';state.session.assignment_id=state.session.submission_id=state.session.feedback_id=null;}
        else if(!currentAssignment()){
          const context=studioContext(),target=studioResolve('assignments',context,false);
          if(!target.itemId)setStudioEmpty('assignments',context);
          else{state.session.assignment_id=target.itemId;state.session.submission_id=target.submissionId;state.session.feedback_id=null;}
        }
        if((isLmsTeacher&&lmsDashboard?.content_lifecycle_active||isLmsStudent&&lmsDashboard?.class_blobs_student)&&!studioEmptyContext){
          const valid=studioKind==='lessons'?studioLessons().some(row=>row.item.id===selectedUnitLesson?.id):!!lmsAssignmentContext(state.session.assignment_id);
          if(!valid){unitDiscussionContext=null;selectedUnitLesson=null;state.session.assignment_id=state.session.submission_id=state.session.feedback_id=null;setStudioEmpty(studioKind,studioContext());}
        }
        studioInitialized=true;rememberStudioSelection();
      }
    }
    render(); viewChanged();
    $('studio-startup').hidden = true;
    document.documentElement.removeAttribute('data-studio-startup');
    if(studioLibraryEntry||studioDraftTarget){}
    else if(studioTabbed())studioUrl();
    else if (cloudStorage) {
      const assignment = state.session.assignment_id ? `&assignment=${encodeURIComponent(state.session.assignment_id)}` : '';
      const suffix = allParticipating ? '' : `${lmsClassId ? `&class=${encodeURIComponent(lmsClassId)}` : ''}${assignment}`;
      if (unitDiscussionContext) {
        const query = new URLSearchParams({view: storage.view, class: unitDiscussionContext.course.id, unit: unitDiscussionContext.unit.id});
        if (selectedUnitLesson) query.set('unit_lesson',selectedUnitLesson.id);
        window.history.replaceState(null, '', `/studio?${query}`);
      } else window.history.replaceState(null, '', allParticipating ? (storage.lifecycle?'/studio?view=participating':'/studio') : `/studio?view=${storage.view}${suffix}`);
    }
    scheduleEvaluatedRefresh(); scheduleSourceRefresh(); $('save-state').textContent = 'Saved locally';
    cacheCurrentTeacherAssignment();
    if(studentBackgroundStartupSync){studentBackgroundStartupSync=false;void refreshCloudWorkspace({reason:'startup'});}
    initStudioLiveSync();
    // Optional standard controller support. Actual hardware is validated by the instructor.
    new GamepadInput({dispatch: padDispatch, bindings: () => state.session.gamepad, modal: () => !!currentDialog(), capture: fresh => {
      if (!bindCapture) return false; const index = fresh.findIndex(Boolean);
      if (index >= 0) {const prior = state.session.gamepad[bindCapture] ?? DEFAULT_PAD[bindCapture]; const occupied = Object.keys(DEFAULT_PAD).find(key => key !== bindCapture && (state.session.gamepad[key] ?? DEFAULT_PAD[key]) === index); if (occupied) state.session.gamepad[occupied] = prior; state.session.gamepad[bindCapture] = index; bindCapture = null; dirty(); renderBindings(); notify('Controller mapping saved.');} return true;
    }, status: (pad, disconnected) => {
      detectedPad = pad;
      $('pad-detail').textContent = pad ? `${pad.id} · ${pad.mapping || 'Device-specific mapping'} · last input shown below` : 'Connect your controller, then press a button with this app focused.';
      if (disconnected) {pausePreview(); correctionVideo.pause(); notify('Controller disconnected. Your place is saved; keyboard controls remain available.', true);} if (!isLmsStudent) applyShortcutLabels();
    }});
  } catch (error) {$('save-state').textContent = 'Connection failed'; showStudioStartupError(error); notify(error.message + (cloudStorage ? ' Refresh or sign in again.' : ' Reconnect the folder and retry.'), true); if (browserStorage) $('reconnect-folder').hidden = false;}
}

dialogs.forEach(dialog => {dialog.querySelectorAll('[data-close]').forEach(node => node.addEventListener('click', () => closeDialog(dialog))); dialog.addEventListener('close', () => {if (dialog.id === 'clip-dialog') libraryPreviewPlayer.clear(); if (!isLmsStudent) applyShortcutLabels();}); dialog.addEventListener('cancel', event => {if (busy) event.preventDefault();});});
bindClick('play', playPause); bindClick('back', () => stepVideo(-.1)); bindClick('forward', () => stepVideo(.1));
function openCompanionTab(url, windowName, label) {
  const targetUrl = new URL(url, location.origin);
  const tab = typeof window.open === 'function' ? window.open('', windowName) : null;
  if (!tab) {
    notify(`Your browser blocked opening ${label} in a new tab. Allow pop-ups for this site to keep Studio open.`, true);
    return null;
  }
  let currentHref;
  try {
    currentHref = tab.location?.href || '';
  } catch {
    currentHref = '';
  }
  let sameDestination = false;
  if (currentHref && currentHref !== 'about:blank') {
    try {
      const currentUrl = new URL(currentHref, location.origin);
      sameDestination =
        currentUrl.origin === targetUrl.origin &&
        currentUrl.pathname.replace(/\/+$/, '') === targetUrl.pathname.replace(/\/+$/, '') &&
        currentUrl.search === targetUrl.search;
    } catch { /* Continue if this optional browser operation is unavailable. */ }
  }
  if (!sameDestination) {
    try {
      if (currentHref === 'about:blank' && typeof tab.location?.replace === 'function') {
        tab.location.replace(targetUrl.href);
      } else if (typeof tab.location?.assign === 'function') {
        tab.location.assign(targetUrl.href);
      } else {
        window.open(targetUrl.href, windowName);
      }
    } catch {
      window.open(targetUrl.href, windowName);
    }
  }
  try {
    tab.focus?.();
  } catch { /* Continue if this optional browser operation is unavailable. */ }
  return tab;
}
async function switchStudioView(next) {
  if (!cloudStorage || !lmsUser || next === storage.view) return;
  if (hasPendingStudioWork({ignoreLegacyDirty: isLmsTeacher})) {
    throw new Error('Finish or save your current work before switching modes.');
  }
  try {
    if (isLmsTeacher && savedCount < editCount) await saveNow();
    if (savedCount < editCount) {
      throw new Error('Save your current review before switching modes.');
    }
    await storage.request('/api/lms/studio-view', {method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({view: next})});
    location.assign('/studio?view='+encodeURIComponent(next));
  } catch (error) {
    throw error;
  }
}
bindClick('classes-link', () => openCompanionTab(isLmsStudent?'/classes?view=participating':'/classes', 'clipresponse-classes', 'Classes'));
bindClick('studio-panel-refresh', async () => {
  const button=$('studio-panel-refresh');
  if(button.disabled || studioTransition)return;
  button.disabled=true;
  try {
    await refreshWithReleaseCheck(async()=>{
      await refreshCloudWorkspace();
      if(!studioTransition && !$('unit-discussion').hidden)unitDiscussion?.refresh?.();
      if(!studioTransition && isLmsStudent && storage?.studentResponseStore){
        await storage.studentResponseStore.sync().catch(()=>{});
        for(const pane of document.querySelectorAll('.written-response>section'))void pane.refreshWriting?.();
      }
      studioLiveSync?.noteManualRefresh?.();
    });
  } finally {button.disabled=false;}
});
bindClick('submission-mode', () => setSubmissionMode(!submissionMode));
bindClick('submission-review', () => setSubmissionMode(false));
bindClick('ready-review', () => {if (!canExport(submission())) {notify('Add a correction clip or written note before marking the review ready.', true); return;} remember(); submission().status = 'Ready'; dirty(); renderPlayer(); notify('Review marked ready. Publish it when the student should see the feedback.');});
bindClick('save-review', () => {void saveCloudReview();});
bindClick('publish-review', async () => {
  if (!submission()) return;
  if (cloudStorage) {await publishCloudReview(); return;}
  try {await saveNow(); await storage.request('/api/teacher/publish', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({submission_id:submission().id})}); submission().published = true; renderPlayer(); notify('Feedback published to the student.');} catch (error) {notify(error.message, true);}
});
bindClick('done-feedback', () => {
  void requestTeacherAction({kind: 'transport', time: studentPosition(), playing: true});
});
$('seek').addEventListener('input', event => {
  if (studentPreviewOn() && previewPlayback) setPreviewTime(Number(event.target.value));
  else if (cloudStorage && isLmsTeacher && teacherFeedbackOpen) {
    const pending = pendingTeacherAction?.kind === 'transport' ? pendingTeacherAction : null;
    void requestTeacherAction({kind: 'transport', time: Number(event.target.value),
      playing: pending?.playing ?? !video.paused});
  } else seek(Number(event.target.value));
});
video.addEventListener('loadedmetadata', () => {applyVideoAspect(); video.currentTime = Math.min(submission()?.position || 0, activeDuration()); if (state.session.marked_in !== undefined) {markedIn = state.session.marked_in; markedOut = state.session.marked_out;} updateTransport(); syncStudentPreview(true);});
video.addEventListener('play', () => {
  if (cloudStorage && selectedAsset && !$('expired-stage').hidden) {video.pause(); return;}
  // Play/resume checks account permissions, not R2 retention. Videos already
  // cached in this account remain playable after the R2 deletion deadline.
  if (cloudStorage && selectedAsset && !String(selectedAsset).startsWith('local:') && navigator.onLine !== false) {
    const assetId=selectedAsset;
    void storage.authorizeMedia(assetId).catch(error=>reportMediaUnavailable(error,assetId));
  }
  updateTransport(); syncStudentPreview(true);
}); video.addEventListener('pause', () => {updateTransport(); syncStudentPreview(true); if (submission() && selectedAsset === submission().asset_id && video.readyState >= 2) rememberPosition();});
video.addEventListener('seeked', () => {
  if (studentPreviewOn() && previewPlayback && !previewSeeking) {
    const timeline = previewTimeline();
    if (timeline) setPreviewTime(previewOutputTime(timeline, video.currentTime, previewPlayback.time), timeline);
  }
  previewSeeking = false;
  syncStudentPreview(true);
});
video.addEventListener('ratechange', () => syncStudentPreview(true));
video.addEventListener('ended', () => syncStudentPreview(true));
video.addEventListener('waiting', () => {previewWaiting = true; syncStudentPreview();});
video.addEventListener('playing', () => {previewWaiting = false; syncStudentPreview(true);});
bindClick('cancel-render', () => {renderTask?.controller.abort(); notify('Export rendering cancelled.');});
video.addEventListener('seeking', () => {
  if (!pausedAtFeedbackId || Math.abs(Number(submission()?.feedback?.find(item => item.id === pausedAtFeedbackId)?.start) - video.currentTime) > .1) {
    feedbackHandoff.cancel();
    lastFeedbackPlaybackTime = video.currentTime;
    pausedAtFeedbackId = null;
  }
  syncPausedFeedbackMarker();
});
video.addEventListener('play', syncPausedFeedbackMarker);
video.addEventListener('pause', syncPausedFeedbackMarker);
video.addEventListener('timeupdate', () => {
  pauseForFeedbackTimestamp();
  const item = feedback(); if (!studentPreviewOn() && looping && item && item.end > item.start && video.currentTime >= item.end) video.currentTime = item.start;
  updateTransport(); if (submission() && selectedAsset === submission().asset_id && video.readyState >= 2 && Date.now() - lastPositionSave > 5000) {rememberPosition(); lastPositionSave = Date.now();}
});
video.addEventListener('error', async () => {
  const assetId = selectedAsset, asset = assets.get(assetId);
  if (!asset || !video.error || video.error.code === 1) return;
  const reason = `Browser playback error ${video.error.code}: ${video.error.message || 'Video could not play.'}`;
  const message = `Failed to load ${asset.name}. Its original is preserved.`;
  notify(message, true);
  if (evaluatedFolderSelected() || browserStorage || cloudStorage) return;
  try {
    const result = await storage.reportPlaybackError(assetId, reason);
    if (result.log_error) notify(`${message} ${result.log_error}`, true);
  } catch (error) {notify(`${message} Could not save the error log: ${error.message}`, true);}
});
correctionVideo.addEventListener('timeupdate', () => {
  if (!browserStorage || !showingCorrection) return;
  const end = Number(assets.get(submission()?.correction?.asset_id)?.trim_end);
  if (end && correctionVideo.currentTime >= end) correctionVideo.pause();
});
$('clip-video').addEventListener('timeupdate', () => {
  if (!browserStorage) return;
  const end = Number(assets.get($('clip-video').dataset.asset)?.trim_end);
  if (end && $('clip-video').currentTime >= end) $('clip-video').pause();
});
correctionVideo.addEventListener('error', () => {if (showingCorrection && correctionVideo.getAttribute('src')) notify('This correction could not play.', true);});
correctionVideo.addEventListener('play', () => updateTransport());
correctionVideo.addEventListener('pause', () => updateTransport());
correctionVideo.addEventListener('timeupdate', () => {if (showingCorrection) updateTransport();});
correctionVideo.addEventListener('loadedmetadata', () => {if (showingCorrection) updateTransport();});
correctionVideo.addEventListener('ended', () => hideCorrection());
attachPlaybackSpeedControls(video, {container:$('speed'), relatedVideos:[correctionVideo], fullscreenButton:$('fullscreen'), fullscreenTarget:$('video-shell'), onFullscreenError:error=>notify(error.message,true)});
attachPlaybackSpeedControls($('feedback-clip-video'));
attachPlaybackSpeedControls($('clip-video'));
// Mark range buttons temporarily disabled.
// bindClick('mark-in', () => mark('in')); bindClick('mark-out', () => mark('out'));
bindClick('add-feedback', addFeedback); // Kept for non-Cloudflare/local review; hidden in cloud Studio.
if (cloudStorage) {
  const reviewDownload = mountLocalVideoDownload($('download-current-video'), {
    players:[video, correctionVideo],
    getTarget: () => {
      if (!state || $('review-stage').hidden || $('review-stage').classList.contains('student-assignment-active') ||
          studentPreviewOn()) return null;
      const item = submission();
      if (!item?.asset_id || item.cleaned_at || selectedAsset !== item.asset_id) return null;
      const player = showingCorrection ? correctionVideo : video;
      const assetId = showingCorrection ? item.correction?.asset_id : item.asset_id;
      if (!assetId) return null;
      const bound = player.dataset.mediaAssetId === String(assetId);
      const local = String(assetId).startsWith('local:');
      const source = player.getAttribute('src');
      const checked = !showingCorrection && authorizedReviewSource?.assetId === assetId &&
        authorizedReviewSource.source === source;
      // A correction's existing cached URL was already resolved by playback.
      const cachedCorrection = showingCorrection && correctionVideo.dataset.asset === assetId &&
        source && storage.mediaUrl(assetId) === source;
      if (!bound && !local && !checked && !cachedCorrection) return null;
      const asset = assets.get(assetId);
      return {player, assetId, filename:asset?.filename || asset?.original || asset?.name || assetId};
    },
    notify
  });
  syncReviewDownload = reviewDownload.sync;
} else {
  // Keep the standalone editor's historical export behavior unchanged.
  bindClick('download-current-video', async () => {
    const button = $('download-current-video');
    const item = buildSubmissionView().submission;
    if (!item?.asset_id || button.disabled) return;
    button.disabled = true;
    try {await downloadVideo(videoDownloadOptions(item));}
    finally {button.disabled = false;}
  });
}
bindClick('student-record', () => {
  syncStudentUploadControls();
  if (!$('student-record').disabled) recordStudentAssignmentVideo();
});
bindClick('student-upload', () => {
  syncStudentUploadControls();
  if (!isLmsStudent || $('student-upload').disabled) return;
  const assignmentId = currentAssignment()?.id;
  const existing = state?.submissions?.find(item => item.assignment_id === assignmentId && !item.id.endsWith('-evaluated'));
  if (existing?.asset_id && !window.confirm('Upload a new video and replace your current recording?')) return;
  $('student-video-file').click();
});
$('student-video-file').addEventListener('change', event => {
  const file = event.target.files[0]; event.target.value = '';
  if (file) void uploadStudentVideo(file).catch(() => {});
});
bindClick('empty-import', () => {
  if (isLmsTeacher) return;
  if (isLmsStudent) {syncStudentUploadControls(); if (!$('empty-import').disabled) $('student-upload').click(); return;}
  browserStorage ? browseForVideo() : $('video-import').click();
});
bindClick('video-folders', () => {if (!isLmsTeacher && !isLmsStudent) browseForVideo();});
$('video-import').addEventListener('change', event => {if (!isLmsTeacher && !isLmsStudent && event.target.files.length) importSubmissions(event.target.files); event.target.value = '';});
bindClick('close-feedback', hideFeedback);
for (const [id, key] of [['feedback-note', 'note'], ['private-note', 'private_note']]) {
  $(id).addEventListener('focus', () => {if (state) remember();});
  $(id).addEventListener('input', event => {
    const item = feedback();
    if (!item || reviewLocked()) return;
    item[key] = event.target.value;
    if (feedbackDraft?.item === item) {
      if(storage.lifecycle) {
        persistLifecycleTeacherDraft();
      }
      updateTransport(); return;
    }
    touch(); dirty(); renderPlayer();
  });
}
$('feedback-start').addEventListener('change', () => {
  const item = feedback();
  if (!item || reviewLocked()) return;
  const timestamp = Number($('feedback-start').value);
  if (!Number.isFinite(timestamp) || timestamp < 0 || timestamp > activeDuration()) {
    notify('Choose a timestamp within the student video.', true);
    renderEditor(); return;
  }
  if (feedbackDraft?.item !== item) remember();
  Object.assign(item, {start: timestamp, end: timestamp});
  persistLifecycleTeacherDraft();
  if (feedbackDraft?.item !== item) {touch(); dirty(); renderSections();}
  updateTransport();
});
bindClick('remove-feedback', () => {
  const item = feedback();
  if (!item || reviewLocked() || isLmsStudent ||
      !confirm('Remove this feedback item? Library clips stay available.')) return;
  if (feedbackDraft?.item === item) {
    // A draft has not been persisted; discarding it needs no server deletion.
    feedbackDraft = null;
  } else {
    remember();
    submission().feedback = submission().feedback.filter(row => row.id !== item.id);
    touch(); dirty();
  }
  state.session.feedback_id = submission().feedback[0]?.id || null;
  render();
});
async function updateLocalVideoUsage() {
  if (!cloudStorage || !storage.user?.id) return;
  const target=$('local-storage-summary');
  try {
    const usage=await storage.localMediaUsage();
    const size=(usage.bytes / (1024*1024)).toFixed(1);
    target.textContent=size+' MB in '+usage.count+' local video records. '+usage.pending+
      ' unfinished uploads protected. Completed videos can be cleared even after their R2 copies expire.';
  } catch(error) {target.textContent='Storage details are temporarily unavailable: '+error.message;}
}
function openLocalVideoSettings() {
  if (!cloudStorage || !storage.user?.id) return;
  $('local-video-retention').value=String(storage.getLocalVideoRetention() ?? 'forever');
  $('local-video-no-auto').checked=storage.getNoAutoDownload();
  openDialog('local-storage-dialog','local-video-retention');
  void updateLocalVideoUsage();
}
$('local-video-no-auto').addEventListener('change', event => {
  if (!cloudStorage || !storage.user?.id) return;
  try {
    storage.setNoAutoDownload(event.target.checked);
    if (isLmsStudent) void studentMediaPrefetch?.policyChanged();
    $('local-storage-summary').textContent = event.target.checked
      ? 'Automatic video downloading is off. Missing videos download only when you press Play.'
      : 'Automatic video downloading is enabled for videos inside your retention window.';
    void updateLocalVideoUsage();
  } catch(error) {notify('Could not save the video download preference: '+error.message,true);}
});
$('local-video-retention').addEventListener('change', async event => {
  if (!cloudStorage || !storage.user?.id) return;
  try {
    storage.setLocalVideoRetention(event.target.value);
    if (isLmsStudent) {
      $('studio-offline-ready').hidden=true;
      void studentMediaPrefetch?.policyChanged();
    }
    $('local-storage-summary').textContent='Preference saved. Checking eligible completed videos…';
    const result=await storage.cleanupOldLocalVideos();
    await updateLocalVideoUsage();
    if (isLmsStudent) void refreshStudentOfflineIndicator();
    if (result.deletedBytes) notify('Freed '+(result.deletedBytes/(1024*1024)).toFixed(1)+' MB from local cache.');
  } catch(error) {notify('Could not update local video retention: '+error.message,true);}
});
bindClick('local-storage-free-space', async () => {
  if (!cloudStorage || !storage.user?.id) return;
  const button=$('local-storage-free-space');
  const warning = 'Clear completed videos from this device? This can permanently remove videos whose R2 copies have expired. Unfinished uploads are protected.' +
    (storage.getNoAutoDownload() ? '' :
      ' Automatic downloads remain enabled, so available videos may download again.');
  if (!confirm(warning)) return;
  button.disabled=true; $('local-storage-summary').textContent='Removing completed videos. Unfinished uploads remain protected…';
  try {
    const result=await storage.cleanupOldLocalVideos({allAges:true});
    await updateLocalVideoUsage();
    if (result.deletedBytes) {
      // Reattach the selected player to its missing local bytes. Play
      // downloads it again if R2 still has the file and access is authorized.
      selectedAsset = null;
      render();
      window.dispatchEvent(new Event('still-local-cache-cleared'));
    }
    notify(result.deletedBytes ?
      'Freed '+(result.deletedBytes/(1024*1024)).toFixed(1)+' MB safely.' :
      'No eligible videos could be safely removed.');
  } catch(error) {notify(error.message,true);}
  finally {button.disabled=false;}
});
bindClick('download-older-video', async () => {
  if (!cloudStorage || !selectedAsset) return;
  const id=selectedAsset, button=$('download-older-video');
  button.disabled=true; button.textContent='Downloading…';
  try {
    await storage.bindPlayer(video,id,{userInitiated:true,onError:error=>notify(error.message,true)});
    if(selectedAsset===id) {button.hidden=true;updateTransport();}
  } catch(error){notify(error.message,true);}
  finally {button.disabled=false;button.textContent='Get older video';}
});
bindClick('editor-upload', () => { if (!reviewLocked() && feedback() && !isLmsStudent) $('feedback-clip-import').click(); });
$('feedback-clip-import').addEventListener('change', async event => {
  const file = event.target.files?.[0]; event.target.value = '';
  if (!file || reviewLocked() || isLmsStudent || !feedback()) return;
  const submissionId = submission()?.id, feedbackId = feedback()?.id;
  try {
    const asset = await upload(file, 'correction');
    if (submission()?.id !== submissionId || feedback()?.id !== feedbackId || reviewLocked()) {
      notify('Feedback selection changed; the uploaded clip was not attached.', true); return;
    }
    if (!attachAsset(asset.id, file.name || 'Feedback clip')) notify('Could not attach the uploaded clip.', true);
  } catch (error) { notify(error.message, true); }
});
bindClick('feedback-save-library', () => {
  const clip = feedback()?.clips?.[0]; if (!clip || reviewLocked()) return;
  const saved = clip.library_id && state.library.some(entry => entry.id === clip.library_id);
  if(cloudStorage&&isLmsTeacher) {
    const existing=saved?state.library.find(entry=>entry.id===clip.library_id):null;
    const local=String(clip.asset_id).startsWith('local:');
    const jobId=assets.get(clip.asset_id)?.job_id||storage.records?.get(clip.asset_id)?.job_id;
    if(local&&!jobId&&!existing){notify('The local recording is missing its upload job.',true);return;}
    openSharedResponseLibrary({initial:existing?responseLibraryEntry(existing):{
      title:'',asset_id:local?null:clip.asset_id,local_id:local?clip.asset_id:null,job_id:local?jobId:null,
      description:feedback().note?[{type:'p',children:[{type:'text',text:feedback().note}]}]:[]
    }});return;
  }
  editLibrary(saved ? clip.library_id : null, clip.asset_id, clip.id);
});
bindClick('editor-record', () => openRecorder('section'));
bindClick('editor-library', () => openLibrary(true, 'section'));
function setStudioLibraryMenu(open) {
  const menu = $('library-page-link');
  $('studio-library-toggle').setAttribute('aria-expanded', String(open));
  $('studio-library-options').hidden = !open;
  if (open && menu.hidden) setStudioLibraryMenu(false);
}
bindClick('studio-library-toggle', () => {
  setStudioLibraryMenu($('studio-library-options').hidden);
});
bindClick('studio-response-library', event => {
  if (!cloudStorage) {event.preventDefault();openLibrary(true,'correction');}
});
$('studio-library-options').addEventListener('click', () => setStudioLibraryMenu(false));
document.addEventListener('click', event => {
  if (!$('library-page-link').contains(event.target)) setStudioLibraryMenu(false);
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !$('studio-library-options').hidden) {
    setStudioLibraryMenu(false);
    if (!$('library-page-link').hidden) $('studio-library-toggle').focus();
  }
});

$('library-search').addEventListener('input', renderLibrary);
$('library-favorites').addEventListener('click',()=>{libraryFilter=libraryFilter==='favorites'?'recent':'favorites';renderLibrary();});
$('library-tag-filters').addEventListener('click',event=>{
  const tag=event.target.closest('[data-tag]');if(!tag)return;
  const key=tag.dataset.tag;if(libraryTags.has(key))libraryTags.delete(key);else libraryTags.add(key);
  renderLibrary();
});
$('library-tabs').addEventListener('click', event => {
  const view = event.target.closest('[data-filter]');
  if (view && $('library-tabs').contains(view)) {libraryFilter = view.dataset.filter; renderLibrary();}
});
document.querySelectorAll('[data-library-view]').forEach(node => node.addEventListener('click', () => {
  libraryView = node.dataset.libraryView;
  try {localStorage.setItem(libraryViewKey, libraryView);} catch {}
  renderLibrary();
}));
bindClick('library-cleanup', openCleanup);
bindClick('library-setup', setupBrowserLibrary);
bindClick('reconnect-folder', async () => {
  try {const data = await storage.reconnect(); applyWorkspace(data); $('reconnect-folder').hidden = true;}
  catch (error) {notify(error.message, true);}
});
bindClick('storage-reconnect', async () => {closeDialog($('server-dialog')); $('reconnect-folder').click();});
bindClick('storage-library', async () => {closeDialog($('server-dialog')); await setupBrowserLibrary();});
bindClick('download-draft', () => {
  const draft = storage.pendingDraft;
  if (!draft) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify(draft.document, null, 2)], {type: 'application/json'}));
  const link = document.createElement('a'); link.href = url; link.download = 'still-unsaved-draft.json'; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
});
bindClick('cleanup-confirm', cleanSelectedReviews);
bindClick('library-import', () => beginReferenceImport());
bindClick('library-record', () => openRecorder('library'));
bindClick('library-bulk-import', () => $('library-folder-import').click());
$('library-folder-import').addEventListener('change', event => {const files = [...event.target.files]; event.target.value = ''; void importLibraryFolder(files).catch(error => notify(error.message, true));});
$('reference-import').addEventListener('change', event => {if (event.target.files[0]) importReference(event.target.files[0]); event.target.value = '';});
bindClick('clip-attach', () => {if (attachLibraryEntry($('clip-video').dataset.asset, $('clip-title').textContent, previewEntry)) {closeDialog($('clip-dialog')); closeDialog($('library-dialog'));}});
bindClick('clip-edit', () => editLibrary(previewEntry));
$('library-form').addEventListener('submit', event => {
  event.preventDefault(); const title = $('library-title').value.trim(); if (!title) return;
  const tags = chosenLibraryTags();
  const pendingDetails = !editEntryId || String(state.library.find(item => item.id === editEntryId)?.asset_id || '').startsWith('local:');
  if (pendingDetails && !tags.length) {notify('Add at least one tag before saving this Library clip.', true); return;}
  if (tags.length > 100 || tags.some(tag => tag.length > 200)) {notify('Use up to 100 tags, each 200 characters or fewer.', true); return;}
  remember(); const values = {title, tags, aliases: $('library-aliases').value.split(',').map(value => value.trim()).filter(Boolean), description: $('library-description').value, favorite: $('library-favorite').checked, inbox: false};
  let entry;
  if (editEntryId) {entry = state.library.find(item => item.id === editEntryId); Object.assign(entry, values);}
  else if (newEntryAsset) {
    const jobId = assets.get(newEntryAsset)?.job_id || storage.records?.get(newEntryAsset)?.job_id;
    if (cloudStorage && String(newEntryAsset).startsWith('local:') && !jobId) {
      notify('This local recording is missing its durable upload job. Try recording it again.',true); return;
    }
    entry = {id: uid(), asset_id: newEntryAsset, ...(jobId ? {job_id:jobId} : {}), ...values, category: 'General feedback', archived: false, version: 1, used_at: 0}; state.library.push(entry);
    const clip = submission()?.feedback.flatMap(item => item.clips).find(row => row.id === libraryClipId);
    if (clip) {clip.library_id = entry.id; entry.used_at = now();}
  }
  dirty(); closeDialog($('library-edit-dialog')); renderLibrary(); renderEditor(); notify('Clip details saved to the shelf.');
  if (event.submitter?.id === 'library-save-add' && entry && attachLibraryEntry(entry.asset_id, entry.title, entry.id)) closeDialog($('library-dialog'));
});
bindClick('archive-library', () => {const entry = state.library.find(item => item.id === editEntryId); if (!entry) return; remember(); entry.archived = !entry.archived; dirty(); closeDialog($('library-edit-dialog')); closeDialog($('clip-dialog')); renderLibrary(); notify(entry.archived ? 'Clip archived. Existing student feedback remains playable.' : 'Clip restored.');});
bindClick('replace-library-video', () => beginReferenceImport(editEntryId));
bindClick('delete-library', () => deleteLibraryClip(editEntryId));
bindClick('export', () => {if (!cloudStorage) exportFeedback();});
$('student-preview').addEventListener('change', () => {
  if (cloudStorage) { $('student-preview').checked = false; return; }
  syncStudentPreview(true);
});
bindClick('server', openServer);

// Archive reader is a distinct local provider. Suspend live automatic media
// prefetch while the archive is open, without interrupting pending submissions.
const archiveAccount=()=>cloudStorage&&isLmsStudent?String(lmsUser?.id||''):'';
const classArchiveView=mountClassArchiveView($('studio-archive-preview'),{
  getAccountId:archiveAccount,
  onModeChange(active){
    if(active===archiveViewing)return;
    archiveViewing=active;
    if(active){
      document.querySelectorAll('.workspace video,.workspace audio').forEach(player=>player.pause());
      studentMediaPrefetch?.stop();studentMediaPrefetch=null;
    }else{
      scheduleStudentMediaPrefetch();
      if(studentClassRefreshPending)queueStudentClassRefresh();
    }
  }
});
bindClick('studio-archive-preview-open',()=>{
  if(!archiveAccount())return;
  openDialog('studio-archive-preview');
  void classArchiveView.openPicker().catch(error=>notify(error.message,true));
});
bindClick('studio-archive-export',()=>{
  const ownerId=archiveAccount();
  if(!ownerId||!state)return;
  const course=displayStudioClasses().find(row=>row.id===studioContext().classId);
  if(course)openClassArchiveExport({course,ownerId,getAccountId:archiveAccount,storage});
});

$('pad-labels').addEventListener('change', event => {state.session.pad_labels = event.target.value; dirty(); if (!isLmsStudent) applyShortcutLabels();});
$('countdown-setting').addEventListener('change', event => {state.session.countdown = Number(event.target.value); dirty();});
bindClick('reset-pad', () => {state.session.gamepad = {}; state.session.shortcuts = {}; bindCapture = null; dirty(); renderBindings();});
document.addEventListener('keydown', event => {
  if (event.defaultPrevented || busy || !state || studioTransition || event.target.closest('.teacher-overlay, .account-menu, .studio-panel-toolbar')) return;
  const typing = event.target.closest('input, textarea, select, [contenteditable=true]');
  if (typing && event.target.id !== 'seek' && !(event.target.id === 'student-preview' && event.key.startsWith('Arrow'))) return;
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {event.preventDefault(); if (!evaluatedFolderSelected()) undo(); return;}
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  const modal = currentDialog(); if (modal) {
    if (event.key.startsWith('Arrow')) {event.preventDefault(); navigateController({vertical: event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0, horizontal: event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0});}
    if (modal.classList.contains('student-record-dialog')) return;
    return;
  }
  if (unitDiscussionContext && [' ', 'ArrowLeft', 'ArrowRight'].includes(event.key) && !event.target.closest('button')) {
    const activePlayer = $('unit-discussion').querySelector('video');
    if (selectedUnitLesson && event.key.startsWith('Arrow')) {
      event.preventDefault();
      const entries=unitTeachingEntries({classes:lmsClassTree?.classes||[],lessons:unitLessons});
      const neighbor=adjacentUnitEntry(entries,selectedUnitLesson.id,event.key==='ArrowLeft'?-1:1);
      if(neighbor)navigateUnitEntry(neighbor);
      return;
    }
    if (!activePlayer) return; // Space stays available for scrolling text-only lessons.
    if (event.key === ' ') {event.preventDefault(); if (activePlayer.paused) void activePlayer.play().catch(() => {}); else activePlayer.pause();}
    else {event.preventDefault(); activePlayer.currentTime = Math.max(0, activePlayer.currentTime + (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 5 : 0.1));}
    return;
  }
  if (event.key === 'Escape' && showingCorrection) {event.preventDefault(); hideCorrection(); return;}
  if (event.key === ' ' && event.target.closest('button')) return;
  const keys = {...DEFAULT_KEYS, ...state.session.shortcuts}, key = event.key.toLowerCase();
  // The shared Studio component owns these shortcuts; never fall back to legacy authoring in read-only mode.
  if(unitDiscussion&&[keys.feedback,keys.record,keys.library,keys.previous,keys.next].includes(key))return;
  if (isLmsStudent) {
    const playback = {' ': playPause, arrowleft: () => stepVideo(-(event.shiftKey ? 1 : .1)), arrowright: () => stepVideo(event.shiftKey ? 1 : .1)};
    if (playback[key]) {event.preventDefault(); if (!event.repeat || ['arrowleft', 'arrowright'].includes(key)) playback[key]();}
    return;
  }
  if (evaluatedFolderSelected()) {
    const playback = {' ': playPause, arrowleft: () => stepVideo(-(event.shiftKey ? 1 : .1)), arrowright: () => stepVideo(event.shiftKey ? 1 : .1), [keys.browseVideos]: browseForVideo};
    if (playback[key]) {event.preventDefault(); if (!event.repeat || ['arrowleft', 'arrowright'].includes(key)) playback[key]();}
    return;
  }
    const handlers = {' ': playPause, arrowleft: () => stepVideo(-(event.shiftKey ? 1 : .1)), arrowright: () => stepVideo(event.shiftKey ? 1 : .1), /* [keys.markIn]: () => mark('in'), [keys.markOut]: () => mark('out'), */ [keys.feedback]: addFeedback, [keys.record]: () => openRecorder('section'), [keys.library]: () => openLibrary(true, 'section'), [keys.previous]: () => nextFeedback(-1), [keys.next]: () => nextFeedback(1), [keys.browseVideos]: browseForVideo, ...(!cloudStorage ? {[keys.exportFeedback]: exportFeedback} : {})};
  if (handlers[key]) {event.preventDefault(); if (!event.repeat || ['arrowleft', 'arrowright'].includes(key)) handlers[key]();}
});
window.addEventListener('blur', () => {pausePreview(); correctionVideo.pause();});
window.addEventListener('focus', () => {if (evaluatedFolderSelected()) refreshEvaluatedFolder(); else {refreshExportIndicators(); refreshSourceFolder();}void refreshCloudWorkspace({reason: 'focus'});});
let policyRefreshFlight=null,policyTimer=null,lastPolicyRefreshAt=0,lastPolicyAssignment=null;
async function refreshResponsePermissions({reason='manual'}={}){
  if(archiveViewing||!cloudStorage||!isLmsStudent||!state||document.hidden||studioConnectivity.isOffline())return;
  if(policyRefreshFlight)return policyRefreshFlight;
  const id=state.session.assignment_id;if(!id)return;
  const passive=reason==='focus'||reason==='visibility';
  if(passive&&lastPolicyAssignment===id&&Date.now()-lastPolicyRefreshAt<FOCUS_SYNC_COOLDOWN_MS)return;
  lastPolicyAssignment=id;lastPolicyRefreshAt=Date.now();
  policyRefreshFlight=(async()=>{
    try{
      if(lmsAssignmentContext(id)?.assignment?.class_blobs){
        await refreshCloudWorkspace({reason});
        if(state.session.assignment_id===id){
          const assignment=lmsAssignmentContext(id)?.assignment;
          if(assignment&&(assignment.quiz_question_count||assignment.extra_time_seconds!=null))
            await requestStudentReviewLockFromD1(id,{force:true});
        }
        return;
      }
      const result=await storage.request('/api/student/assignments/'+encodeURIComponent(id)+'/final',{method:'GET'});if(state.session.assignment_id!==id)return;
      const policy=result.response_policy;if(!policy)return;
      if(storage.lifecycle){const controller=await storage.lifecycle.student(id);controller.applyServerUpdate(result);}
      const context=lmsAssignmentContext(id);if(context)context.assignment.response_policy=policy;
      const assignment=state.assignments.find(a=>a.id===id);if(assignment)assignment.response_policy=policy;
      checkedStudentReview=null;lastRequestedStudentReviewAssignment=null;syncStudentUploadControls();
      for(const pane of document.querySelectorAll('.written-response>section'))void pane.refreshWriting?.();
      if(policy.can_respond===false){const pane=$('student-assignment-landing');if(pane){for(const input of pane.querySelectorAll('.written-response textarea'))input.readOnly=true;for(const control of pane.querySelectorAll('.written-response [data-written-submit],.student-quiz-panel input,.student-quiz-panel textarea,.student-quiz-panel button'))control.disabled=true;}}
      await refreshCloudWorkspace({reason});
      clearTimeout(policyTimer);
      const assignmentCutoff=lmsAssignmentContext(id)?.assignment.closes_at;
      const next=[policy.next_change_at,assignmentCutoff].filter(value=>value!=null&&value>Date.now()).sort((a,b)=>a-b)[0];
      if(next)policyTimer=setTimeout(()=>void refreshResponsePermissions(),Math.min(2147483647,Math.max(250,next-Date.now()+250)));
    }catch{}finally{policyRefreshFlight=null;}
  })();return policyRefreshFlight;
}
window.addEventListener('focus',()=>void refreshResponsePermissions({reason:'focus'}));
window.addEventListener('online',()=>void refreshResponsePermissions());
document.addEventListener('visibilitychange',()=>{if(!document.hidden)void refreshResponsePermissions({reason:'visibility'});});
function applyCloudWorkspaceInPlace(fresh) {
  if (!unitDiscussion || $('unit-discussion').hidden || studioEmptyContext || studioDraftTarget || studioLibraryEntry || teacherFeedbackOpen) {
    return false;
  }
  const freshEntries = workspaceUnitEntries(fresh);
  const unsaved = cloudStorage && state && editCount > savedCount;
  const rebased = unsaved ? rebaseMediaWorkspace({base: lastServerWorkspace || fresh.state, local: state, remote: fresh.state}) : null;
  const nextState = rebased?.state || fresh.state;
  const nextAssets = new Map(fresh.assets.map(item => [item.id, item]));
  const nextLessons = freshEntries.unitLessons;
  const prevSession = state?.session ? {...state.session} : {};

  let nextEntry = null;
  let nextLesson = null;
  let nextContext = unitDiscussionContext;
  if (studioKind === 'lessons' || unitDiscussionContext) {
    const activeLessonId = selectedUnitLesson?.id;
    nextLesson = activeLessonId ? nextLessons.find(item => item.id === activeLessonId) || null : null;
    if (!nextLesson) return false;
    const course = (lmsClassTree?.classes || []).find(item => item.id === nextLesson.class_id);
    const unit = course?.units.find(item => item.id === nextLesson.unit_id);
    if (!course || !unit) return false;
    nextContext = {course, unit};
    nextEntry = nextLesson;
  } else if (prevSession.assignment_id) {
    const assignmentId = prevSession.assignment_id;
    const ctx = lmsAssignmentContext(assignmentId);
    const assignment = ctx?.assignment;
    if (!assignment?.class_blobs) return false;
    if (!isLmsTeacher && (assignment.extra_time_seconds != null || Number(assignment.quiz_question_count || 0) > 0)) {
      return false;
    }
    if (!(nextState.assignments || []).some(item => item.id === assignmentId)) return false;
    nextEntry = {
      ...assignment,
      asset_id: assignment.video_asset_id || assignment.asset_id || null,
      description: assignment.description_rich || assignment.description || [],
      is_assignment: true,
      comments_private: true,
      class_blobs: true
    };
  } else {
    return false;
  }
  const activeTarget = unitDiscussion.getTarget?.();
  if (!activeTarget || activeTarget.classId !== nextEntry.class_id || activeTarget.itemId !== nextEntry.id) {
    return false;
  }

  state = nextState;
  const restoredPendingLibrary = restorePendingLibrary();
  lastServerWorkspace = cloudStorage ? clone(fresh.state) : null;
  revision = fresh.revision;
  unitLessons = nextLessons;
  assets = nextAssets;
  selectedUnitLesson = nextLesson;
  unitDiscussionContext = nextContext;
  if (state.session) {
    state.session.assignment_id = prevSession.assignment_id ?? state.session.assignment_id ?? null;
    state.session.submission_id = prevSession.submission_id ?? state.session.submission_id ?? null;
    state.session.feedback_id = prevSession.feedback_id ?? state.session.feedback_id ?? null;
  }
  undoHistory = [];
  savedCount = editCount;
  clearTimeout(saveTimer);
  updateFolderPaths(fresh);

  const applied = unitDiscussion.updateEntry?.(nextEntry);
  if (!applied) return false;

  if (isLmsStudent) {
    checkedStudentReview = null;
    lastRequestedStudentReviewAssignment = null;
  }
  renderProgress();
  renderTeacherClassPath();
  renderVideoPath();
  syncStudentEmptyStage();
  cacheCurrentTeacherAssignment();
  if (restoredPendingLibrary) dirty();
  if (typeof studioLiveSync !== 'undefined') studioLiveSync?.targetChanged?.();
  return true;
}
const FOCUS_SYNC_COOLDOWN_MS = 45_000;
let lastCloudSyncAt = Date.now();
let refreshingCloudWorkspace = false;
async function refreshLmsNavigation({activeOnly = false, localOnly=false, maxAgeMs=0, syncResponses=true} = {}) {
  if (!cloudStorage) return;
  if (storage.view === 'participating') {
    const studentData = await storage.loadStudentClassBlobs({sync: !localOnly,maxAgeMs,syncResponses});
    if (studioTransition) return;
    const selectedClassId = state && studioTabbed() ? studioContext().classId : null;
    lmsDashboard = {...(lmsDashboard || {}), class_blobs_student: true, classes_participating: studentData.classes_participating};
    lmsClassTree = {classes: studentData.classes_participating};
    if (selectedClassId && !lmsClassTree.classes.some(c => c.id === selectedClassId)) {
      // Reconcile an unenrolled class locally, including while offline.
      const course=lmsClassTree.classes[0];
      lmsClassId=course?.id||null;
      setStudioEmpty(studioKind,{classId:lmsClassId,unitId:studioUnits(course||{units:[]})[0]?.id||null});
    }
    if (studioTabbed() && studioEmptyContext && !studioEmptyContext.unitId && studioContext().unitId) {
      setStudioEmpty(studioKind, studioContext());
    }
    if (isLmsStudent && state) cacheCurrentTeacherAssignment();
    return;
  }
  if (storage.view === 'teaching') {
    const teacherData = await storage.loadTeacherClassBlobs({sync: true, activeOnly});
    if (studioTransition || (typeof studioDraftTarget !== 'undefined' && studioDraftTarget) || (typeof studioLibraryEntry !== 'undefined' && studioLibraryEntry)) return;
    lmsDashboard = {...(lmsDashboard || {}), content_lifecycle_active: true, class_blobs_teacher: true, classes_teaching: teacherData.classes_teaching};
    lmsClassTree = {classes: teacherData.classes_teaching};
    if (studioTabbed() && studioEmptyContext && !studioEmptyContext.unitId && studioContext().unitId) {
      setStudioEmpty(studioKind, studioContext());
    }
    if (!allParticipating && lmsClassId && !allLmsClasses().some(course => course.id === lmsClassId && course.relationship === storage.view)) {
      location.assign('/studio');
      return;
    }
    return;
  }
}
async function refreshCloudWorkspace({reason = 'manual',localOnly=false} = {}) {
  if (archiveViewing || !cloudStorage || (!localOnly&&studioConnectivity.isOffline()) || !state || studioTransition || studioDraftTarget || studioLibraryEntry || refreshingCloudWorkspace || document.hidden || busy || renderTask || publishingReviews.size ||
      feedbackDraft || teacherFeedbackOpen || teacherFeedbackTransition || savedCount < editCount || teacherRecorderActive) return false;
  const blockDestructiveRefresh = isLmsStudent && reason !== 'manual' && (currentDialog() || unitDiscussion?.hasPendingWork?.() ||
    document.activeElement?.matches?.('textarea,input:not([type=range]),[contenteditable=true]'));
  const isPassive = reason === 'focus' || reason === 'visibility';
  if (!localOnly && isPassive && typeof studioLiveSync !== 'undefined' && studioLiveSync?.handlesPassiveSync?.()) {
    void studioLiveSync.trigger(reason);
    return false;
  }
  const latestSyncAt = Math.max(lastCloudSyncAt, Number((isLmsStudent?storage?.lastStudentSyncAt:storage?.lastTeacherSyncAt) || 0));
  if (!localOnly && isPassive && Date.now() - latestSyncAt < FOCUS_SYNC_COOLDOWN_MS) return false;
  const prevAssignmentId = (isLmsStudent && studioTabbed() && studioInitialized && studioKind === 'assignments' && !studioEmptyContext)
    ? (state?.session?.assignment_id || null) : null;
  const hadPrevAssignment = Boolean(prevAssignmentId && lmsAssignmentContext(prevAssignmentId));
  refreshingCloudWorkspace = true;
  try {
    const treeBefore=JSON.stringify(lmsClassTree);
    await refreshLmsNavigation({activeOnly: isPassive,localOnly,maxAgeMs:(isPassive||reason==='startup')?FOCUS_SYNC_COOLDOWN_MS:0,syncResponses:reason!=='sync'});
    if(archiveViewing||studioTransition)return;
    const assignmentAccessRemoved = Boolean(hadPrevAssignment && prevAssignmentId && !lmsAssignmentContext(prevAssignmentId));
    const fresh = await storage.loadWorkspace();
    if(!localOnly)lastCloudSyncAt = Date.now();
    if (archiveViewing || studioTransition || savedCount < editCount || renderTask || publishingReviews.size || teacherFeedbackOpen || teacherFeedbackTransition || teacherRecorderActive) return;
    const shape = values => JSON.stringify(values.map(item => [item.id, item.asset_id, !!item.published, !!item.in_progress_locked, !!item.submission_locked, item.archive_expires_at,item.written_response_submission_revision]));
    const lessonShape=values=>JSON.stringify((values||[]).map(item=>[
      item.id,item.unit_id,item.position,item.title,item.asset_id,item.pending_job_id,item.description,item.comments,item.comments_private,item.allow_video_comments,item.allow_text_comments,item.closed]));
    const freshUnitEntries=workspaceUnitEntries(fresh);
    const assignmentShape=values=>JSON.stringify((values||[]).map(item=>[item.id,item.title,item.release_at,item.closes_at,item.scheduled,item.video_asset_id,item.instructions,item.description_rich,item.response_policy,item.historical_review,item.content_revision_id]));
    const studentAssetsChanged=isLmsStudent&&JSON.stringify(fresh.assets)!==JSON.stringify([...assets.values()]);
    if (assignmentAccessRemoved||studentAssetsChanged||treeBefore!==JSON.stringify(lmsClassTree)||assignmentShape(fresh.state.assignments)!==assignmentShape(state.assignments)||fresh.revision !== revision || JSON.stringify(fresh.state.library)!==JSON.stringify(state.library) || shape(fresh.state.submissions) !== shape(state.submissions) ||
        lessonShape(freshUnitEntries.unitLessons) !== lessonShape(unitLessons)) {
      if (!applyCloudWorkspaceInPlace(fresh)) {
        if (blockDestructiveRefresh && !assignmentAccessRemoved) return false;
        pausePreview();
        applyWorkspace(fresh);
        cacheCurrentTeacherAssignment();
        if (assignmentAccessRemoved) notify('Access to this assignment was removed.', true);
      }
    } else if ($('teacher-empty-classes').hidden !== !emptyClassesMode()) {
      // Class membership can change even without a workspace revision change.
      render();
    } else {
      renderVideoPath();
      syncStudentEmptyStage();
    }
    return true;
  } catch (error) {console.warn('Cloud workspace refresh:', error.message);return false;}
  finally {refreshingCloudWorkspace = false;}
}
function getStudioLiveSyncTarget() {
  if (archiveViewing || !cloudStorage || !state || (!isLmsStudent && !isLmsTeacher) ||
      studioTransition || studioDraftTarget || studioLibraryEntry || emptyClassesMode() ||
      teacherFeedbackOpen || teacherFeedbackTransition || publishingReviews.size || busy || renderTask) {
    return null;
  }
  const role = isLmsStudent ? 'student' : 'teacher';
  const isRecording = Boolean(
    teacherRecorderActive ||
    unitDiscussion?.isRecording?.() ||
    document.querySelector('dialog[open].unified-record-dialog') ||
    $('record-dialog')?.open
  );
  const teacherCollapsed = Boolean(isLmsTeacher && teacherCompactNavigation() && !teacherContentExpanded);
  const discussionTarget = !teacherCollapsed && unitDiscussion && !$('unit-discussion').hidden
    ? (unitDiscussion.getTarget?.() || null)
    : null;
  const ctx = studioContext();
  const activeCourse = (lmsClassTree?.classes || []).find(c => c.id === (discussionTarget?.classId || ctx?.classId || lmsClassId));
  const now = Date.now();
  const isClassInactive = Boolean(activeCourse && (
    activeCourse.active === 0 || activeCourse.active === false ||
    activeCourse.status === 'ended' ||
    (activeCourse.ends_at != null && Number(activeCourse.ends_at) < now)
  ));
  const activeAssignment = studioKind === 'assignments' && !studioEmptyContext && state?.session?.assignment_id
    ? (lmsAssignmentContext(state.session.assignment_id)?.assignment || null)
    : null;
  const isItemClosed = studioKind === 'lessons'
    ? Boolean(selectedUnitLesson?.closed)
    : Boolean(activeAssignment && (activeAssignment.closed || activeAssignment.historical_review));
  const hasOpenBlobItem = Boolean(
    !studioEmptyContext &&
    !isClassInactive &&
    !isItemClosed &&
    (discussionTarget || activeAssignment?.class_blobs)
  );
  const mode = (teacherCollapsed || !hasOpenBlobItem) ? 'event_only' : 'active';
  return {
    role,
    ...(role === 'teacher' ? {activeOnly: true} : {}),
    ...(discussionTarget ? {classId: discussionTarget.classId, itemId: discussionTarget.itemId, isPrivate: discussionTarget.isPrivate} : {}),
    mode,
    isRecording
  };
}
async function handleStudioLiveSync({data, target}) {
  let anyChanged = false;
  if (target.role === 'student') {
    const classesMatch = await storage.studentClassStore?.matchesSyncRevisions?.(data.classes, data.own_assets_revision);
    if (!classesMatch) {
      await refreshCloudWorkspace({reason: 'sync'});
      anyChanged = true;
    } else {
      lastCloudSyncAt = Date.now();
    }
    if (storage.studentResponseStore && Number.isSafeInteger(data.responses_sync_revision)) {
      const knownRev = await storage.studentResponseStore.getKnownSyncRevision();
      if (knownRev !== data.responses_sync_revision) {
        const res = await storage.studentResponseStore.sync().catch(() => null);
        if (res?.changed) anyChanged = true;
      }
    }
  } else if (target.role === 'teacher') {
    if(Number.isSafeInteger(data.library_revision))await syncLibraryClasses(lmsUser?.id,{revision:data.library_revision,classRevisionKey:JSON.stringify(data.classes)});
    const classesMatch = await storage.teacherClassStore?.matchesSyncRevisions?.({
      classes: data.classes,
      assets_revision: data.assets_revision,
      inactive_classes_revision: data.inactive_classes_revision,
      activeOnly: Boolean(target.activeOnly)
    });
    if (!classesMatch) {
      await refreshCloudWorkspace({reason: 'sync'});
      anyChanged = true;
    } else {
      lastCloudSyncAt = Date.now();
    }
  }
  if (data.comments && unitDiscussion && !$('unit-discussion').hidden) {
    const currentTarget = unitDiscussion.getTarget?.();
    if (currentTarget && currentTarget.classId === target.classId && currentTarget.itemId === target.itemId) {
      if (data.comments.accessible === false) {
        await refreshCloudWorkspace({reason: 'sync'});
        anyChanged = true;
      } else {
        const res = await unitDiscussion.syncSilent?.(data.comments);
        if (res?.changed) anyChanged = true;
      }
    }
  }
  return {changed: anyChanged};
}
function initStudioLiveSync() {
  if (!cloudStorage || studioLiveSync || (!isLmsStudent && !isLmsTeacher)) return;
  studioLiveSync = createStudioLiveSync({
    getTarget: getStudioLiveSyncTarget,
    onSync: handleStudioLiveSync
  });
  studioLiveSync.start();
  window.addEventListener('pagehide', () => studioLiveSync?.stop(), {once: true});
}
// A peer has already performed the D1 revision check and updated IndexedDB.
// Rehydrate only; never turn a broadcast into another network sync.
function queueStudentClassRefresh(){
  studentClassRefreshPending=true;
  if(archiveViewing||studentClassRefreshTimer!==null||document.hidden||!isLmsStudent)return;
  studentClassRefreshTimer=setTimeout(async()=>{
    studentClassRefreshTimer=null;
    if(archiveViewing||document.hidden||!isLmsStudent)return;
    studentClassRefreshPending=false;
    const applied=await refreshCloudWorkspace({reason:'broadcast',localOnly:true});
    if(!applied||studentClassRefreshPending)queueStudentClassRefresh();
  },1000);
}
storage.onStudentClassUpdated=()=>{
  if(isLmsStudent)queueStudentClassRefresh();
};
if (cloudStorage) {
  window.addEventListener('still-lifecycle-change',()=>{if(state&&!busy&&!studioTransition&&(!studioTabbed()||(studioKind==='assignments'&&!studioEmptyContext)))renderPlayer();});
  // Do not poll D1: keep review synchronization user/navigation driven.
  window.addEventListener('still-media-synced', () => {void refreshCloudWorkspace();});
  window.addEventListener('still-cloud-published', () => {pausePreview(); video.removeAttribute('src'); video.load(); void refreshCloudWorkspace();});
}
window.addEventListener('still-studio-online', () => {
  if (isLmsStudent) {void studentMediaPrefetch?.resume();void refreshCloudWorkspace();}
});
window.addEventListener('still-studio-connectivity-change', () => {
  if (isLmsStudent) {void refreshStudentOfflineIndicator();if(state)renderTeacherClassPath();}
});
window.addEventListener('still-media-cache-changed', () => {
  if (isLmsStudent) void refreshStudentOfflineIndicator();
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && isLmsStudent) void refreshStudentOfflineIndicator();
  if(!document.hidden){if(studentClassRefreshPending&&isLmsStudent)queueStudentClassRefresh();else void refreshCloudWorkspace({reason: 'visibility'});}
});
window.addEventListener('resize', () => requestAnimationFrame(fitSofa));
document.addEventListener('fullscreenchange', () => requestAnimationFrame(fitSofa));

document.addEventListener('visibilitychange', () => {if (document.hidden) {pausePreview(); correctionVideo.pause();} else if (evaluatedFolderSelected()) refreshEvaluatedFolder(); else refreshSourceFolder();});
window.addEventListener('beforeunload', event => {if (hasPendingStudioWork({includeOpenEmbeddedLibrary: false})) {event.preventDefault(); event.returnValue = '';}});
// Every Cloudflare entry to this Studio shell shares the same tab lock, including /index.html.
void runGuardedLifecycleApp({
  initialize: gate => {
    activeStudioSession = gate?.session || null;
    verifiedStudioAccountId = gate?.accountId || null;
    return boot();
  },
  pathname: cloudStorage ? '/studio' : location.pathname
})
  .catch(error=>{showStudioStartupError(error);notify('Unable to start the review studio: '+error.message,true);});

new ResizeObserver(() => previewOverlays.forEach(entry => positionOverlay(entry))).observe($('video-shell'));
window.addEventListener('pagehide', () => {clearTimeout(offlineReadinessTimer);clearTimeout(studentClassRefreshTimer); renderTask?.controller.abort(); pausePreview(); destroyPreview();});

mountStudioLayout(document.querySelector('.workspace'));

// Drag or keyboard-adjust the feedback panel without stretching the video aspect ratio.
(() => {
  const handle = $('feedback-resize-handle'), workspace = document.querySelector('.workspace');
  if (!handle || !workspace) return;
  const min = 240, max = 720;
  const resize = width => {
    const available = Math.max(min, workspace.clientWidth - ($('video-list-panel')?.getBoundingClientRect().width || 0) - 320);
    const next = Math.round(Math.max(min, Math.min(max, available, width)));
    workspace.style.setProperty('--feedback-panel-width', next + 'px');
    handle.setAttribute('aria-valuenow', String(next));
    fitSofa();
  };
  handle.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    event.preventDefault(); handle.setPointerCapture(event.pointerId);
    const start = event.clientX, width = $('feedback-panel').getBoundingClientRect().width;
    const move = e => resize(width + start - e.clientX);
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', () => handle.removeEventListener('pointermove', move), {once:true});
    handle.addEventListener('pointercancel', () => handle.removeEventListener('pointermove', move), {once:true});
  });
  handle.addEventListener('keydown', event => {
    if (!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
    event.preventDefault();
    const current = $('feedback-panel').getBoundingClientRect().width;
    resize(event.key === 'Home' ? min : event.key === 'End' ? max : current + (event.key === 'ArrowLeft' ? 24 : -24));
  });
})();
