import {reconcileLibraryChanges,hasLibraryReferences} from './library-reconciliation.js';
import {studioConnectivity} from '../studio-connectivity.js';
import {createRecovery} from '../studio-startup.js';
import {definitionRevision,validateSingleClass} from '../../shared/classes-data/model.js';
import {filterTeacherStudioClasses,isInactiveClass} from '../../shared/classes-data/class-projection.js';
import {createClassStore,createMemoryClassStorage,namespaceKey,workspaceError} from './workspace-store.js';
import {createClassBlobController} from './class-blob-controller.js';
import {readTeacherRevisionScope} from './teacher-revision-sync.js';
import {createActiveAppSession} from '../active-app-session.js';
import {renderWorkspace,applyCommand,organizerData,searchWorkspace} from './render-model.js';
import {applyInstructionalPatch,assertInstructionalPatchAllowed} from './classes-instructional-patch.js';
import {resolveInstructionalPermissions} from '../../shared/classes-data/instructional-permissions.js';
import {protectedContentChanged} from '../../shared/classes-data/protected-instructions.js';
import {classifyDirectAssignmentEdit,formatBlockedSplitCopy} from '../../shared/classes-data/assignment-split-policy.js';
import {remapInstructionalRecords} from '../../shared/classes-data/studio-records.js';
import {collectLocalMediaRefs,createPendingMediaResolver,subscribePendingMediaSync} from '../local-media.js';
import {pendingInstructionSources,recoverInstructionMediaIntents,releaseUnusedInstructionMediaPins,resolveInstructionSyncStatus} from './instructional-media-sync.js';
import {RELEASE_ID} from '../release-id.js';

// Use a fresh Worker instant for time-stamped online actions. Offline edits
// retain an estimated action instant; an online failure is not silently ignored.
export async function lifecycleActionTime(command,{online,now,readServerTime}){
  const timed=command.type==='replace'||command.type==='lifecycle'&&['publish','publish_all','close'].includes(command.operation);
  if(!timed||!online()||!readServerTime)return now();
  try{return await readServerTime();}catch(error){if(!online())return now();throw error;}
}
function resolveClassesAdapterOptions(options){
  const releaseId=options.releaseId===undefined?RELEASE_ID:options.releaseId;
  const mediaStorage=options.mediaStorage??null;
  const mediaSession=options.mediaSession??null;
  const backgroundAutosave=Boolean(options.backgroundAutosave);
  return {
    namespace:options.namespace,
    store:options.store??null,
    transport:options.transport,
    prepareSave:options.prepareSave,
    autosave:options.autosave===undefined?true:Boolean(options.autosave),
    backgroundAutosave,
    mediaStorage,
    mediaSession,
    resolveMedia:options.resolveMedia??null,
    deferParticipationVerification:options.deferParticipationVerification===undefined
      ?backgroundAutosave
      :Boolean(options.deferParticipationVerification),
    eventTarget:options.eventTarget===undefined?globalThis.window:options.eventTarget,
    activeReleaseId:typeof releaseId==='string'&&releaseId?releaseId:null,
    gate:options.gate||createActiveAppSession({prefix:'clipresponse:classes2:'}),
    background:Boolean(options.background),
    dashboard:options.dashboard||{},
    onChange:options.onChange||(()=>{}),
    onError:options.onError||((error=null)=>{void error;}),
    online:options.online||(()=>!studioConnectivity.isOffline()),
    deviceNow:options.now||(()=>Date.now())
  };
}

export function createClassesAdapter(options={}){
  const {
    namespace,store,transport,prepareSave,autosave,backgroundAutosave,
    mediaStorage,mediaSession,resolveMedia,deferParticipationVerification,
    eventTarget,activeReleaseId,gate,background,dashboard,onChange,onError,online,deviceNow
  }=resolveClassesAdapterOptions(options);
  let clockSample=null;
  const monotonic=()=>((globalThis.performance&&globalThis.performance.now)?globalThis.performance.now():deviceNow());
  const now=()=>clockSample?Math.round(clockSample.server+Math.max(0,monotonic()-clockSample.local)):deviceNow();
  const readServerTime=transport&&typeof transport.readServerTime==='function'?async()=>{
    const server=await transport.readServerTime();
    if(!Number.isSafeInteger(server)||server<=0)throw Error('Invalid server time.');
    clockSample={server,local:monotonic()};
    return server;
  }:null;
  const classStore=store||defaultClassStore(namespace);
  let records={},meta={organizer_preferences:{}},assignmentActivity={},assignmentAccess={},hydrated=false,editable=false,closed=false,status='idle',queue=Promise.resolve();
  const sendingClasses=new Set();
  const pendingMediaClasses=new Set();
  const mediaFailures=new Map();
  const backgroundCommits=new Map();
  const memberCounts=new Map();
  const reprocessAfterRelease=new Set();
  const activeMediaResolver=typeof resolveMedia==='function'
    ? resolveMedia
    : (mediaStorage||mediaSession)
      ? createPendingMediaResolver({
          storage:mediaStorage,
          session:mediaSession,
          owner:namespace.accountId,
          eventTarget
        })
      : null;
  const activeMediaSession=mediaSession||(mediaStorage?mediaStorage.mediaSession:null);
  const lockedIdsForClass=classId=>{
    const map=assignmentActivity[classId]||{};
    const ids=new Set();
    for(const [assignmentId,counts] of Object.entries(map)){
      if(Number((counts&&counts.students_started)||0)>0)ids.add(assignmentId);
    }
    return ids;
  };
  const isStaleOutbox=outbox=>Boolean(activeReleaseId&&outbox&&outbox.release_id!==activeReleaseId);
  const sameIdSet=(a,b)=>{
    const left=[...new Set((a||[]).map(String))].sort();
    const right=[...new Set((b||[]).map(String))].sort();
    return left.length===right.length&&left.every((v,i)=>v===right[i]);
  };
  const findAssignmentInCourse=(course,itemId)=>{
    for(const u of (course&&course.units)||[]){
      const found=(u.items||[]).find(i=>i&&i.id===itemId&&i.type==='assignment');
      if(found)return {unit:u,savedItem:found};
    }
    return {unit:null,savedItem:null};
  };

  const revalidateSingleDirectSplitOp=async(classId,baseCourse,op)=>{
    const {unit,savedItem}=findAssignmentInCourse(baseCourse,op.id);
    if(!unit||!savedItem){
      return {
        status:'conflict',
        failure:{code:'SPLIT_CONFLICT',message:'Original assignment changed while media was uploading. Your new assignment version is preserved for review.'}
      };
    }
    let states;
    try{states=await transport.readParticipation(classId,[op.id]);}
    catch{return {status:'awaiting-verification'};}
    const state=Array.isArray(states)?states.find(entry=>entry&&entry.id===op.id):null;
    if(!state)return {status:'awaiting-verification'};
    const participation={
      ...state,
      retained:Boolean(state.retained),
      authorized:Array.isArray(state.authorized)?state.authorized:[],
      started:Array.isArray(state.started)?state.started:[],
      submitted:Array.isArray(state.submitted)?state.submitted:[]
    };
    const classified=classifyDirectAssignmentEdit({course:baseCourse,unit,item:savedItem,participation,now:now()});
    if(op.deferred_partition){
      if(classified.mode!=='split'){
        const message=(classified.mode==='blocked_closed'||classified.mode==='blocked_no_eligible')
          ? formatBlockedSplitCopy(classified).message
          : 'Student participation changed before this split synchronized. Your new assignment version is preserved for review.';
        return {status:'conflict',failure:{code:'SPLIT_CONFLICT',message}};
      }
      return {status:'ok',op:{type:'direct_split',id:op.id,newId:op.newId,authorized:classified.partition.authorizedIds,started:classified.partition.startedIds}};
    }
    const unchangedPartition=classified.mode==='split'&&
      sameIdSet(classified.partition.startedIds,op.started)&&
      sameIdSet(classified.partition.authorizedIds,op.authorized);
    if(!unchangedPartition){
      return {
        status:'conflict',
        failure:{code:'SPLIT_CONFLICT',message:'Student participation changed while media was uploading. Your new assignment version is preserved for review.'}
      };
    }
    return {status:'ok',op};
  };

  const revalidateSyncOps=async(classId,rec,_course,syncOps)=>{
    const directOps=(syncOps||[]).filter(op=>op&&op.type==='direct_split');
    if(!directOps.length)return {status:'ok',syncOps:syncOps||[]};
    if(!online()||!transport||typeof transport.readParticipation!=='function'){
      return {status:'awaiting-verification'};
    }
    const baseCourse=(rec&&rec.saved)||(rec&&rec.working);
    const resolvedOps=[];
    for(const op of syncOps||[]){
      if(!op||op.type!=='direct_split'){resolvedOps.push(op);continue;}
      const step=await revalidateSingleDirectSplitOp(classId,baseCourse,op);
      if(step.status!=='ok')return step;
      resolvedOps.push(step.op);
    }
    return {status:'ok',syncOps:resolvedOps};
  };
  const controller=createClassBlobController({
    namespace,
    classStore,
    transport,
    prepareSave:prepareSave?record=>prepareSave(record,now()):undefined,
    resolveMedia:activeMediaResolver,
    revalidateSyncOps,
    onAcknowledged:async(classId,updated)=>{
      if(!activeMediaSession||!updated?.saved)return;
      await releaseUnusedInstructionMediaPins({
        session:activeMediaSession,
        ownerId:namespace.accountId,
        workspace:'classes',
        documentId:classId,
        confirmedDoc:updated.saved,
        readDocs:async()=>{
          const latest=await classStore.readClass?.(classId).catch(()=>null);
          const activeDocs=[latest?.working,latest?.saved,latest?.outbox?.proposed,updated.saved,updated.working].filter(Boolean);
          const preservedDocs=[];
          for(const r of Object.values(records)){
            if(!r)continue;
            if(r.class_id!==classId){
              if(r.working)activeDocs.push(r.working);
              if(r.outbox?.proposed)activeDocs.push(r.outbox.proposed);
            }
            if(r.outbox?.status==='conflict'||r.outbox?.status==='rejected'){
              if(r.working)preservedDocs.push(r.working);
              if(r.outbox?.proposed)preservedDocs.push(r.outbox.proposed);
            }
          }
          return {activeDocs,preservedDocs};
        }
      });
    },
    releaseId:activeReleaseId,
    online,
    onUpdate:()=>{
      if(closed||!hydrated)return;
      void serial(async()=>{
        await hydrateLocal();
        publish();
      }).catch(()=>{});
    },
    onError:error=>{
      if(!closed)onError(error);
    }
  });
  const libraryChanges=typeof BroadcastChannel==='function'?new BroadcastChannel('clipresponse:library-saved:'+String(namespace.accountId)):null;
  libraryChanges?.unref?.();
  if(libraryChanges)libraryChanges.onmessage=()=>{if(owns()&&hydrated)void serial(()=>fresh()).catch(onError);};
  const notifyClassUpdated=(classId,reason='updated')=>controller.notify(classId,reason);

  const owns=()=>!closed&&editable&&gate.snapshot().active;
  const requireEdit=()=>{if(!owns())throw workspaceError('READ_ONLY','This tab is read-only.');};
  const serial=fn=>{
    const task=queue.then(()=>{if(closed)throw workspaceError('CLOSED','Workspace closed.');return fn();});
    queue=task.catch(()=>{});
    return task.catch(e=>{if(!closed)onError(e);throw e;});
  };
  const mediaSyncSub=(mediaStorage||mediaSession)
    ? subscribePendingMediaSync({
        storage:mediaStorage,
        session:mediaSession,
        owner:namespace.accountId,
        eventTarget,
        onEvent:()=>{
          if(closed||!hydrated||!owns()||!autosave||!online())return;
          const candidates=new Set(pendingMediaClasses);
          for(const [id,rec] of Object.entries(records)){
            if(rec?.outbox?.pending_media&&rec.outbox.status!=='conflict'&&rec.outbox.status!=='rejected'){
              candidates.add(id);
              continue;
            }
            if(rec?.dirty&&!rec.outbox&&rec.working){
              const refs=collectLocalMediaRefs(rec.working);
              if(refs.localVideos.size>0||refs.attachments.size>0)candidates.add(id);
            }
          }
          for(const classId of candidates)scheduleBackgroundCommit(classId);
        }
      })
    : null;

  const effectiveWorkingCourse=rec=>rec?.outbox?.proposed||rec?.working||null;
  const stagedPendingSplitReplacementIds=rec=>{
    const box=rec?.outbox;
    if(!box?.pending_media||!box.proposed||['conflict','rejected'].includes(box.status))return [];
    return [...new Set((box.sync_ops||[]).filter(op=>op?.type==='direct_split'&&op.newId).map(op=>op.newId))];
  };
  const isStagedPendingSplitReplacement=(rec,target)=>stagedPendingSplitReplacementIds(rec).includes(target?.itemId);

  function visibleClasses(useSavedOnly=false){
    const active=[],inactive=[];
    for(const rec of Object.values(records)){
      if(useSavedOnly){
        if(!rec.saved)continue;
        if(rec.active===0||isInactiveClass(rec.saved,now()))inactive.push(rec.saved);
        else active.push(rec.saved);
      }else{
        const course=effectiveWorkingCourse(rec);
        if(rec.marked_for_deletion||!course)continue;
        if(rec.active===0||isInactiveClass(course,now()))inactive.push(course);
        else active.push(course);
      }
    }
    return {active,inactive};
  }

  function collectSavedAssignmentIds(savedCourse){
    const savedAssignmentIds=[];
    for(const unit of (savedCourse&&savedCourse.units)||[]){
      for(const item of unit.items||[]){
        if(item&&item.type==='assignment'&&item.id)savedAssignmentIds.push(item.id);
      }
    }
    return savedAssignmentIds;
  }

  function resolveSingleClassStatus({sending,conflict,rejected,mediaFailure,awaitingCount,pending,pendingMedia,dirty,isOnline}){
    if(sending)return 'sending';
    if(conflict)return 'conflict';
    if(rejected)return 'rejected';
    if(mediaFailure)return 'media-failed';
    if(awaitingCount)return 'awaiting-verification';
    if(pending||pendingMedia)return isOnline?'pending':'pending-offline';
    if(dirty)return isOnline?'dirty':'pending-offline';
    return 'clean';
  }

  function collectDeferredSplitIds(box,conflict,rejected){
    if(!box||!box.pending_media||conflict||rejected)return [];
    return (box.sync_ops||[]).filter(op=>op&&op.type==='direct_split'&&op.deferred_partition&&op.id).map(op=>op.id);
  }

  function hasProposedMediaRefs(box,conflict,rejected){
    if(!box||!box.pending_media||conflict||rejected||!box.proposed)return false;
    const refs=collectLocalMediaRefs(box.proposed);
    return refs.localVideos.size>0||refs.attachments.size>0;
  }

  function resolveOutboxState(box){
    const conflict=box&&box.status==='conflict'?box.failure:null;
    const rejected=box&&box.status==='rejected'?box.failure:null;
    return {
      conflict,
      rejected,
      pending:Boolean(box&&!conflict&&!rejected),
      outboxDone:!box||Boolean(conflict||rejected)
    };
  }

  function buildSingleClassState(id,rec){
    const box=rec.outbox;
    const sending=sendingClasses.has(id);
    const {conflict,rejected,pending,outboxDone}=resolveOutboxState(box);
    const pendingMedia=pendingMediaClasses.has(id)||hasProposedMediaRefs(box,conflict,rejected);
    const mediaFailure=mediaFailures.get(id)||null;
    const existingAwaiting=Array.isArray(rec.awaiting_participation_verification)?rec.awaiting_participation_verification:[];
    const awaitingParticipationVerification=[...new Set([...existingAwaiting,...collectDeferredSplitIds(box,conflict,rejected)])];
    const isOnline=online();
    const classStatus=resolveSingleClassStatus({
      sending,conflict,rejected,mediaFailure,
      awaitingCount:awaitingParticipationVerification.length,
      pending,pendingMedia,dirty:rec.dirty,isOnline
    });
    const mediaStatus=mediaFailure?'failed':(pendingMedia?'uploading':null);
    const syncStatus=resolveInstructionSyncStatus({
      dirty:Boolean(rec.dirty),pending:pending||pendingMedia,sending,
      conflict:Boolean(conflict),rejected:Boolean(rejected),
      mediaStatus,
      awaitingVerification:awaitingParticipationVerification.length>0,
      online:isOnline
    });
    const canDiscard=owns()&&(rec.dirty||Boolean(box))&&outboxDone;
    const warnings=meta.library_warnings;
    return {
      class_id:id,
      libraryWarning:(warnings&&warnings[id])||null,
      status:classStatus,
      syncStatus,
      dirty:Boolean(rec.dirty),
      pending,
      pendingMedia,
      mediaFailure,
      awaitingParticipationVerification,
      stagedSplitReplacementIds:stagedPendingSplitReplacementIds(rec),
      sending,
      marked_for_deletion:Boolean(rec.marked_for_deletion),
      conflict,
      rejected,
      canDiscard,
      revision:rec.revision,
      active:rec.active,
      memberCount:memberCounts.get(id)??0,
      savedAssignmentIds:collectSavedAssignmentIds(rec.saved),
      lastServerSave:rec.last_server_save||null
    };
  }

  function buildClassStates(){
    const states={};
    for(const [id,rec] of Object.entries(records)){
      states[id]=buildSingleClassState(id,rec);
    }
    return states;
  }

  function snapshot(){
    const classStates=buildClassStates();
    const stateList=Object.values(classStates);
    const dirtyCount=stateList.filter(s=>s.dirty||s.pending).length;
    const conflictList=stateList.filter(s=>s.conflict);
    const rejectedList=stateList.filter(s=>s.rejected);
    const pendingList=stateList.filter(s=>s.pending||s.sending);
    const saveableCount=stateList.filter(s=>(s.dirty||s.pending)&&!s.conflict&&!s.rejected).length;
    const canDiscard=owns()&&stateList.some(s=>s.canDiscard);
    let lastServerSave=null;
    for(const s of stateList){
      if(s.lastServerSave&&(!lastServerSave||s.lastServerSave.accepted_at>lastServerSave.accepted_at)){
        lastServerSave=s.lastServerSave;
      }
    }
    const useSavedOnly=!owns();
    const {active,inactive}=visibleClasses(useSavedOnly);
    const rendered=hydrated?renderWorkspace(
      {schema_version:1,teacher_id:String(namespace.accountId),revision:0,classes:active},
      dashboard,
      {schema_version:1,teacher_id:String(namespace.accountId),revision:0,classes:inactive},
      now()
    ):null;
    const savedAll=Object.values(records).map(r=>r.saved).filter(Boolean);
    return {
      status,
      editable:owns(),
      readOnly:!owns(),
      dirty:dirtyCount>0,
      dirtyCount,
      saveableCount,
      pending:pendingList.length>0,
      sending:sendingClasses.size>0,
      canDiscard,
      lastServerSave,
      conflict:conflictList[0]?.conflict||null,
      conflictCount:conflictList.length,
      rejectedCount:rejectedList.length,
      classStates,
      assignmentActivity:structuredClone(assignmentActivity),
      assignmentAccess:structuredClone(assignmentAccess),
      dashboard:!online()&&!meta.last_synced_at&&!stateList.length?null:rendered,
      initialized:Boolean(meta.last_synced_at||stateList.length),
      studioClasses:filterTeacherStudioClasses(savedAll)
    };
  }

  function deriveOverallStatus(fallback='clean'){
    if(!owns())return 'read-only';
    if(sendingClasses.size>0)return 'sending';
    const list=Object.values(records);
    if(list.some(r=>r.outbox?.status==='conflict'))return 'conflict';
    if(list.some(r=>r.outbox?.status==='rejected'))return 'rejected';
    if(list.some(r=>r.outbox&&!['conflict','rejected'].includes(r.outbox.status)))return online()?'pending':'pending-offline';
    if(list.some(r=>r.dirty))return online()?'dirty':'pending-offline';
    return fallback;
  }

  function publish(next){
    status=next??deriveOverallStatus();
    const result=snapshot();
    if(!closed)onChange(result);
    return result;
  }

  async function hydrateLocal(){
    const data=await classStore.hydrate();
    meta=data.meta||{organizer_preferences:{}};
    if(meta.activity_by_class&&typeof meta.activity_by_class==='object'){
      assignmentActivity=structuredClone(meta.activity_by_class);
    }
    if(meta.assignment_access_by_class&&typeof meta.assignment_access_by_class==='object'){
      assignmentAccess=structuredClone(meta.assignment_access_by_class);
    }
    if(owns()){
      records=data.classes||{};
      for(const [id,rec] of Object.entries(records)){
        if(Number.isSafeInteger(rec.member_count)&&rec.member_count>=0){
          memberCounts.set(id,rec.member_count);
        }
        if(isStaleOutbox(rec.outbox)&&typeof classStore.discardOutbox==='function'){
          const wasPending=!['conflict','rejected'].includes(rec.outbox.status);
          records[id]=await classStore.discardOutbox(id,rec.serial);
          if(wasPending)reprocessAfterRelease.add(id);
        }
      }
    }else{
      const readOnlyRecords={};
      for(const [id,rec] of Object.entries(data.classes||{})){
        if(Number.isSafeInteger(rec.member_count)&&rec.member_count>=0){
          memberCounts.set(id,rec.member_count);
        }
        if(rec.saved){
          readOnlyRecords[id]={...rec,working:rec.saved,dirty:false,marked_for_deletion:false,outbox:null};
        }
      }
      records=readOnlyRecords;
    }
    hydrated=true;
  }

  function findClassIdForTarget(targetId){
    if(!targetId)return null;
    if(records[targetId])return targetId;
    for(const [id,rec] of Object.entries(records)){
      const c=effectiveWorkingCourse(rec);
      if(!c)continue;
      if(c.id===targetId)return id;
      for(const u of c.units||[]){
        if(u.id===targetId)return id;
        for(const item of u.items||[])if(item.id===targetId)return id;
      }
    }
    return null;
  }

  function indexWorkingAssignments(workingCourse){
    const workingById=new Map();
    for(const u of (workingCourse&&workingCourse.units)||[]){
      for(const it of u.items||[])if(it&&it.type==='assignment'&&it.id)workingById.set(it.id,it);
    }
    return workingById;
  }

  function findSavedAssignmentPairs(savedCourse,workingCourse,idsToCheck){
    const targetIds=new Set(idsToCheck||[]);
    const pairs=[];
    const workingById=indexWorkingAssignments(workingCourse);
    for(const unit of (savedCourse&&savedCourse.units)||[]){
      for(const savedItem of unit.items||[]){
        if(!savedItem||savedItem.type!=='assignment'||!savedItem.id)continue;
        const workingItem=workingById.get(savedItem.id);
        if(!workingItem)continue;
        if(targetIds.has(savedItem.id)||protectedContentChanged(savedItem,workingItem)){
          pairs.push({unit,savedItem,workingItem});
        }
      }
    }
    return pairs;
  }

  async function ensureWorkingMediaReadyForVerification(classId,rec){
    const refs=collectLocalMediaRefs(rec.working);
    if(refs.localVideos.size===0&&refs.attachments.size===0)return null;
    if(typeof activeMediaResolver!=='function'){
      pendingMediaClasses.add(classId);
      return {status:'pending-media',record:rec};
    }
    const mediaState=await activeMediaResolver(rec.working,{wait:false});
    if(mediaState&&mediaState.ready)return null;
    if(mediaState&&mediaState.status==='failed'){
      const firstVideo=mediaState.failedVideos&&mediaState.failedVideos[0];
      const firstAtt=mediaState.failedAttachments&&mediaState.failedAttachments[0];
      const failure=firstVideo||firstAtt||{code:'MEDIA_UPLOAD_FAILED',message:'Media upload failed.'};
      pendingMediaClasses.delete(classId);
      mediaFailures.set(classId,failure);
      return {status:'media-failed',record:rec,mediaFailure:failure};
    }
    pendingMediaClasses.add(classId);
    mediaFailures.delete(classId);
    return {status:'pending-media',record:rec};
  }

  function canEditSavedAssignmentPair(course,unit,savedItem,states){
    const state=Array.isArray(states)?states.find(entry=>entry&&entry.id===savedItem.id):null;
    if(!state)return 'awaiting-verification';
    const participation={
      ...state,
      retained:Boolean(state.retained),
      authorized:Array.isArray(state.authorized)?state.authorized:[],
      started:Array.isArray(state.started)?state.started:[],
      submitted:Array.isArray(state.submitted)?state.submitted:[]
    };
    const classified=classifyDirectAssignmentEdit({course,unit,item:savedItem,participation,now:now()});
    return classified.mode==='in_place'?'ok':'conflict';
  }

  async function revalidateProtectedAssignmentsBeforeCommit(classId,rec){
    if(!rec||rec.outbox||!rec.dirty||!rec.saved||!rec.working||rec.marked_for_deletion){
      return {status:'ok',record:rec};
    }
    const pendingIds=Array.isArray(rec.awaiting_participation_verification)?rec.awaiting_participation_verification:[];
    if(!pendingIds.length)return {status:'ok',record:rec};
    const mediaOutcome=await ensureWorkingMediaReadyForVerification(classId,rec);
    if(mediaOutcome)return mediaOutcome;
    if(!online()||!transport||typeof transport.readParticipation!=='function'){
      return {status:'awaiting-verification',record:rec};
    }
    const pairs=findSavedAssignmentPairs(rec.saved,rec.working,pendingIds);
    if(!pairs.length){
      const cleared=await classStore.editClass(classId,rec.working,rec.serial,{awaitingParticipationVerification:[]});
      records[classId]=cleared;
      return {status:'ok',record:cleared};
    }
    let states;
    try{states=await transport.readParticipation(classId,pairs.map(p=>p.savedItem.id));}
    catch{return {status:'awaiting-verification',record:rec};}
    requireEdit();
    for(const {unit,savedItem} of pairs){
      const verdict=canEditSavedAssignmentPair(rec.saved,unit,savedItem,states);
      if(verdict==='awaiting-verification')return {status:'awaiting-verification',record:rec};
      if(verdict==='conflict'){
        const message='Students started this assignment before your changes synchronized. Local instructional changes are preserved for review.';
        const conflicted=await classStore.setClassVerificationConflict(classId,{code:'ASSIGNMENT_LOCKED',message},rec.serial);
        records[classId]=conflicted;
        return {status:'conflict',record:conflicted};
      }
    }
    const cleared=await classStore.editClass(classId,rec.working,rec.serial,{awaitingParticipationVerification:[]});
    records[classId]=cleared;
    return {status:'ok',record:cleared};
  }

  function applyOutcomeRecord(classId,outcome){
    if(outcome.record===null){
      delete records[classId];
      delete assignmentAccess[classId];
      pendingMediaClasses.delete(classId);
      mediaFailures.delete(classId);
      return;
    }
    if(outcome.record){
      const current=records[classId];
      if(!current||outcome.record.serial>=current.serial){
        records[classId]=outcome.record;
      }
    }
    if(outcome.status==='pending-media'){
      pendingMediaClasses.add(classId);
      mediaFailures.delete(classId);
    }else if(outcome.status==='media-failed'){
      pendingMediaClasses.delete(classId);
      mediaFailures.set(classId,outcome.mediaFailure||{code:'MEDIA_UPLOAD_FAILED',message:'Media upload failed.'});
    }else if(outcome.status==='saved'){
      pendingMediaClasses.delete(classId);
      mediaFailures.delete(classId);
      reprocessAfterRelease.delete(classId);
    }else if(outcome.status!=='awaiting-verification'){
      pendingMediaClasses.delete(classId);
      mediaFailures.delete(classId);
    }
  }

  async function commitClassInternal(classId){
    requireEdit();
    const current=records[classId];
    if(current){
      const revalidated=await revalidateProtectedAssignmentsBeforeCommit(classId,current);
      if(revalidated.status!=='ok'){
        applyOutcomeRecord(classId,revalidated);
        return revalidated.status;
      }
    }
    const outcome=await controller.commitClass(classId,{
      onSending:(id,rec)=>{
        records[id]=rec;
        sendingClasses.add(id);
        publish('sending');
      },
      afterCommit:()=>{
        requireEdit();
      }
    });
    sendingClasses.delete(classId);
    applyOutcomeRecord(classId,outcome);
    return outcome.status;
  }

  function hasCommitWorkForClass(rec){
    if(!rec||(!rec.dirty&&!rec.outbox))return false;
    return !(rec.outbox&&['conflict','rejected'].includes(rec.outbox.status));
  }

  async function runSingleBackgroundCommitStep(classId,entry){
    entry.recheck=false;
    if(closed||!owns()||!online())return false;
    const rec=records[classId];
    if(!hasCommitWorkForClass(rec))return false;
    const serialBefore=rec.serial;
    const outcomeStatus=await commitClassInternal(classId);
    if(closed)return false;
    const latestRec=records[classId];
    const deferred=meta.library_deferred;
    if(outcomeStatus==='saved'&&deferred&&deferred[classId]!=null&&!(latestRec&&latestRec.dirty)){
      void serial(()=>fresh()).catch(()=>{});
      return false;
    }
    if(latestRec&&latestRec.serial>serialBefore&&outcomeStatus==='saved'&&latestRec.dirty)entry.recheck=true;
    publish(deriveOverallStatus(outcomeStatus==='saved'?'saved':undefined));
    return entry.recheck;
  }

  async function runBackgroundCommitTask(classId,entry){
    try{
      while(await runSingleBackgroundCommitStep(classId,entry)){
        if(closed||!owns()||!online())break;
      }
    }catch(error){
      if(!closed)onError(error);
    }finally{
      if(backgroundCommits.get(classId)===entry)backgroundCommits.delete(classId);
    }
  }

  function scheduleBackgroundCommit(classId){
    if(!owns()||!online())return;
    const existing=backgroundCommits.get(classId);
    if(existing){
      existing.recheck=true;
      return;
    }
    const entry={recheck:false,promise:null};
    entry.promise=runBackgroundCommitTask(classId,entry);
    backgroundCommits.set(classId,entry);
  }

  async function saveInternal(targetClassId){
    requireEdit();
    const ids=targetClassId
      ?[targetClassId]
      :Object.keys(records).filter(id=>{
        const r=records[id];
        return (r.dirty||r.outbox)&&!['conflict','rejected'].includes(r.outbox?.status);
      });
    if(!ids.length)return publish(deriveOverallStatus('clean'));
    if(!online())return publish('pending-offline');
    let anySaved=false;
    for(const id of ids){
      const outcome=await commitClassInternal(id);
      if(outcome==='saved')anySaved=true;
    }
    return publish(deriveOverallStatus(anySaved?'saved':'clean'));
  }

  async function hydrateOfflineReader(){if(!owns())await hydrateLocal();}

  async function syncRemoteActivity(remoteList,preserveInactive,hasInlineActivity){
    const retainedActivity=()=>Object.fromEntries(Object.entries(assignmentActivity)
      .filter(([id])=>preserveInactive&&records[id]?.active===0));
    if(hasInlineActivity){
      const nextActivity=retainedActivity();
      for(const item of remoteList){
        if(item.activity&&Object.keys(item.activity).length){
          nextActivity[item.class_id]=item.activity;
        }
      }
      assignmentActivity=nextActivity;
      return true;
    }
    if(typeof transport.readActivity!=='function')return false;
    const remoteActivity=await Promise.resolve().then(()=>transport.readActivity({activeOnly:preserveInactive})).catch(()=>null);
    if(closed)throw workspaceError('CLOSED','Workspace closed.');
    if(remoteActivity&&typeof remoteActivity==='object'){
      assignmentActivity={...retainedActivity(),...remoteActivity};
      return true;
    }
    return false;
  }

  function syncRemoteAccess(remoteList,preserveInactive){
    const hasInlineAccess=remoteList.length===0||remoteList.some(item=>item.assignment_access&&typeof item.assignment_access==='object');
    if(!hasInlineAccess)return;
    const nextAccess=Object.fromEntries(Object.entries(assignmentAccess)
      .filter(([id])=>preserveInactive&&records[id]?.active===0));
    for(const item of remoteList){
      if(item.assignment_access&&typeof item.assignment_access==='object'&&Object.keys(item.assignment_access).length){
        nextAccess[item.class_id]=item.assignment_access;
      }
    }
    assignmentAccess=nextAccess;
  }

  async function pruneDeletedCleanClass(id,rec,remoteIds,preserveInactive){
    if(preserveInactive&&rec.active===0)return;
    if(!remoteIds.has(id)&&!rec.dirty&&!rec.outbox&&records[id]===rec){
      if(owns())await classStore.removeCleanClass(id,rec.serial);
      delete records[id];
      memberCounts.delete(id);
      delete assignmentAccess[id];
    }
  }

  async function maybeUpdateClassMeta(local,item){
    if(!owns())return;
    if((local.member_count??0)===(item.member_count??0)&&(local.updated_at??null)===(item.updated_at??null))return;
    records[item.class_id]=await classStore.updateClassMeta?.(item.class_id,{
      member_count:item.member_count??0,
      updated_at:item.updated_at??null
    })||local;
  }

  function buildReadOnlyRecord(item,fetched){
    return {
      class_id:item.class_id,
      working:fetched.course,
      saved:fetched.course,
      revision:fetched.revision,
      active:fetched.active,
      student_revision:fetched.student_revision,
      member_count:item.member_count??0,
      updated_at:item.updated_at??null,
      dirty:false,
      marked_for_deletion:false,
      outbox:null,
      last_server_save:null,
      serial:0
    };
  }

  async function syncRemoteClassItem(item,remoteList,pendingDeferred){
    if(Number.isSafeInteger(item.member_count)&&item.member_count>=0){
      memberCounts.set(item.class_id,item.member_count);
    }
    const local=records[item.class_id];
    if(local&&local.revision>item.revision)return;
    if(local&&(local.dirty||local.outbox)){
      await maybeUpdateClassMeta(local,item);
      return;
    }
    if(local&&local.revision===item.revision&&local.active===item.active){
      await maybeUpdateClassMeta(local,item);
      return;
    }
    const fetched=await transport.readClass(item.class_id);
    if(closed)throw workspaceError('CLOSED','Workspace closed.');
    if(!fetched||records[item.class_id]!==local)return;
    if(owns()){
      records[item.class_id]=await classStore.installCleanClass(item.class_id,fetched.course,{
        revision:fetched.revision,
        active:fetched.active,
        student_revision:fetched.student_revision,
        member_count:item.member_count??0,
        updated_at:item.updated_at??null
      },local?.serial);
      if(hasLibraryReferences(fetched.course))pendingDeferred[item.class_id]=remoteList.library_revision??0;
    }else{
      records[item.class_id]=buildReadOnlyRecord(item,fetched);
    }
  }

  async function persistSyncMetadata(remoteList,activityUpdated){
    if(!owns())return;
    const syncedAt=now();
    try{
      meta=await classStore.setSyncMeta?.({
        ...(!background&&activityUpdated&&Number.isSafeInteger(remoteList?.inactive_classes_revision)?{inactive_classes_revision:remoteList.inactive_classes_revision}:{}),
        activity_by_class:assignmentActivity,
        assignment_access_by_class:assignmentAccess,
        last_synced_at:syncedAt
      })||meta;
    }catch{}
    controller.notifySync?.({syncedAt,origin:'classes'});
  }

  async function flushInactiveAndReprocessedClasses(){
    if(!owns()||!autosave||background)return;
    for(const [id,rec] of Object.entries(records)){
      if(!rec.dirty&&!rec.outbox&&rec.active===1&&rec.working&&isInactiveClass(rec.working,now())){
        records[id]=await classStore.editClass(id,rec.working,rec.serial);
        await commitClassInternal(id);
      }
    }
    if(!reprocessAfterRelease.size)return;
    const ids=[...reprocessAfterRelease];
    reprocessAfterRelease.clear();
    for(const id of ids){
      if(records[id]?.dirty&&!records[id]?.outbox){
        await commitClassInternal(id);
      }
    }
  }

  async function syncRemoteClassItems(remoteList){
    const pendingDeferred={};
    if(!remoteList.length)return;
    let nextIndex=0;
    const width=Math.min(4,remoteList.length);
    await Promise.all(Array.from({length:width},async()=>{
      while(nextIndex<remoteList.length&&!closed){
        await syncRemoteClassItem(remoteList[nextIndex++],remoteList,pendingDeferred);
      }
    }));
    if(owns()&&Object.keys(pendingDeferred).length){
      meta=await classStore.setSyncMeta({library_deferred:{...meta.library_deferred,...pendingDeferred}});
    }
  }

  async function flushProposedOutboxes(){
    if(!owns())return;
    for(const [id,record] of Object.entries(records)){
      if(backgroundAutosave&&autosave&&(record.dirty||record.outbox)){
        scheduleBackgroundCommit(id);
      }else if(record.outbox?.proposed){
        if(record.outbox.pending_media&&backgroundAutosave){
          scheduleBackgroundCommit(id);
        }else{
          await commitClassInternal(id);
        }
      }
    }
  }

  async function syncRemoteWorkspace({activeOnly,recheck}){
    const baseline=new Map(Object.entries(records));
    await flushProposedOutboxes();
    const cachedInactiveRevision=meta?meta.inactive_classes_revision:undefined;
    const {revisions:remoteList,preserveInactive}=background
      ? {revisions:await transport.readRevisions({active:1}),preserveInactive:true}
      : await readTeacherRevisionScope(transport,{activeOnly,cachedInactiveRevision});
    if(closed)throw workspaceError('CLOSED','Workspace closed.');
    const hasInlineActivity=remoteList.length===0||remoteList.every(item=>item.activity&&typeof item.activity==='object');
    const activityUpdated=await syncRemoteActivity(remoteList,preserveInactive,hasInlineActivity);
    syncRemoteAccess(remoteList,preserveInactive);
    const remoteIds=new Set(remoteList.map(r=>r.class_id));
    for(const [id,rec] of Object.entries(records)){
      if(backgroundCommits.has(id)||baseline.get(id)!==rec)continue;
      await pruneDeletedCleanClass(id,rec,remoteIds,preserveInactive);
    }
    await syncRemoteClassItems(remoteList);
    if(owns()&&Number.isSafeInteger(remoteList.library_revision)){
      const result=await reconcileLibraryChanges({
        revision:remoteList.library_revision,meta,records,activity:assignmentActivity,
        accountId:namespace.accountId,controller,canWrite:owns,now:now(),
        setMeta:async patch=>{meta=await classStore.setSyncMeta(patch);}
      });
      if(recheck&&result&&(result.retry||result.accessChanged))return fresh({activeOnly,recheck:false});
    }
    await persistSyncMetadata(remoteList,activityUpdated);
    await flushInactiveAndReprocessedClasses();
    return publish(deriveOverallStatus('clean'));
  }

  async function fresh({beforeFresh=null,activeOnly=true,recheck=true,alreadyHydrated=false}={}){
    if(!alreadyHydrated&&owns())await hydrateLocal();
    if(!online()){
      if(!alreadyHydrated)await hydrateOfflineReader();
      return publish(hydrated?(owns()?deriveOverallStatus('offline'):'read-only'):'offline');
    }
    if(beforeFresh){
      const proceed=await beforeFresh();
      if(proceed===false||closed)return snapshot();
    }
    try{
      return await syncRemoteWorkspace({activeOnly,recheck});
    }catch(e){
      if(hydrated&&!closed){onError(e);return publish(owns()?deriveOverallStatus('offline'):'read-only');}
      throw e;
    }
  }

  // Do not keep the local command queue behind a network read. The store's
  // serial checks still guard each installation against intervening edits.
  async function recoverInstructions(){
    if(!owns()||!mediaStorage)return;
    for(const source of await pendingInstructionSources(mediaStorage,'classes')){
      const classId=source.documentId,itemId=source.nodeId;
      const course=effectiveWorkingCourse(records[classId]);
      const unit=course?.units?.find(row=>row.items?.some(item=>item.id===itemId));
      if(!unit)continue;
      const getItem=()=>effectiveWorkingCourse(records[classId])?.units?.find(row=>row.id===unit.id)
        ?.items?.find(item=>item.id===itemId);
      const target={classId,itemId,kind:getItem()?.type,unitId:unit.id,accountId:source.accountId};
      await recoverInstructionMediaIntents({storage:mediaStorage,source,getItem,isActive:owns,
        applyPatch:patch=>patchInstructionalContent(target,patch,{isActive:owns,deferParticipationVerification:true})
      }).catch(onError);
    }
  }
  let verifyStartup;
  const refreshCached=createRecovery(async()=>{
    if(closed)return;
    await recoverInstructions();
    await fresh({beforeFresh:verifyStartup,alreadyHydrated:true});
  });
  const reconnect=()=>void refreshCached().catch(onError);
  async function load(options={}){return serial(async()=>{
    editable=await gate.acquire(namespaceKey(namespace));
    if(closed){gate.release();return;}
    await hydrateLocal();
    const local=publish(owns()?deriveOverallStatus('cached'):'read-only');
    if(backgroundAutosave&&!background){
      verifyStartup=options.beforeFresh;
      eventTarget?.addEventListener?.('still-studio-online',reconnect);
      if(local.initialized){
        reconnect();
        return local;
      }
    }
    return fresh({...options,alreadyHydrated:true});
  });}

  async function refreshCurrentClassRecord(classId){
    let rec=records[classId];
    if(typeof classStore.readClass==='function'){
      const freshRec=await classStore.readClass(classId).catch(()=>null);
      if(freshRec&&(!rec||freshRec.serial>=rec.serial)){
        rec=freshRec;
        records[classId]=freshRec;
      }
    }
    if(!rec)throw workspaceError('NOT_FOUND','Class no longer exists.');
    if(rec.outbox?.status==='rejected'&&typeof classStore.releaseRejectedClass==='function'){
      rec=await classStore.releaseRejectedClass(classId,rec.serial);
      records[classId]=rec;
    }
    return rec;
  }

  async function editClassWithCurrentSerial(classId,course,editOpts={}){
    for(let attempt=0;attempt<2;attempt++){
      const rec=await refreshCurrentClassRecord(classId);
      try{
        const next=await classStore.editClass(classId,course,rec.serial,editOpts);
        records[classId]=next;
        return next;
      }catch(error){
        if(error?.code==='LOCAL_CHANGED'&&attempt===0&&typeof classStore.readClass==='function'){
          continue;
        }
        throw error;
      }
    }
    throw workspaceError('LOCAL_CHANGED','Local class changed.');
  }

  async function persistClassMutation(affectedClass,isCreate){
    if(isCreate){
      if(records[affectedClass.id])throw workspaceError('ID_COLLISION','Class ID already exists; refusing to overwrite existing class.');
      return typeof classStore.createClass==='function'
        ? classStore.createClass(affectedClass.id,affectedClass)
        : classStore.editClass(affectedClass.id,affectedClass,0);
    }
    return editClassWithCurrentSerial(affectedClass.id,affectedClass);
  }

  async function deleteEmptyClass(targetClassId) {
    const targetRec=records[targetClassId];
    const next=await classStore.markClassForDeletion(targetClassId,targetRec.serial);
    if(next===null){
      delete records[targetClassId];
      return publish(deriveOverallStatus('clean'));
    }
    records[targetClassId]=next;
    const dirtySnapshot=publish(deriveOverallStatus('dirty'));
    if(autosave&&online()){
      if(backgroundAutosave){
        scheduleBackgroundCommit(targetClassId);
        return dirtySnapshot;
      }
      await commitClassInternal(targetClassId);
      return publish(deriveOverallStatus('saved'));
    }
    return dirtySnapshot;
  }

  async function refreshDefinitions(affectedClass,command) {
    const needsAllHashes=['copy','create_from_library','insert_from_library','detach'].includes(command.type);
    const needsTargetedHash=(command.type==='create'&&command.kind==='assignment')||['patch','rename','replace'].includes(command.type);
    if(needsAllHashes||needsTargetedHash){
      for(const u of affectedClass.units||[]){
        for(const item of u.items||[]){
          if(item.type==='assignment'&&(needsAllHashes||!item.definition_revision||item.id===command.target_id)){
            item.definition_revision=await definitionRevision(item);
          }
        }
      }
    }
  }

  async function saveEditedClass(affectedClass,command,isClassCreate,isClassCopy) {
    records[affectedClass.id]=await persistClassMutation(affectedClass,isClassCreate||isClassCopy);
    if((isClassCreate||isClassCopy||command.type==='insert_from_library')&&hasLibraryReferences(affectedClass))meta=await classStore.setSyncMeta({library_deferred:{...meta.library_deferred,[affectedClass.id]:meta.library_revision??0}});
    notifyClassUpdated(affectedClass.id,'edited');
    const dirtySnapshot=publish(deriveOverallStatus('dirty'));

    if(autosave&&online()){
      if(backgroundAutosave){
        scheduleBackgroundCommit(affectedClass.id);
        return dirtySnapshot;
      }
      await commitClassInternal(affectedClass.id);
      if(meta.library_deferred?.[affectedClass.id]!=null&&!records[affectedClass.id]?.dirty)return fresh();
      return publish(deriveOverallStatus('saved'));
    }
    return dirtySnapshot;
  }

  async function edit(command){return serial(async()=>{
    requireEdit();
    if(!hydrated)throw workspaceError('INVALID_STATE','Workspace is not loaded.');

    const actionTime=await lifecycleActionTime(command,{online,now,readServerTime});
    requireEdit();
    const {active,inactive}=visibleClasses(false);
    const isClassCreate=(command.type==='create'&&command.kind==='class')||command.type==='create_from_library';
    const isClassCopy=command.type==='copy';
    const targetClassId=isClassCreate?null:findClassIdForTarget(command.target_id);
    const classLockedIds=targetClassId?lockedIdsForClass(targetClassId):new Set();
    const isClassDelete=command.type==='delete'&&targetClassId&&command.target_id===targetClassId;

    if(!isClassCreate&&!isClassCopy&&targetClassId){
      const targetRec=records[targetClassId];
      if(targetRec?.outbox)throw workspaceError('SAVE_PENDING','Finish or discard the pending save for this class.');
    }

    if(isClassDelete&&classLockedIds.size===0){
      return deleteEmptyClass(targetClassId);
    }

    const existingIds=new Set(Object.keys(records));
    const currentWorkspace={schema_version:1,teacher_id:String(namespace.accountId),revision:0,classes:active};
    const {workspace:nextWorkspace}=applyCommand(currentWorkspace,command,{now:()=>actionTime,inactiveClasses:inactive,lockedIds:classLockedIds});

    let affectedClass=null;
    if(isClassCreate||isClassCopy){
      affectedClass=nextWorkspace.classes.find(c=>!existingIds.has(c.id));
    }else if(targetClassId){
      affectedClass=nextWorkspace.classes.find(c=>c.id===targetClassId);
    }
    if(!affectedClass)throw workspaceError('INVALID_EDIT','Could not determine modified class.');

    await refreshDefinitions(affectedClass,command);
    if(['create_from_library','insert_from_library','detach'].includes(command.type))await validateSingleClass(affectedClass);
    requireEdit();
    return saveEditedClass(affectedClass,command,isClassCreate,isClassCopy);
  });}

  function validateInstructionalTarget(target,options,rec){
    if(target?.accountId&&String(target.accountId)!==String(namespace.accountId)){
      throw workspaceError('READ_ONLY','This workspace is read-only.');
    }
    if(options?.isActive&&!options.isActive()){
      throw workspaceError('STALE_SESSION','Authoring session is no longer active.');
    }
    const workingCourse=effectiveWorkingCourse(rec);
    if(!workingCourse||rec.marked_for_deletion){
      throw workspaceError('NOT_FOUND','Class is unavailable.');
    }
    if(rec.outbox&&!isStagedPendingSplitReplacement(rec,target)){
      throw workspaceError('SAVE_PENDING','Finish or discard the pending save for this class.');
    }
    if(rec.active===0||workingCourse.archived_at||isInactiveClass(workingCourse,now())){
      throw workspaceError('READ_ONLY','Ended or archived classes are read-only and cannot be edited.');
    }
  }

  function resolvePatchItem(updatedCourse,target){
    const unit=updatedCourse.units?.find(value=>value.id===target.unitId);
    const item=unit?.items?.find(value=>value.id===target.itemId);
    if(!item||item.type!==target.kind||!['lesson','assignment'].includes(target.kind)){
      throw workspaceError('NOT_FOUND','Lesson or assignment not found in this class.');
    }
    const perms=resolveInstructionalPermissions({
      workspace:'classes',
      kind:target.kind,
      node:item,
      ancestors:[{kind:'class',node:updatedCourse},{kind:'unit',node:unit}],
      workspaceReadOnly:!owns(),
      workspaceEditable:owns(),
      classReadOnly:Boolean(updatedCourse.archived_at||isInactiveClass(updatedCourse,now()))
    });
    if(perms.effectivelyLinked){
      throw workspaceError('READ_ONLY','Linked library items cannot be edited from a class; edit the original in the Library.');
    }
    if(!perms.actions.canEditContent){
      throw workspaceError('READ_ONLY','This item is read-only and cannot be edited.');
    }
    return {unit,item};
  }

  async function verifyAssignmentParticipation(target,options){
    if(options?.verifiedUnlocked===true)return {retained:false,authorized:[],started:[],submitted:[]};
    const check=options?.verifyParticipation||transport?.readParticipation||null;
    if(!online()||typeof check!=='function'){
      throw workspaceError('PROTECTED_WRITE_DISABLED','Go online to verify student participation before editing protected assignment instructions.');
    }
    let states;
    try{
      states=await check(target.classId,[target.itemId]);
    }catch(error){
      throw workspaceError('PROTECTED_WRITE_DISABLED',error?.message||'Could not verify student participation before editing protected assignment instructions.');
    }
    requireEdit();
    if(options?.isActive&&!options.isActive()){
      throw workspaceError('STALE_SESSION','Authoring session is no longer active.');
    }
    const state=Array.isArray(states)?states.find(entry=>entry?.id===target.itemId):null;
    if(!state){
      throw workspaceError('PROTECTED_WRITE_DISABLED','Refresh to verify student participation before editing protected assignment instructions.');
    }
    return {
      ...state,
      retained:Boolean(state.retained),
      authorized:Array.isArray(state.authorized)?state.authorized:[],
      started:Array.isArray(state.started)?state.started:[],
      submitted:Array.isArray(state.submitted)?state.submitted:[]
    };
  }

  async function buildDirectSplitReplacement(updatedCourse,unit,item,candidate,options){
    const replacementId=options?.allocateReplacementId?.()||crypto.randomUUID();
    const nextVersion=Math.max(1,Number(item.version)||1)+1;
    const remapped=remapInstructionalRecords(candidate.comments,candidate.annotations,{
      newOwner:{scope:'class',classId:updatedCourse.id,itemId:replacementId}
    });
    const replacement={
      ...structuredClone(candidate),
      id:replacementId,
      publication_state:'draft',
      group_id:item.group_id||item.id,
      version:nextVersion,
      predecessor_id:item.id,
      closes_at:null,
      close_origin:null,
      comments:remapped.comments,
      ...(remapped.annotations.length?{annotations:remapped.annotations}:{})
    };
    if(!remapped.annotations.length)delete replacement.annotations;
    delete replacement.submission_student_ids;
    delete replacement.definition_revision;
    replacement.definition_revision=await definitionRevision(replacement);
    unit.items.splice(unit.items.indexOf(item)+1,0,replacement);
    return replacement;
  }

  function buildDirectSplitSyncPayload(item,replacement,partition){
    const sync_ops=[partition
      ? {type:'direct_split',id:item.id,newId:replacement.id,authorized:partition.authorizedIds,started:partition.startedIds}
      : {type:'direct_split',id:item.id,newId:replacement.id,deferred_partition:true}];
    const splitSummary={
      originalId:item.id,
      replacementId:replacement.id,
      originalCount:partition?partition.startedCount:null,
      draftCount:partition?partition.notStartedCount:null,
      assignedCount:partition?partition.assignedCount:null,
      ...(!partition?{awaitingVerification:true}:{})
    };
    return {sync_ops,splitSummary};
  }

  async function handleDirectSplitOutcome({target,item,replacement,partition,splitSummary,outcome,deferCommit}){
    if(deferCommit){
      applyOutcomeRecord(target.classId,outcome);
      const snap=publish(deriveOverallStatus(outcome.status));
      if(online())scheduleBackgroundCommit(target.classId);
      return {
        result:{
          snapshot:snap,originalItem:item,item:replacement,replaced:true,unchanged:false,committed:false,pending:true,
          ...(outcome.status==='pending-media'?{pendingMedia:true}:{}),
          ...(!partition?{awaitingParticipationVerification:true}:{}),
          splitSummary
        }
      };
    }
    if(outcome.status==='deferred'){
      const err=outcome.error||workspaceError('SPLIT_CONFLICT','Student participation changed. Refresh and retry.');
      return {retryableConflict:err.code==='SPLIT_CONFLICT',error:err};
    }
    if(outcome.status==='pending-media'||outcome.status==='media-failed'){
      applyOutcomeRecord(target.classId,outcome);
      return {
        result:{
          snapshot:publish(deriveOverallStatus(outcome.status)),originalItem:item,item:replacement,
          replaced:true,unchanged:false,committed:false,pending:true,pendingMedia:true,
          ...(outcome.mediaFailure?{mediaFailure:outcome.mediaFailure}:{}),splitSummary
        }
      };
    }
    if(outcome.status==='saved'){
      applyOutcomeRecord(target.classId,outcome);
      assignmentAccess[target.classId]={
        ...(assignmentAccess[target.classId]||{}),
        [item.id]:partition.startedCount,
        [replacement.id]:partition.notStartedCount
      };
      if(owns()&&classStore.setSyncMeta){
        await classStore.setSyncMeta({assignment_access_by_class:assignmentAccess}).catch(()=>{});
      }
      return {
        result:{snapshot:publish(deriveOverallStatus('saved')),originalItem:item,item:replacement,replaced:true,unchanged:false,committed:true,splitSummary}
      };
    }
    return null;
  }

  async function commitDirectSplit({target,updatedCourse,item,replacement,partition=null,deferCommit=false}){
    const {sync_ops,splitSummary}=buildDirectSplitSyncPayload(item,replacement,partition);
    const rec=records[target.classId];
    if(autosave&&prepareSave&&transport&&transport.commitClass){
      if(rec.dirty&&!rec.outbox){
        const flushed=await commitClassInternal(target.classId);
        if(flushed!=='saved'){
          throw workspaceError('PROTECTED_WRITE_DISABLED','Save or resolve pending class changes online before splitting a started assignment.');
        }
      }
      const outcome=await controller.editAndCommitClass(target.classId,async ()=>({course:updatedCourse,sync_ops}),{autosave:true,deferCommit});
      if(outcome.record)records[target.classId]=outcome.record;
      const handled=await handleDirectSplitOutcome({target,item,replacement,partition,splitSummary,outcome,deferCommit});
      if(handled)return handled;
      if(outcome.status==='pending'||outcome.status==='pending-offline'){
        return {
          result:{
            snapshot:publish(deriveOverallStatus(outcome.status)),
            originalItem:item,
            item:replacement,
            replaced:true,
            unchanged:false,
            committed:false,
            pending:true,
            splitSummary
          }
        };
      }
      throw outcome.error||workspaceError('SPLIT_CONFLICT','Could not save the new assignment version. Refresh and retry.');
    }
    records[target.classId]=await classStore.editClass(target.classId,updatedCourse,rec.serial);
    assignmentAccess[target.classId]={
      ...(assignmentAccess[target.classId]||{}),
      [item.id]:partition.startedCount,
      [replacement.id]:partition.notStartedCount
    };
    notifyClassUpdated(target.classId,'edited');
    return {
      result:{
        snapshot:publish(deriveOverallStatus('dirty')),
        originalItem:item,
        item:replacement,
        replaced:true,
        unchanged:false,
        committed:false,
        splitSummary
      }
    };
  }

  async function applyDeferredProtectedPatch({rec,target,updatedCourse,unit,item,candidate,options}){
    if(options&&options.splitConfirmed===true){
      const replacement=await buildDirectSplitReplacement(updatedCourse,unit,item,candidate,options);
      requireEdit();
      if(options.isActive&&!options.isActive()){
        throw workspaceError('STALE_SESSION','Authoring session is no longer active.');
      }
      const splitOutcome=await commitDirectSplit({
        target,updatedCourse,item,replacement,partition:options.partition||null,deferCommit:true
      });
      if(splitOutcome.error)throw splitOutcome.error;
      return splitOutcome.result;
    }
    Object.assign(item,candidate);
    item.definition_revision=await definitionRevision(item);
    const nextAwaiting=[...new Set([...(rec.awaiting_participation_verification||[]),target.itemId])];
    return finalizeInPlaceInstructionalSave(target,updatedCourse,item,{
      ...options,
      awaitingParticipationVerification:nextAwaiting,
      scheduleVerificationCommit:true
    });
  }

  async function confirmAndCommitImmediateSplit({target,updatedCourse,unit,item,candidate,participation,classified,patch,opts,attempt}){
    const confirmed=opts.splitConfirmed===true
      ? true
      : typeof opts.onReplacementRequired==='function'
        ? await opts.onReplacementRequired({
            item:structuredClone(item),participation,partition:classified.partition,retainedOnlyFormer:classified.retainedOnlyFormer
          })
        : false;
    requireEdit();
    if(opts.isActive&&!opts.isActive())throw workspaceError('STALE_SESSION','Authoring session is no longer active.');
    if(!confirmed){
      throw workspaceError('ASSIGNMENT_LOCKED','Students have already started this assignment. Protected instructions cannot be edited in place.');
    }
    const replacement=await buildDirectSplitReplacement(updatedCourse,unit,item,candidate,opts);
    requireEdit();
    if(opts.isActive&&!opts.isActive())throw workspaceError('STALE_SESSION','Authoring session is no longer active.');
    const splitOutcome=await commitDirectSplit({target,updatedCourse,item,replacement,partition:classified.partition});
    if(splitOutcome.retryableConflict&&attempt<1){
      return applyProtectedAssignmentPatch({target,patch,options:{...opts,splitConfirmed:true},attempt:attempt+1});
    }
    if(splitOutcome.error)throw splitOutcome.error;
    return splitOutcome.result;
  }

  async function verifyImmediateProtectedPatch({rec,target,updatedCourse,unit,item,candidate,patch,opts,attempt}){
    let participation;
    try{
      participation=await verifyAssignmentParticipation(target,opts);
    }catch(error){
      const canDefer=error&&error.code==='PROTECTED_WRITE_DISABLED'&&(deferParticipationVerification||opts.deferParticipationVerification===true);
      if(!canDefer)throw error;
      Object.assign(item,candidate);
      item.definition_revision=await definitionRevision(item);
      const nextAwaiting=[...new Set([...(rec.awaiting_participation_verification||[]),target.itemId])];
      return finalizeInPlaceInstructionalSave(target,updatedCourse,item,{...opts,awaitingParticipationVerification:nextAwaiting});
    }
    const classified=classifyDirectAssignmentEdit({course:updatedCourse,unit,item,participation,now:now()});
    if(classified.mode==='in_place'){
      Object.assign(item,candidate);
      item.definition_revision=await definitionRevision(item);
      const refs=collectLocalMediaRefs(item);
      const deferredMedia=refs.localVideos.size>0||refs.attachments.size>0;
      const nextAwaiting=deferredMedia
        ? [...new Set([...(rec.awaiting_participation_verification||[]),target.itemId])]
        : (rec.awaiting_participation_verification||[]).filter(id=>id!==target.itemId);
      return finalizeInPlaceInstructionalSave(target,updatedCourse,item,{
        ...opts,
        ...(nextAwaiting.length||deferredMedia?{awaitingParticipationVerification:nextAwaiting}:{})
      });
    }
    if(classified.mode==='blocked_closed'||classified.mode==='blocked_no_eligible'){
      throw workspaceError('ASSIGNMENT_LOCKED',formatBlockedSplitCopy(classified).message);
    }
    return confirmAndCommitImmediateSplit({target,updatedCourse,unit,item,candidate,participation,classified,patch,opts,attempt});
  }

  async function applyProtectedAssignmentPatch({target,patch,options,attempt=0}){
    const rec=records[target.classId];
    const updatedCourse=structuredClone(rec.working);
    const {unit,item}=resolvePatchItem(updatedCourse,target);
    const candidate=structuredClone(item);
    const patched=applyInstructionalPatch(candidate,patch,now());
    if(patched.unchanged)return {snapshot:snapshot(),item,replaced:false,unchanged:true};
    if(!protectedContentChanged(item,candidate)){
      Object.assign(item,candidate);
      item.definition_revision=await definitionRevision(item);
      return finalizeInPlaceInstructionalSave(target,updatedCourse,item,options);
    }
    const opts=options||{};
    const shouldDefer=(deferParticipationVerification||opts.deferParticipationVerification===true)
      &&opts.requireImmediateVerification!==true;
    if(shouldDefer){
      return applyDeferredProtectedPatch({rec,target,updatedCourse,unit,item,candidate,options:opts});
    }
    return verifyImmediateProtectedPatch({rec,target,updatedCourse,unit,item,candidate,patch,opts,attempt});
  }

  async function finalizeInPlaceInstructionalSave(target,updatedCourse,item,options){
    requireEdit();
    if(options?.isActive&&!options.isActive()){
      throw workspaceError('STALE_SESSION','Authoring session is no longer active.');
    }
    const editOpts=options?.awaitingParticipationVerification!==undefined
      ? {awaitingParticipationVerification:options.awaitingParticipationVerification}
      : {};
    await editClassWithCurrentSerial(target.classId,updatedCourse,editOpts);
    notifyClassUpdated(target.classId,'edited');
    const awaiting=records[target.classId]?.awaiting_participation_verification?.length>0;
    const refs=collectLocalMediaRefs(updatedCourse);
    const hasLocalMedia=refs.localVideos.size>0||refs.attachments.size>0;
    if(hasLocalMedia)pendingMediaClasses.add(target.classId);
    const dirtySnapshot=publish(deriveOverallStatus('dirty'));
    if(autosave&&online()){
      if(backgroundAutosave||options?.backgroundCommit===true||awaiting){
        scheduleBackgroundCommit(target.classId);
        return {
          snapshot:dirtySnapshot,
          item,
          replaced:false,
          unchanged:false,
          committed:false,
          pending:true,
          ...(awaiting?{awaitingParticipationVerification:true}:{})
        };
      }
      const commitStatus=await commitClassInternal(target.classId);
      return {snapshot:publish(deriveOverallStatus(commitStatus==='saved'?'saved':commitStatus)),item,replaced:false,unchanged:false,committed:commitStatus==='saved',pending:commitStatus!=='saved'};
    }
    return {
      snapshot:dirtySnapshot,
      item,
      replaced:false,
      unchanged:false,
      committed:false,
      ...(awaiting?{pending:true,awaitingParticipationVerification:true}:{})
    };
  }

  async function patchInstructionalContent(target,patch={},options={}){return serial(async()=>{
    requireEdit();
    if(!hydrated)throw workspaceError('INVALID_STATE','Workspace is not loaded.');
    assertInstructionalPatchAllowed(patch);
    const rec=records[target?.classId];
    validateInstructionalTarget(target,options,rec);
    if(isStagedPendingSplitReplacement(rec,target)){
      const updatedCourse=structuredClone(rec.outbox.proposed);
      const {item}=resolvePatchItem(updatedCourse,target);
      const patched=applyInstructionalPatch(item,patch,now());
      if(patched.unchanged)return {snapshot:snapshot(),item:patched.item,replaced:false,unchanged:true};
      if(item.type==='assignment')item.definition_revision=await definitionRevision(item);
      records[target.classId]=await classStore.updatePendingLibrarySync(target.classId,updatedCourse,rec.serial);
      notifyClassUpdated(target.classId,'edited');
      const refs=collectLocalMediaRefs(updatedCourse);
      const hasLocalMedia=refs.localVideos.size>0||refs.attachments.size>0;
      if(hasLocalMedia)pendingMediaClasses.add(target.classId);
      const nextSnapshot=publish(deriveOverallStatus(hasLocalMedia?'pending-media':'pending'));
      if(autosave&&online())scheduleBackgroundCommit(target.classId);
      return {
        snapshot:nextSnapshot,
        item:patched.item,
        replaced:false,
        unchanged:false,
        committed:false,
        pending:true,
        ...(hasLocalMedia?{pendingMedia:true}:{})
      };
    }
    const updatedCourse=structuredClone(rec.working);
    const {item}=resolvePatchItem(updatedCourse,target);
    const needsParticipationCheck=item.type==='assignment'&&((rec.revision??0)>=1||Boolean(rec.saved));
    if(needsParticipationCheck){
      return applyProtectedAssignmentPatch({target,patch,options});
    }
    const patched=applyInstructionalPatch(item,patch,now());
    if(patched.unchanged)return {snapshot:snapshot(),item:patched.item,replaced:false,unchanged:true};
    if(item.type==='assignment')item.definition_revision=await definitionRevision(item);
    return finalizeInPlaceInstructionalSave(target,updatedCourse,patched.item,options);
  });}

  async function save(classId){return serial(async()=>{
    const result=await saveInternal(classId);
    return online()&&Object.keys(meta.library_deferred||{}).length?fresh():result;
  });}

  async function discardAndReload(classId){return serial(async()=>{
    requireEdit();
    const ids=classId
      ?[classId]
      :Object.keys(records).filter(id=>records[id].dirty||records[id].outbox);
    if(!ids.length)return fresh({activeOnly:false});

    for(const id of ids){
      const rec=records[id];
      if(!rec)continue;
      if(rec.outbox&&!['conflict','rejected'].includes(rec.outbox.status)){
        throw workspaceError('SAVE_PENDING','Retry the unconfirmed save first.');
      }
      if(!rec.saved&&rec.revision===0){
        // Unsaved new class: remove locally without server call.
        await classStore.discardAndInstallClass(id,null,{},rec.serial);
        delete records[id];
        continue;
      }
      // Download latest from server FIRST; failure leaves local draft intact.
      const fetched=await transport.readClass(id);
      requireEdit();
      if(!fetched){
        await classStore.discardAndInstallClass(id,null,{},rec.serial);
        delete records[id];
      }else{
        records[id]=await classStore.discardAndInstallClass(id,fetched.course,{
          revision:fetched.revision,
          active:fetched.active,
          student_revision:fetched.student_revision
        },rec.serial);
      }
    }
    if(online()&&Object.keys(meta.library_deferred||{}).length)return fresh();
    return publish(deriveOverallStatus('clean'));
  });}

  async function correctRejected(classId){return serial(async()=>{
    requireEdit();
    const ids=classId
      ?[classId]
      :Object.keys(records).filter(id=>records[id].outbox?.status==='rejected');
    for(const id of ids){
      const rec=records[id];
      if(rec?.outbox?.status==='rejected'){
        records[id]=await classStore.releaseRejectedClass(id,rec.serial);
      }
    }
    return publish(deriveOverallStatus('dirty'));
  });}

  async function readInvitation(classId){
    if(closed)throw workspaceError('CLOSED','Workspace closed.');
    if(!transport.readInvitation)throw workspaceError('UNSUPPORTED','Invitations are unavailable.');
    return transport.readInvitation(classId);
  }

  async function loadMembers(classId){
    if(closed)throw workspaceError('CLOSED','Workspace closed.');
    if(!transport.readMembers)throw workspaceError('UNSUPPORTED','Student list is unavailable.');
    const result=await transport.readMembers(classId);
    const members=Array.isArray(result?.members)?result.members:[];
    memberCounts.set(classId,members.length);
    if(owns())await classStore.updateClassMeta?.(classId,{member_count:members.length}).catch(()=>{});
    publish();
    return members;
  }

  async function loadClassAccess(classId){
    if(closed)throw workspaceError('CLOSED','Workspace closed.');
    if(!transport.readMembers)throw workspaceError('UNSUPPORTED','Student list is unavailable.');
    const result=await transport.readMembers(classId);
    const members=Array.isArray(result?.members)?result.members:[];
    const removed_members=Array.isArray(result?.removed_members)?result.removed_members:[];
    memberCounts.set(classId,members.length);
    if(owns())await classStore.updateClassMeta?.(classId,{member_count:members.length}).catch(()=>{});
    publish();
    return {
      class_id:classId,
      editable:result?.editable!==false,
      members,
      removed_members
    };
  }

  async function removeMembers(classId,selection){
    requireEdit();
    if(!transport.removeMembers)throw workspaceError('UNSUPPORTED','Student removal is unavailable.');
    const result=await transport.removeMembers(classId,selection);
    const members=Array.isArray(result?.members)?result.members:[];
    const removed_members=Array.isArray(result?.removed_members)?result.removed_members:[];
    memberCounts.set(classId,members.length);
    if(result?.assignment_access&&typeof result.assignment_access==='object'){
      assignmentAccess[classId]=result.assignment_access;
      if(owns()){
        await classStore.setSyncMeta?.({assignment_access_by_class:assignmentAccess}).catch(()=>{});
      }
    }
    if(owns())await classStore.updateClassMeta?.(classId,{member_count:members.length}).catch(()=>{});
    publish();
    return {
      removed:Number(result?.removed||0),
      editable:result?.editable!==false,
      members,
      removed_members,
      assignment_access:result?.assignment_access||{}
    };
  }

  async function restoreMembers(classId,userIds){
    requireEdit();
    if(!transport.restoreMembers)throw workspaceError('UNSUPPORTED','Student restore is unavailable.');
    const result=await transport.restoreMembers(classId,userIds);
    const members=Array.isArray(result?.members)?result.members:[];
    const removed_members=Array.isArray(result?.removed_members)?result.removed_members:[];
    memberCounts.set(classId,members.length);
    if(owns())await classStore.updateClassMeta?.(classId,{member_count:members.length}).catch(()=>{});
    publish();
    return {
      restored:Number(result?.restored||0),
      editable:result?.editable!==false,
      members,
      removed_members
    };
  }

  async function loadAssignmentAccess(classId,assignmentId){
    if(closed)throw workspaceError('CLOSED','Workspace closed.');
    if(!transport.readAssignmentAccess)throw workspaceError('UNSUPPORTED','Assignment student access is unavailable.');
    const result=await transport.readAssignmentAccess(classId,assignmentId);
    if(Array.isArray(result?.members)){
      memberCounts.set(classId,result.members.length);
      const count=result.mode==='selected'
        ? result.members.filter(m=>m.has_access).length
        : null;
      const prev=assignmentAccess[classId]||{};
      if(count===null){
        if(Object.hasOwn(prev,assignmentId)){
          const next={...prev};delete next[assignmentId];
          assignmentAccess[classId]=next;
        }
      }else{
        assignmentAccess[classId]={...prev,[assignmentId]:count};
      }
      if(owns()){
        await classStore.setSyncMeta?.({assignment_access_by_class:assignmentAccess}).catch(()=>{});
      }
      publish();
    }
    return result;
  }

  async function updateAssignmentAccess(classId,assignmentId,body){
    requireEdit();
    if(!transport.updateAssignmentAccess)throw workspaceError('UNSUPPORTED','Assignment student access updates are unavailable.');
    const result=await transport.updateAssignmentAccess(classId,assignmentId,body);
    if(Array.isArray(result?.members)){
      memberCounts.set(classId,result.members.length);
    }
    if(result?.activity&&typeof result.activity==='object'){
      assignmentActivity[classId]=result.activity;
    }
    if(result?.assignment_access&&typeof result.assignment_access==='object'){
      assignmentAccess[classId]=result.assignment_access;
    }
    if(owns()){
      await classStore.setSyncMeta?.({
        activity_by_class:assignmentActivity,
        assignment_access_by_class:assignmentAccess
      }).catch(()=>{});
    }
    publish();
    return result;
  }

  async function loadAssignmentAccommodations(classId,assignmentId){
    if(closed)throw workspaceError('CLOSED','Workspace closed.');
    if(!transport.readAssignmentAccommodations)throw workspaceError('UNSUPPORTED','Student accommodations are unavailable.');
    return transport.readAssignmentAccommodations(classId,assignmentId);
  }

  async function saveAssignmentAccommodation(classId,assignmentId,userId,body){
    requireEdit();
    if(!transport.saveAssignmentAccommodation)throw workspaceError('UNSUPPORTED','Student accommodation updates are unavailable.');
    return transport.saveAssignmentAccommodation(classId,assignmentId,userId,body);
  }

  async function readAssignmentParticipation(classId,itemId){
    if(closed)throw workspaceError('CLOSED','Workspace closed.');
    if(isStagedPendingSplitReplacement(records[classId],{itemId})){
      return {id:itemId,retained:false,authorized:[],started:[],submitted:[]};
    }
    if(!online()||typeof transport?.readParticipation!=='function'){
      throw workspaceError('PROTECTED_WRITE_DISABLED','Go online to verify student participation before editing protected assignment instructions.');
    }
    let states;
    try{
      states=await transport.readParticipation(classId,[itemId]);
    }catch(error){
      throw workspaceError('PROTECTED_WRITE_DISABLED',error?.message||'Could not verify student participation before editing protected assignment instructions.');
    }
    const state=Array.isArray(states)?states.find(entry=>entry?.id===itemId):null;
    if(!state){
      throw workspaceError('PROTECTED_WRITE_DISABLED','Refresh to verify student participation before editing protected assignment instructions.');
    }
    return {
      ...state,
      retained:Boolean(state.retained),
      authorized:Array.isArray(state.authorized)?state.authorized:[],
      started:Array.isArray(state.started)?state.started:[],
      submitted:Array.isArray(state.submitted)?state.submitted:[]
    };
  }

  return {
    load,
    async recover(){
      if(!online()||!await gate.acquire(namespaceKey(namespace)))return;
      editable=true;
      await hydrateLocal();
      await recoverInstructions();
      await Promise.allSettled(Object.entries(records).map(async([id,rec])=>{
        if((rec.dirty||rec.outbox)&&!['conflict','rejected'].includes(rec.outbox?.status))
          await commitClassInternal(id);
      }));
    },
    now,
    readParticipation:readAssignmentParticipation,
    librarySource(classId){
      requireEdit();
      const rec=records[classId];
      const working=effectiveWorkingCourse(rec);
      if(!working||rec.marked_for_deletion)throw workspaceError('INVALID_STATE','Class is unavailable.');
      return structuredClone(working);
    },
    refresh:options=>serial(()=>fresh(options)),
    edit,
    patchInstructionalContent,
    save,
    discardAndReload,
    correctRejected,
    readInvitation,
    loadMembers,
    loadClassAccess,
    removeMembers,
    restoreMembers,
    loadAssignmentAccess,
    updateAssignmentAccess,
    loadAssignmentAccommodations,
    saveAssignmentAccommodation,
    snapshot,
    organizer:(view='teaching')=>{
      if(!hydrated)return organizerData([],meta.organizer_preferences?.[view]||null,view);
      const {active,inactive}=visibleClasses(!owns());
      const inactiveIds=new Set(inactive.map(c=>c.id));
      const all=[...active.filter(c=>!inactiveIds.has(c.id)),...inactive];
      return organizerData(all,meta.organizer_preferences?.[view]||null,view);
    },
    setOrganizerPreferences:(view,value)=>serial(async()=>{
      requireEdit();
      meta=await classStore.setOrganizerPreferences(view,value);
      return snapshot();
    }),
    search:(query,periods)=>searchWorkspace(snapshot().dashboard?.classes_teaching||[],query,periods),
    close(){closed=true;eventTarget?.removeEventListener?.('still-studio-online',reconnect);mediaSyncSub?.unsubscribe?.();pendingMediaClasses.clear();mediaFailures.clear();backgroundCommits.clear();libraryChanges?.close();controller.close();gate.release();classStore.close?.();}
  };
}

function defaultClassStore(namespace){
  return createClassStore(namespace,globalThis.indexedDB?{}:{storage:createMemoryClassStorage()});
}
