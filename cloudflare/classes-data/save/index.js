import {canonicalJson, fail, verifyCommitRequest, validateActor, validatePlanningState,
  validateReceipt, validateAcceptance, validateActivityCommand, validateFenceConflict, validateCandidateRecords,
  validateSealExpectation, validateCommitPlan, validateSaveStatus, validateRootDescriptor,
  MAX_RECEIPT_BYTES, requestHash, integer, uniqueIds, validateReconciliations} from '../../../shared/classes-data/contracts.js';
import {classRecords, materializeClass} from '../../../shared/classes-data/model.js';
import {joinDescriptor, readUtf8, StreamingSha256} from '../../../shared/classes-data/codec.js';
import {reconcileClass, planClass} from './planner.js';
export {planClass} from './planner.js';

const teacherOnly=actor=>{validateActor(actor);if(actor.role!=='teacher')fail('Teacher required','FORBIDDEN');};
const conflict=state=>({code:'WORKSPACE_CHANGED',current_revision:state.head.revision,comparison:state.root});
const equal=(a,b)=>canonicalJson(a)===canonicalJson(b);
const expected=request=>request.reviewed_revision??request.base_revision;
const ids=course=>[...classRecords(course)].map(r=>r.value.id);
const isEnded=(course,now)=>course.ends_at!==null&&course.ends_at<=now;

// Owner-authorized bounded document reader for fixture and paged manifests.
// Staged requests require a separate storage-side reader bound to save_id and
// the frozen root: never fall back to an arbitrary committed document.
export async function readCommittedSnapshot(storage,actor,root,{maxDocumentBytes=8_000_000}={}){
  async function json(descriptorRoot){
    validateRootDescriptor(descriptorRoot);
    if(descriptorRoot.generation_id!==root.generation_id)fail('Cross-generation reference');
    if(descriptorRoot.raw_bytes>maxDocumentBytes)fail('Fixture document exceeds reader budget','CHUNK_TOO_LARGE');
    const d=await joinDescriptor(descriptorRoot,ref=>storage.readPage(actor,descriptorRoot.doc_id,ref));
    const source=await storage.readDocument(actor,d);
    async function* verified(){
      const hash=new StreamingSha256();let bytes=0;
      for await(const chunk of source){
        if(!(chunk instanceof Uint8Array))fail('Invalid document bytes');
        bytes+=chunk.byteLength;
        if(bytes>d.raw_bytes||bytes>maxDocumentBytes)fail('Document length mismatch');
        hash.update(chunk);yield chunk;
      }
      if(bytes!==d.raw_bytes||hash.hex()!==d.raw_sha256)fail('Document hash mismatch');
    }
    try{return JSON.parse(await readUtf8(verified()));}
    catch(e){if(e.code)throw e;fail('Invalid committed document');}
  }
  const manifest=await json(root);
  if(root.kind!=='manifest'||manifest.teacher_id!==actor.id||manifest.schema_version!==1)
    fail('Invalid manifest');
  integer(manifest.revision);integer(manifest.archive_catalog_revision);
  const paged=!Object.hasOwn(manifest,'classes');
  if(paged){integer(manifest.class_count);if(!Object.hasOwn(manifest,'first'))fail('Missing manifest page');}
  else if(!Array.isArray(manifest.classes))fail('Invalid manifest classes');
  return {metadata:{schema_version:1,teacher_id:actor.id,revision:manifest.revision,
    archive_catalog_revision:manifest.archive_catalog_revision},classes:{
      async *[Symbol.asyncIterator](){
        async function* references(){
          if(!paged){for(const descriptor of manifest.classes)yield {descriptor};return;}
          let next=manifest.first,count=0;const seen=new Set();
          while(next!==null){
            validateRootDescriptor(next);
            if(next.kind!=='manifest'||seen.has(next.doc_id))fail('Invalid manifest page chain');
            seen.add(next.doc_id);
            const page=await json(next);
            if(!Array.isArray(page.records)||page.records.length===0||page.records.length>256||!Object.hasOwn(page,'next'))fail('Invalid manifest page');
            for(const ref of page.records){
              if(++count>manifest.class_count)fail('Manifest class count mismatch');
              yield ref;
            }
            next=page.next;
          }
          if(count!==manifest.class_count)fail('Manifest class count mismatch');
        }
        for await(const entry of references()){
          const ref=entry.descriptor;validateRootDescriptor(ref);
          if(ref.generation_id!==root.generation_id||!['working-class','archived-class'].includes(ref.kind))fail('Invalid class reference');
          const scope=ref.kind==='working-class'?'working':'archived',course=await json(ref);
          if(paged&&(entry.class_id!==course.id||entry.scope!==scope))fail('Manifest class identity mismatch');
          yield {scope,records:classRecords(course)};
        }
      }
    }};
}

// The provider binds every page/document read to this authenticated save and
// frozen root. No committed-document fallback is available for staged bytes.
export function createStagedSnapshotReader({authorizeRoot,readPage,readDocument},limits){
  if([authorizeRoot,readPage,readDocument].some(f=>typeof f!=='function'))throw new TypeError('Scoped staged reader ports required');
  return async(actor,input)=>{
    const request=structuredClone(input);teacherOnly(actor);await verifyCommitRequest(request);
    await authorizeRoot(actor,request.save_id,request.root_descriptor);
    return readCommittedSnapshot({
      readPage:(a,doc,ref)=>readPage(a,request.save_id,request.root_descriptor,doc,ref),
      readDocument:(a,descriptor)=>readDocument(a,request.save_id,request.root_descriptor,descriptor)
    },actor,request.root_descriptor,limits);
  };
}

// Fixture-scale adapter. A production-sized implementation must use a
// replayable manifest/record spool rather than the in-memory class map here.
async function collect(snapshot,teacher){
  if(snapshot?.metadata?.teacher_id!==teacher||snapshot.metadata.schema_version!==1)fail('Workspace owner mismatch','FORBIDDEN');
  const map=new Map(),seen=new Set();let bytes=0;
  // Explicit fixture cap until a streaming spool replaces this collector.
  const encoder=new TextEncoder();
  for await(const entry of snapshot.classes){
    if(!['working','archived'].includes(entry.scope))fail('Invalid class scope');
    const bounded={async *[Symbol.asyncIterator](){
      for await(const record of entry.records){
        bytes+=encoder.encode(canonicalJson(record)).length;
        if(bytes>16_000_000)fail('Fixture workspace exceeds planner budget','CHUNK_TOO_LARGE');
        yield record;
      }
    }};
    const course=await materializeClass(bounded);
    for(const id of ids(course)){if(seen.has(id))fail('Duplicate workspace identity');seen.add(id);}
    map.set(course.id,{scope:entry.scope,course});
  }
  return map;
}

export function createTeacherSave({storage,views,readSubmittedSnapshot,
  readCurrentSnapshot=(actor,root)=>readCommittedSnapshot(storage,actor,root),
  candidateInfo=(actor,id)=>storage.readCandidate(actor,id),
  stageReconciliations=storage.stageReconciliations?.bind(storage),
  readMembership,authorizeFixtureAdmin,viewPolicy=async()=>({})}){
  if(!storage||!views||typeof readSubmittedSnapshot!=='function')throw new TypeError('Storage, views and verified staged reader required');
  async function receipt(actor,request){
    const result=validateSaveStatus(await storage.readSave(actor,request.save_id));
    if(result?.request_hash&&result.request_hash!==request.request_hash)
      fail('Save ID already bound to another request','SAVE_ID_REUSED');
    return result&&Object.hasOwn(result,'committed_revision')?validateReceipt(result):null;
  }
  async function resolveSave(actor,request){
    teacherOnly(actor);request=structuredClone(request);await verifyCommitRequest(request);return receipt(actor,request);
  }
  async function finalize(actor,input,{archiveOnly=false}={}){
    teacherOnly(actor);
    // Freeze JSON metadata once; every retry uses the same ID, hash and actions.
    const request=structuredClone(input);
    await verifyCommitRequest(request);
    const prior=await receipt(actor,request);if(prior)return prior;
    let submitted=null;
    for(let attempt=0;attempt<=2;attempt++){
      try{
        const head=await storage.readHead(actor);
        if(head.revision!==expected(request))return conflict({head,root:await storage.readRoot(actor,head.generation_id)});
        const root=await storage.readRoot(actor,head.generation_id);
        const snapshot=await readCurrentSnapshot(actor,root);
        if(snapshot.metadata.revision!==head.revision||snapshot.metadata.archive_catalog_revision!==head.archive_catalog_revision)fail('Committed manifest does not match head');
        const current=await collect(snapshot,actor.id);
        if(!submitted&&!archiveOnly)submitted=await collect(await readSubmittedSnapshot(actor,request),actor.id);
        const target=archiveOnly?current:submitted;
        const affected=[...new Set([...current.keys(),...target.keys()])];
        const state=validatePlanningState(await storage.readPlanningState(actor,affected));
        if(state.head.revision!==expected(request))return conflict(state);
        const now=state.clock.now;
        const elapsed=[...current.values()].filter(x=>x.scope==='working'&&isEnded(x.course,now));
        if(elapsed.length&&!archiveOnly){
          // Publish the archive transition first, never apply a dirty draft to
          // the now read-only class. The resulting revision must be reviewed.
          const archiveReceipt=await reconcileArchivesInternal(actor,state);
          if(archiveReceipt.code)return archiveReceipt;
          const latest=await storage.readHead(actor);
          return conflict({head:latest,root:await storage.readRoot(actor,latest.generation_id)});
        }
        const owner=new Map();
        for(const [classId,{course}] of current)for(const id of ids(course))owner.set(id,classId);
        const actionsByClass=new Map();
        for(const [classId,{course}] of target)for(const id of ids(course)){
          if(owner.has(id)&&owner.get(id)!==classId)fail('Cross-class move','INVALID_DOCUMENT',{entity_ids:[id]});
          owner.set(id,classId);
        }
        for(const action of request.actions){
          const classId=owner.get(action.entity_id);
          if(!classId)fail('Unknown action target','INVALID_DOCUMENT',{entity_ids:[action.entity_id]});
          const list=actionsByClass.get(classId)??[];list.push(action);actionsByClass.set(classId,list);
        }
        const planned=new Map(),reconciliations=[];
        let validUntil=null;
        for(const classId of new Set([...target.keys(),...current.keys()])){
          const old=current.get(classId),next=target.get(classId);
          let result;
          if(old?.scope==='archived'||archiveOnly){
            if(!archiveOnly&&((next&&(next.scope!=='archived'||!equal(old.course,next.course)))||actionsByClass.has(classId)))
              fail('Archived class is read-only','INVALID_SCHEDULE',{entity_ids:[classId]});
            result={course:old.course,retained_ids:[],replacements:[]};
          }else{
            if(next?.scope==='archived')fail('Archive placement is server controlled','INVALID_DOCUMENT',{entity_ids:[classId]});
            // Membership must be read after the captured policy fence. A mutation
            // during this read forces the same bounded replan as an activity race.
            const members=readMembership?uniqueIds(await readMembership(actor,classId,state)):undefined;
            result=await reconcileClass(old?.course,next?.course,{...state,members},request.save_id,actionsByClass.get(classId)??[]);
          }
          if(!result.course)continue;
          const scope=old?.scope==='archived'||isEnded(result.course,now)?'archived':'working';
          planned.set(classId,{scope,course:result.course});
          if(result.retained_ids.length)reconciliations.push({code:'PROTECTED_RETAINED',entity_ids:result.retained_ids});
          if(result.replacements.length)reconciliations.push({code:'REPLACEMENT_CREATED',entity_ids:result.replacements});
          if(scope==='archived'&&old?.scope!=='archived')reconciliations.push({code:'ARCHIVED',entity_ids:[classId]});
          // Guard every future relevant boundary, conservatively across the class.
          for(const r of classRecords(result.course))for(const field of ['starts_at','ends_at','due_at','closes_at']){
            const t=r.value[field];if(t>now)validUntil=validUntil===null?t:Math.min(validUntil,t);
          }
          if(old?.course.ends_at>now)validUntil=validUntil===null?old.course.ends_at:Math.min(validUntil,old.course.ends_at);
          // Invoke the injected projection policy/provider. Storage v1 candidate
          // envelope cannot carry these outputs; consume for validation only.
          const projected=await views.buildClassView(classRecords(result.course),await viewPolicy(actor,classId,state));
          for await(const record of projected){canonicalJson(record);}
        }
        const ordered=new Map();
        for(const [id,entry] of planned)if(entry.scope==='working')ordered.set(id,entry);
        for(const [id,entry] of current)if(entry.scope==='archived'&&planned.has(id))ordered.set(id,planned.get(id));
        for(const [id,entry] of planned)if(entry.scope==='archived'&&!ordered.has(id))ordered.set(id,entry);
        const oldEntries=[...current.values()],newEntries=[...ordered.values()];
        const archiveChanged=!equal(oldEntries.filter(x=>x.scope==='archived'),newEntries.filter(x=>x.scope==='archived'));
        const changed=!equal(oldEntries.filter(x=>x.scope==='working'),newEntries.filter(x=>x.scope==='working'))||archiveChanged;
        const fences={revision:head.revision,activity_epoch:state.head.activity_epoch,policy_epoch:state.head.policy_epoch,
          clock_revision:state.clock.revision,valid_from:now,valid_until:validUntil};
        const records=validateCandidateRecords({request,workspace:{schema_version:1,teacher_id:actor.id,
          revision:head.revision+(changed?1:0),archive_catalog_revision:head.archive_catalog_revision+(archiveChanged?1:0)},
          fences,classes:{async *[Symbol.asyncIterator](){
            for(const scope of ['working','archived'])for(const entry of ordered.values())if(entry.scope===scope)
              yield {scope,records:classRecords(entry.course)};
          }}});
        let reconciliationOutput=reconciliations;
        const candidateId=await storage.stageCandidate(actor,request.save_id,records);
        // Reconciliation documents are part of the candidate: stage them while
        // it is inactive, then include them in the seal's verified count.
        if(new TextEncoder().encode(canonicalJson(reconciliations)).length>MAX_RECEIPT_BYTES/2){
          if(!stageReconciliations)fail('Reconciliation staging provider required','RETRYABLE',{retryable:true});
          reconciliationOutput=validateReconciliations(await stageReconciliations(actor,candidateId,reconciliations));
        }
        const info=await candidateInfo(actor,candidateId);
        const sealed=await storage.sealCandidate(actor,candidateId,validateSealExpectation({
          fences,root_hash:info.root.raw_sha256,document_count:info.document_count}));
        if(sealed.candidate_id!==candidateId||!equal(sealed.fences,fences)||!equal(sealed.root,info.root))
          fail('Sealed candidate mismatch');
        const response=await storage.commitPlan(actor,validateCommitPlan({save_id:request.save_id,candidate_id:candidateId,
          request_hash:request.request_hash,expected_revision:expected(request),reconciliations:reconciliationOutput}));
        if(!response.code)return validateReceipt(response);
        const recovered=await receipt(actor,request);if(recovered)return recovered;
        const rejection=validateFenceConflict(response);
        if(rejection.code==='WORKSPACE_CHANGED'||rejection.retryable===false||attempt===2)return rejection;
      }catch(e){
        // A network failure can occur after an accepted commit. Resolve the
        // original receipt before returning an error or attempting a retry.
        const recovered=await receipt(actor,request);if(recovered)return recovered;
        if(e.code!=='STATE_CHANGED'||attempt===2)throw e;
      }
    }
    fail('Planning retry budget exhausted','RETRYABLE',{retryable:true});
  }
  async function reconcileArchivesInternal(actor,state){
    const request={protocol_version:1,save_id:'archive:'+state.head.generation_id+':'+state.clock.revision+':'+state.head.revision,
      base_revision:state.head.revision,reviewed_revision:null,root_descriptor:state.root,actions:[],request_hash:'0'.repeat(64)};
    request.request_hash=await requestHash(request);
    return finalize(actor,request,{archiveOnly:true});
  }
  return {
    planClass,
    save:(actor,request)=>finalize(actor,request),
    resolveSave,
    async reconcileArchives(admin){
      validateActor(admin);
      if(admin.role!=='fixture-admin'||typeof authorizeFixtureAdmin!=='function')fail('Fixture admin required','FORBIDDEN');
      const actor=await authorizeFixtureAdmin(admin);teacherOnly(actor);
      const state=validatePlanningState(await storage.readPlanningState(actor,[]));
      return reconcileArchivesInternal(actor,state);
    },
    async acceptActivity(actor,command){
      validateActor(actor);if(actor.role!=='student')fail('Synthetic student required','FORBIDDEN');
      // Storage is the authoritative membership, policy, definition and time
      // transaction. No preliminary read can authorize an event.
      const frozen=structuredClone(command);validateActivityCommand(frozen);
      return validateAcceptance(await storage.acceptActivity(actor,frozen));
    }
  };
}
