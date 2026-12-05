import * as C from '../../../shared/classes-data/contracts.js';
import {database,createDocumentStore,teacher,student,admin,changed,forbidden,json,parse,same,uid} from './database.js';
import {createCandidateStore} from './candidates.js';

const acceptance=r=>({event_id:r.event_id,accepted_at:r.accepted_at,definition_revision:r.definition_revision,activity_epoch:r.activity_epoch});
const commandOf=r=>({client_event_id:r.client_event_id,class_id:r.class_id,assignment_id:r.assignment_id,version:r.version,definition_revision:r.definition_revision,kind:r.kind,expected_policy_revision:r.expected_policy_revision});
const eventRecord=r=>({student_id:r.student_id,command:commandOf(r),acceptance:acceptance(r)});
const isFence=e=>/CHECK constraint|UNIQUE constraint|activity fence|immutable candidate|NOT NULL constraint/i.test(String(e));
export function createClassesDataStorage(env){
  const d=database(env),docs=createDocumentStore(d),candidates=createCandidateStore(d,docs);
  const {sql,one,all,run,batch}=d;
  const receiptRow=(t,s)=>one('SELECT request_hash,result FROM save_receipts WHERE teacher_id=? AND save_id=?',t,s);
  async function readHead(a){const h=await docs.head(teacher(a));if(!h)forbidden();return C.validateTeacherHead(h);}
  async function readSave(a,s){
    const t=teacher(a);C.id(s);const r=await receiptRow(t,s);if(r)return C.validateReceipt(parse(r.result));
    const row=await one("SELECT request_hash FROM save_staging WHERE teacher_id=? AND save_id=? AND state='staging'",t,s);
    return row?{state:'staging',save_id:s,request_hash:row.request_hash}:null;
  }
  function replay(r,hash){if(r.request_hash!==hash)C.fail('Save ID reused','SAVE_ID_REUSED');return C.validateReceipt(parse(r.result));}
  async function conflict(a,expected){
    const h=await docs.head(teacher(a));
    if(h&&h.revision!==expected)return {code:'WORKSPACE_CHANGED',current_revision:h.revision,comparison:await docs.readRoot(a,h.generation_id)};
    return {code:'STATE_CHANGED',current_revision:h?.revision??0,retryable:true};
  }
  async function commitPlan(a,plan){
    const t=teacher(a);C.validateCommitPlan(plan);
    let prior=await receiptRow(t,plan.save_id);if(prior)return replay(prior,plan.request_hash);
    const staging=await one('SELECT request_hash FROM save_staging WHERE teacher_id=? AND save_id=?',t,plan.save_id);
    if(staging?.request_hash&&staging.request_hash!==plan.request_hash)C.fail('Save ID reused','SAVE_ID_REUSED');
    const h=await docs.head(t);
    if((h?.revision??0)!==plan.expected_revision)return conflict(a,plan.expected_revision);
    const c=await candidates.get(t,plan.candidate_id);
    if(!c||c.state!=='sealed'||c.save_id!==plan.save_id||c.request_hash!==plan.request_hash||c.expected_revision!==plan.expected_revision)return conflict(a,plan.expected_revision);
    const noOp=c.revision===c.expected_revision;
    const root=noOp?await docs.readRoot(a,h.generation_id):parse(c.root_json);
    const clock=await docs.clock();
    const receipt=C.validateReceipt({save_id:plan.save_id,request_hash:plan.request_hash,committed_revision:c.revision,generation_id:root.generation_id,snapshot_root:root,reconciliations:plan.reconciliations??[],accepted_at:clock.now});
    if(!Array.isArray(receipt.reconciliations)){
      const rr=receipt.reconciliations.result_descriptor;
      const row=await one("SELECT raw_sha256 FROM documents WHERE teacher_id=? AND candidate_id=? AND doc_id=? AND kind='reconciliations'",t,c.candidate_id,rr.doc_id);
      if(!row||row.raw_sha256!==rr.raw_sha256||rr.generation_id!==c.candidate_id)C.fail('Unbound reconciliation document');
    }
    const token=uid();
    // Exactly one guard row is inserted. A false predicate becomes CHECK(0)
    // rather than a zero-row UPDATE. This batch has a fixed number of statements.
    const guard=sql("INSERT INTO transition_guards SELECT ?, CASE WHEN writes_available=1 AND EXISTS(SELECT 1 FROM generation_candidates g JOIN save_staging s USING(teacher_id,save_id) LEFT JOIN teacher_heads h ON h.teacher_id=g.teacher_id WHERE g.teacher_id=? AND g.candidate_id=? AND g.save_id=? AND g.request_hash=? AND s.request_hash=g.request_hash AND s.state='staging' AND g.state='sealed' AND g.expected_revision=? AND COALESCE(h.revision,0)=g.expected_revision AND COALESCE(h.activity_epoch,0)=g.expected_activity AND COALESCE(h.policy_epoch,0)=g.expected_policy AND g.clock_revision=experiment_clock.clock_revision AND (g.valid_from IS NULL OR now>=g.valid_from) AND (g.valid_until IS NULL OR now<g.valid_until) AND NOT EXISTS(SELECT 1 FROM save_receipts r WHERE r.teacher_id=g.teacher_id AND r.save_id=g.save_id)) THEN 1 ELSE 0 END,now FROM experiment_clock",token,t,c.candidate_id,plan.save_id,plan.request_hash,plan.expected_revision);
    const statements=[guard];
    if(!noOp)statements.push(sql("INSERT INTO teacher_heads(teacher_id,revision,generation_id,manifest_root_id,archive_catalog_revision,activity_epoch,policy_epoch) VALUES(?,?,?,?,?,?,?) ON CONFLICT(teacher_id) DO UPDATE SET revision=excluded.revision,generation_id=excluded.generation_id,manifest_root_id=excluded.manifest_root_id,archive_catalog_revision=excluded.archive_catalog_revision,policy_epoch=excluded.policy_epoch",t,c.revision,c.candidate_id,c.manifest_root_id,c.archive_catalog_revision,c.expected_activity,c.expected_policy+c.policy_changed));
    statements.push(
      sql("UPDATE generation_candidates SET state='committed' WHERE teacher_id=? AND candidate_id=? AND state='sealed'",t,c.candidate_id),
      sql("INSERT INTO save_receipts(teacher_id,save_id,request_hash,revision,generation_id,result,accepted_at) SELECT ?,?,?,?,?,json_set(?,'$.accepted_at',accepted_at),accepted_at FROM transition_guards WHERE token=?",t,plan.save_id,plan.request_hash,c.revision,root.generation_id,json(receipt),token),
      sql("UPDATE save_staging SET state='committed' WHERE teacher_id=? AND save_id=? AND state='staging'",t,plan.save_id),
      sql('DELETE FROM transition_guards WHERE token=?',token)
    );
    try{await batch(statements);}catch(e){
      prior=await receiptRow(t,plan.save_id);if(prior)return replay(prior,plan.request_hash);
      if(isFence(e))return conflict(a,plan.expected_revision);
      throw e;
    }
    return replay(await receiptRow(t,plan.save_id),plan.request_hash);
  }
  async function readPlanningState(a,ids){
    const t=teacher(a);C.uniqueIds(ids);
    // Capture all fences BEFORE activity reads on the primary session.
    const head=await readHead(a),clock=await docs.clock(),class_fences=[];
    for(const class_id of ids){
      const row=await one('SELECT activity_epoch,policy_revision FROM active_classes WHERE teacher_id=? AND generation_id=? AND class_id=?',t,head.generation_id,class_id);
      class_fences.push({class_id,activity_epoch:row?.activity_epoch??0,policy_revision:row?.policy_revision??0});
    }
    const activity=[];
    for(const class_id of ids){
      let last='';
      for(;;){
        const rows=await all('SELECT * FROM activity WHERE teacher_id=? AND class_id=? AND event_id>? ORDER BY event_id LIMIT 256',t,class_id,last);
        for(const row of rows){activity.push(eventRecord(row));last=row.event_id;}
        if(rows.length<256)break;
      }
    }
    return C.validatePlanningState({head,root:await docs.readRoot(a,head.generation_id),clock,class_fences,activity});
  }
  async function acceptActivity(a,command){
    const s=student(a);C.validateActivityCommand(command);
    const find=async()=>{const rows=await all('SELECT * FROM activity WHERE student_id=? AND client_event_id=? LIMIT 2',s,command.client_event_id);if(rows.length>1)changed();return rows[0];};
    const old=await find();if(old){if(!same(command,commandOf(old)))changed();return acceptance(old);}
    const scopes=await all('SELECT c.teacher_id FROM active_classes c JOIN memberships m ON m.teacher_id=c.teacher_id AND m.class_id=c.class_id WHERE c.class_id=? AND m.student_id=? AND m.active=1 LIMIT 2',command.class_id,s);
    if(scopes.length!==1)forbidden();
    const t=scopes[0].teacher_id,event=uid();
    const statements=[sql('INSERT INTO activity(teacher_id,event_id,student_id,client_event_id,class_id,assignment_id,version,definition_revision,kind,accepted_at,expected_policy_revision,activity_epoch) SELECT ?,?,?,?,?,?,?,?,?,now,?,(SELECT activity_epoch+1 FROM teacher_heads WHERE teacher_id=?) FROM experiment_clock',t,event,s,command.client_event_id,command.class_id,command.assignment_id,command.version,command.definition_revision,command.kind,command.expected_policy_revision,t)];
    if(command.kind==='submitted')statements.push(sql("INSERT INTO personal_history(teacher_id,student_id,artifact_id,assignment_id,version,definition_revision,event_id,kind) VALUES(?,?,?,?,?,?,?,'own-submission')",t,s,event,command.assignment_id,command.version,command.definition_revision,event));
    try{await batch(statements);}catch(e){
      const replay=await find();if(replay){if(!same(command,commandOf(replay)))changed();return acceptance(replay);}
      if(isFence(e)||/FOREIGN KEY/i.test(String(e)))changed();throw e;
    }
    return C.validateAcceptance(acceptance(await find()));
  }
  async function changeMembership(a,command){
    const t=admin(a);C.validateMembershipCommand(command);
    const read=()=>one('SELECT command_json,result_json FROM membership_receipts WHERE teacher_id=? AND operation_id=?',t,command.client_operation_id);
    const replay=r=>{if(!same(parse(r.command_json),command))changed();return parse(r.result_json);};
    const old=await read();if(old)return replay(old);
    const c=await one('SELECT policy_revision FROM active_classes WHERE teacher_id=? AND class_id=?',t,command.class_id);
    if(!c)forbidden();
    const token=uid(),receipt={client_operation_id:command.client_operation_id,policy_revision:command.expected_policy_revision+1,active:command.active};
    try{await batch([
      sql('INSERT INTO transition_guards SELECT ?,CASE WHEN writes_available=1 AND EXISTS(SELECT 1 FROM active_classes WHERE teacher_id=? AND class_id=? AND policy_revision=?) THEN 1 ELSE 0 END,now FROM experiment_clock',token,t,command.class_id,command.expected_policy_revision),
      sql('INSERT INTO memberships VALUES(?,?,?,?,1) ON CONFLICT(teacher_id,class_id,student_id) DO UPDATE SET active=excluded.active,revision=memberships.revision+1',t,command.class_id,command.student_id,Number(command.active)),
      sql('UPDATE class_index SET policy_revision=policy_revision+1 WHERE teacher_id=? AND class_id=?',t,command.class_id),
      sql('UPDATE teacher_heads SET policy_epoch=policy_epoch+1 WHERE teacher_id=?',t),
      sql('INSERT INTO membership_receipts VALUES(?,?,?,?)',t,command.client_operation_id,json(command),json(receipt)),
      sql('DELETE FROM transition_guards WHERE token=?',token)
    ]);}catch(e){const r=await read();if(r)return replay(r);if(isFence(e))changed();throw e;}
    return C.validateMembershipReceipt(receipt);
  }
  async function preferences(s){
    const row=await one("SELECT revision,values_json FROM student_preferences WHERE student_id=? AND scope='workspace'",s);
    return {preference_revision:row?.revision??0,values:row?parse(row.values_json):{}};
  }
  async function commitStudentPreferences(a,command){
    const s=student(a);C.validatePreferenceCommand(command);
    const token=uid(),rev=command.expected_preference_revision;
    try{await batch([
      sql("INSERT INTO transition_guards SELECT ?,CASE WHEN writes_available=1 AND COALESCE((SELECT revision FROM student_preferences WHERE student_id=? AND scope='workspace'),0)=? THEN 1 ELSE 0 END,now FROM experiment_clock",token,s,rev),
      sql("INSERT INTO student_preferences VALUES(?,'workspace',?,?) ON CONFLICT(student_id,scope) DO UPDATE SET revision=excluded.revision,values_json=excluded.values_json",s,rev+1,json(command.values)),
      sql('DELETE FROM transition_guards WHERE token=?',token)
    ]);}catch(e){if(isFence(e))changed();throw e;}
    return {preference_revision:rev+1,values:command.values};
  }
  async function readAuthorizedViewState(a,identity,generation_token=null){
    const s=student(a);C.validateViewIdentity(identity);
    if(identity.assignment_id){
      const history=await all('SELECT assignment_id,version,definition_revision,event_id,kind,document_id FROM personal_history WHERE student_id=? AND assignment_id=? AND version=? ORDER BY artifact_id',s,identity.assignment_id,identity.version);
      if(!history.length)forbidden();
      return C.validateAuthorizedViewState({history:history.map(({document_id,...h})=>document_id===null?h:{...h,document_id}),...await preferences(s)});
    }
    const rows=await all("SELECT c.teacher_id,c.class_id,c.generation_id,c.policy_revision,c.policy_epoch,c.teacher_activity_epoch,p.document_id FROM active_classes c JOIN memberships m ON m.teacher_id=c.teacher_id AND m.class_id=c.class_id AND m.student_id=? AND m.active=1 JOIN projection_states p ON p.teacher_id=c.teacher_id AND p.class_generation_id=c.class_generation_id WHERE c.class_id=? AND c.publication_state='published' LIMIT 2",s,identity.class_id);
    if(rows.length!==1)forbidden();const c=rows[0];
    if(generation_token!==null&&generation_token!==c.generation_id)changed();
    const descriptor=await docs.root(c.teacher_id,c.document_id,c.generation_id);
    return C.validateAuthorizedViewState({class_id:c.class_id,generation_id:c.generation_id,descriptor,membership:true,publication_state:'published',policy_revision:c.policy_revision,access_revision:c.policy_epoch,overlay_revision:c.teacher_activity_epoch,...await preferences(s)});
  }
  async function readArchiveCatalog(a,g,page=null){
    const t=teacher(a);await docs.readRoot(a,g);
    const root=await docs.root(t,g+':catalog',g);
    const offset=page?.offset??0;
    if(page){C.validateCatalogContinuation(page);if(page.generation_id!==g||page.raw_sha256!==root.raw_sha256||page.access_revision!==0)changed();}
    const rows=await all('SELECT record_json FROM archive_records WHERE teacher_id=? AND generation_id=? AND ordinal>=? ORDER BY ordinal LIMIT 257',t,g,offset);
    return C.validateCatalogPage({records:rows.slice(0,256).map(r=>parse(r.record_json)),next:rows.length>256?{offset:offset+256,generation_id:g,raw_sha256:root.raw_sha256,access_revision:0}:null});
  }
  async function advanceClock(a,time){
    admin(a);C.integer(time);
    const result=await run("UPDATE experiment_state SET fixture_time=?,clock_revision=clock_revision+1 WHERE singleton=1 AND clock_mode='fixture' AND fixture_time<=?",time,time);
    if(result.meta.changes!==1)changed();return docs.clock();
  }
  // Conservative cleanup: abandonment is serialized against commit by state
  // CAS. No physical GC until references across all generations can be proved.
  async function abandonExpired(a){
    const t=admin(a);
    await batch([
      sql("UPDATE generation_candidates SET state='abandoned' WHERE teacher_id=? AND state IN('staging','sealed') AND EXISTS(SELECT 1 FROM save_staging s CROSS JOIN experiment_clock c WHERE s.teacher_id=generation_candidates.teacher_id AND s.save_id=generation_candidates.save_id AND s.state='staging' AND s.expires_at<=c.now)",t),
      sql("UPDATE save_staging SET state='abandoned' WHERE teacher_id=? AND state='staging' AND expires_at<=(SELECT now FROM experiment_clock)",t)
    ]);
  }
  return C.assertPorts({readHead,readRoot:docs.readRoot,readDescriptor:docs.readDescriptor,readPage:docs.readPage,readDocument:docs.readDocument,readSave,stageChunk:docs.stageChunk,stageCandidate:candidates.stageCandidate,readCandidate:candidates.readCandidate,stageReconciliations:candidates.stageReconciliations,sealCandidate:candidates.sealCandidate,readPlanningState,commitPlan,acceptActivity,changeMembership,readAuthorizedViewState,readArchiveCatalog,commitStudentPreferences,advanceClock,abandonExpired},'storage');
}
