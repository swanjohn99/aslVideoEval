// Executable provider doubles. Intentionally not imported by the running app.
// These model protocol behavior, not persistence, SQL or the production planner.
import {
  PROTOCOL_VERSION,fail,id,integer,keys,oneOf,validateRecordSource,canonicalJson,hashJson,validateActor,validateAction,
  validateTeacherHead,validateRootDescriptor,validateReceipt,validateActivityCommand,
  validateMembershipCommand,validatePreferenceCommand,verifyCommitRequest,
  validateDocumentDescriptor,assertPorts,logicalDescriptor,validateFences,validateSealExpectation,validateCommitPlan,validateCatalogContinuation,validateViewIdentity,validateCandidateRecords
} from '../../shared/classes-data/contracts.js';
import {encodeDocument,decodeDocument,verifyChunk,splitDescriptor} from '../../shared/classes-data/codec.js';
import {fixtureId,definitionRevision,classRecords,materializeClass,isPublished,canParticipate,validateWorkspace,validateClass} from '../../shared/classes-data/model.js';

const clone=v=>structuredClone(v);
const jsonEqual=(a,b)=>canonicalJson(a)===canonicalJson(b);
const forbidden=()=>fail('Content unavailable','FORBIDDEN');
const changed=()=>fail('State changed','STATE_CHANGED',{retryable:true});
const actor=(role,id)=>({role,id});
export const fixtureActors=Object.freeze({teacher:actor('teacher','teacher:fixture'),student:actor('student','student:one'),other:actor('student','student:two'),admin:{...actor('fixture-admin','admin:fixture'),teacher_id:'teacher:fixture'}});
export async function createExamples(){
  const teacher_id=fixtureActors.teacher.id,student=fixtureActors.student.id,other=fixtureActors.other.id;
  const now=Date.UTC(2026,11,4,18);
  const base={publication_state:'published',starts_at:now-86400000,ends_at:null};
  const assignment={...base,id:'assignment:one',type:'assignment',title:'First response',
    description:{type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'Sign hello 👋'}]}]},
    asset_id:null,group_id:'group:one',version:1,predecessor_id:null,due_at:now+86400000,
    grace_days:0,closes_at:now+86400000,close_origin:'scheduled',submission_student_ids:[student,other]};
  assignment.definition_revision=await definitionRevision(assignment);
  const lesson={...base,id:'lesson:one',type:'lesson',title:'Future lesson',starts_at:now+1000,
    description:{type:'doc',content:[]},asset_id:null};
  const course={...base,id:'class:one',revision:1,title:'ASL I',timezone:'America/New_York',deadline_time:'16:00',tags:['tag:asl'],favorite:true,units:[
    {...base,id:'unit:one',title:'Unit 1',items:[lesson,assignment]},
    {...base,id:'unit:draft',title:'Hidden unit',publication_state:'draft',items:[{...lesson,id:'lesson:hidden',title:'Hidden child'}]}
  ]};
  const archived={...clone(course),id:'class:archive',title:'Past ASL',ends_at:now-1,units:[]};
  const workspace={schema_version:PROTOCOL_VERSION,teacher_id,revision:1,classes:[course],archive_catalog_revision:1};
  const replacement={...clone(assignment),id:'assignment:two',version:2,predecessor_id:assignment.id,
    title:'Replacement',publication_state:'draft',description:{type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'Sign goodbye'}]}]},
    submission_student_ids:[other]};
  replacement.definition_revision=await definitionRevision(replacement);
  const pruned={...clone(course),units:[{...clone(course.units[0]),items:[clone(assignment)]}]};
  return {now,workspace,course,archived,assignment,replacement,pruned,
    comparison:{revision:workspace.revision,read_only:true,workspace:clone(workspace)}};
}
// Strict public allowlist for basic fixture descriptions. Unknown nodes,
// attributes and asset references are omitted, never spread into a public view.
function publicDescription(node){
  if(!node||typeof node!=='object'||Array.isArray(node))return null;
  if(!['doc','paragraph','text','heading','bulletList','orderedList','listItem','hardBreak','blockquote'].includes(node.type))return null;
  const result={type:node.type};
  if(node.type==='text'&&typeof node.text==='string')result.text=node.text;
  if(Array.isArray(node.content))result.content=node.content.map(publicDescription).filter(Boolean);
  return result;
}
const pick=(o,ks)=>Object.fromEntries(ks.filter(k=>Object.hasOwn(o,k)).map(k=>[k,clone(o[k])]));
const schedule=['id','title','publication_state','starts_at','ends_at'];
const policyShape=c=>({publication_state:c.publication_state,starts_at:c.starts_at,ends_at:c.ends_at,units:c.units.map(u=>({id:u.id,publication_state:u.publication_state,starts_at:u.starts_at,ends_at:u.ends_at,items:u.items.map(i=>pick(i,['id','publication_state','starts_at','ends_at','closes_at','submission_student_ids','definition_revision','version']))}))});
export function publicFixtureClass(course,policy={}){
  if(!isPublished(course))return null;
  return {...pick(course,[...schedule,'revision','timezone','deadline_time']),units:course.units.filter(u=>isPublished(u)).map(unit=>({
    ...pick(unit,schedule),items:unit.items.filter(i=>isPublished(i)).map(item=>({
      ...pick(item,[...schedule,'type','version','group_id','predecessor_id','definition_revision','due_at','grace_days','closes_at','close_origin','response_type']),
      description:publicDescription(item.description),asset_id:policy.public_asset_ids?.includes(item.asset_id)?item.asset_id:null
    }))
  }))};
}
async function documentFor(value,teacher,doc_id,kind,generation){
  const enc=await encodeDocument(new TextEncoder().encode(canonicalJson(value)),{teacher_id:teacher,doc_id,kind});
  const {root,pages}=await splitDescriptor(enc.descriptor,generation);
  const gzip=new Map();for await(const x of enc.chunks)gzip.set(x.descriptor.chunk_id,x.gzip);
  return {descriptor:enc.descriptor,root,pages,gzip};
}
export async function createMemoryStorage({examples,actors=fixtureActors}={}){
  examples??=await createExamples();
  const teacher=actors.teacher.id;
  let now=examples.now,clock_revision=0;
  let candidateSequence=0;
  let workspace=clone(examples.workspace),archived=[clone(examples.archived)];
  const docs=new Map(),roots=new Map(),saves=new Map(),chunks=new Map(),candidates=new Map(),
    memberships=new Map(),policy=new Map(),activity=new Map(),membershipOps=new Map(),preferences=new Map(),history=new Map(),views=new Map(),classEpochs=new Map();
  const membershipKey=(c,s)=>JSON.stringify([c,s]);
  const authorizeTeacher=a=>{validateActor(a);if(a.role!=='teacher'||a.id!==teacher)forbidden();};
  const authorizeAdmin=a=>{validateActor(a);if(a.role!=='fixture-admin'||a.teacher_id!==teacher||a.id!==actors.admin.id)forbidden();};
  const authorizeStudent=a=>{validateActor(a);if(a.role!=='student')forbidden();};
  const allClasses=()=>[...workspace.classes,...archived];
  const findClass=c=>allClasses().find(x=>x.id===c);
  const active=(c,s)=>memberships.get(membershipKey(c,s))===true;
  const revision=c=>policy.get(c)??0;
  const personal=(a)=>history.get(a.id)??[];
  const privatePreferences=a=>preferences.get(a.id)??{preference_revision:0,values:{}};
  for(const c of allClasses())for(const a of [actors.student,actors.other])memberships.set(membershipKey(c.id,a.id),true);
  async function prepare(ws,archive,generation){
    const entries=[];
    for(const c of [...ws.classes,...archive]){
      const kind=archive.some(x=>x.id===c.id)?'archived-class':'working-class';
      const d=await documentFor(c,teacher,generation+':'+c.id,kind,generation);entries.push(d);
      const view=publicFixtureClass(c);
      if(view)entries.push(await documentFor(view,teacher,generation+':view:'+c.id,'class-view',generation));
    }
    const catalog=archive.map(c=>({id:c.id,title:c.title,starts_at:c.starts_at,ends_at:c.ends_at,tags:c.tags,favorite:c.favorite,
      units:c.units.map(u=>({id:u.id,title:u.title,items:u.items.map(i=>pick(i,['id','title','type','predecessor_id']))}))}));
    const catalogDoc=await documentFor(catalog,teacher,generation+':catalog','catalog',generation);entries.push(catalogDoc);
    const rootDoc=await documentFor({schema_version:1,teacher_id:teacher,revision:ws.revision,
      archive_catalog_revision:ws.archive_catalog_revision,classes:entries.filter(d=>['working-class','archived-class'].includes(d.descriptor.kind)).map(d=>d.root),
      catalog:catalogDoc.root},teacher,generation+':manifest','manifest',generation);entries.push(rootDoc);
    return {entries,root:rootDoc.root,catalog};
  }
  const initial=await prepare(workspace,archived,'generation:1');
  let head=validateTeacherHead({revision:workspace.revision,generation_id:'generation:1',manifest_root_id:initial.root.doc_id,
    archive_catalog_revision:workspace.archive_catalog_revision,activity_epoch:0,policy_epoch:0});
  let catalog=initial.catalog;
  function install(bundle){
    views.clear();for(const d of bundle.entries){docs.set(d.descriptor.doc_id,d);
      if(d.descriptor.kind==='class-view'){
        const classId=d.descriptor.doc_id.slice(d.root.generation_id.length+6);
        views.set(classId,d);
      }}
    roots.set(bundle.root.generation_id,bundle.root);
  }
  install(initial);
  function authorizeDoc(a,d){
    if(!d)forbidden();
    if(a.role==='teacher'){authorizeTeacher(a);return;}
    authorizeStudent(a);
    if(![...views].some(([classId,current])=>current.descriptor.doc_id===d.descriptor.doc_id&&active(classId,a.id))&&
      !personal(a).some(x=>x.document_id===d.descriptor.doc_id))forbidden();
  }
  function readSaveRecord(a,save_id){authorizeTeacher(a);id(save_id);return saves.get(save_id);}
  const storage={
    async readHead(a){authorizeTeacher(a);return clone(head);},
    async readRoot(a,generation_id=head.generation_id){authorizeTeacher(a);const root=roots.get(generation_id);if(!root)forbidden();return clone(root);},
    async readDocument(a,descriptor){
      validateDocumentDescriptor(descriptor);const d=docs.get(descriptor.doc_id);authorizeDoc(a,d);
      if(!jsonEqual(d.descriptor,descriptor))fail('Descriptor mismatch');
      return decodeDocument(d.descriptor,async c=>{authorizeDoc(a,d);return d.gzip.get(c.chunk_id).slice();});
    },
    async readDescriptor(a,doc_id){const d=docs.get(doc_id);authorizeDoc(a,d);return clone(d.descriptor);},
    async readPage(a,doc_id,ref){const d=docs.get(doc_id);authorizeDoc(a,d);const p=d.pages.find(x=>jsonEqual(x.ref,ref));if(!p)forbidden();return clone(p.page);},
    async readSave(a,save_id){const s=readSaveRecord(a,save_id);return s?clone(s.receipt??{state:'staging',save_id,request_hash:s.request_hash??null}):null;},
    async stageChunk(a,save_id,chunk){
      authorizeTeacher(a);id(save_id);
      const d=chunk.descriptor;
      await verifyChunk(d,chunk.gzip);
      if(d.chunk_id!==teacher+':'+d.raw_sha256)forbidden();
      const existing=chunks.get(d.chunk_id);
      if(existing&&(existing.descriptor.raw_sha256!==d.raw_sha256||existing.descriptor.raw_bytes!==d.raw_bytes))fail('Chunk ID reused');
      if(!existing)chunks.set(d.chunk_id,{descriptor:clone(d),gzip:chunk.gzip.slice()});
      if(!saves.has(save_id))saves.set(save_id,{});
      return {...clone(chunks.get(d.chunk_id).descriptor),ordinal:d.ordinal};
    },
    async stageCandidate(a,save_id,records){
      authorizeTeacher(a);id(save_id);validateCandidateRecords(records);
      await verifyCommitRequest(records.request);validateFences(records.fences);
      if(records.request.save_id!==save_id)fail('Save ID mismatch');
      const s=saves.get(save_id)??{};
      if(s.request_hash&&s.request_hash!==records.request.request_hash)fail('Save ID reused','SAVE_ID_REUSED');
      if(s.receipt)return s.receipt.generation_id;
      if(records.workspace.teacher_id!==teacher)forbidden();
      const ws={...clone(records.workspace),classes:[]},archive=[],seen=new Set();
      // Only this fixture double materializes trees. Production consumes each
      // class record stream incrementally into its external spool.
      for await(const entry of records.classes){
        keys(entry,['scope','records']);oneOf(entry.scope,['working','archived']);validateRecordSource(entry.records);
        const course=await materializeClass(validateClass(entry.records,{seen}));
        (entry.scope==='working'?ws.classes:archive).push(course);
      }
      await validateWorkspace(ws);
      // A frozen save can have several inactive attempts after fence conflicts.
      // Candidate identity is distinct from the idempotent command identity.
      const attempt=String(++candidateSequence);
      const candidate_id=fixtureId('candidate',save_id,attempt);
      const generation=fixtureId('generation',save_id,attempt);
      const bundle=await prepare(ws,archive,generation);
      if(saves.get(save_id)?.request_hash&&saves.get(save_id).request_hash!==records.request.request_hash)fail('Save ID reused','SAVE_ID_REUSED');
      if(saves.get(save_id)?.receipt)return saves.get(save_id).receipt.generation_id;
      candidates.set(candidate_id,{save_id,records:{request:clone(records.request),fences:clone(records.fences)},workspace:ws,archive,bundle,state:'staging'});
      saves.set(save_id,{request_hash:records.request.request_hash});return candidate_id;
    },
    async sealCandidate(a,candidate_id,expected){
      authorizeTeacher(a);validateSealExpectation(expected);const c=candidates.get(candidate_id);if(!c||c.state!=='staging')changed();
      if(!jsonEqual(c.records.fences,expected.fences)||expected.root_hash!==c.bundle.root.raw_sha256||
        expected.document_count!==c.bundle.entries.length)fail('Candidate seal mismatch');
      c.state='sealed';return {candidate_id,root:clone(c.bundle.root),fences:clone(expected.fences)};
    },
    async readCandidate(a,candidate_id){
      authorizeTeacher(a);const c=candidates.get(candidate_id);if(!c)forbidden();
      return {root:clone(c.bundle.root),document_count:c.bundle.entries.length};
    },
    async readPlanningState(a,affected_ids){
      authorizeTeacher(a);
      return {head:clone(head),root:clone(roots.get(head.generation_id)),clock:{now,revision:clock_revision},
        class_fences:affected_ids.map(class_id=>({class_id,activity_epoch:classEpochs.get(class_id)??0,policy_revision:revision(class_id)})),
        activity:[...activity.values()].filter(e=>affected_ids.includes(e.command.class_id)).map(clone)};
    },
    async commitPlan(a,plan){
      authorizeTeacher(a);validateCommitPlan(plan);const s=saves.get(plan.save_id);
      if(s?.request_hash&&s.request_hash!==plan.request_hash)fail('Save ID reused','SAVE_ID_REUSED');
      if(s?.receipt)return clone(s.receipt);
      const conflict=()=>({code:'WORKSPACE_CHANGED',current_revision:head.revision,comparison:clone(roots.get(head.generation_id))});
      if(plan.expected_revision!==head.revision)return conflict();
      const c=candidates.get(plan.candidate_id);
      if(!c||c.state!=='sealed'||c.save_id!==plan.save_id||c.records.request.request_hash!==plan.request_hash)changed();
      const f=c.records.fences;
      if(f.revision!==head.revision)return conflict();
      if(f.activity_epoch!==head.activity_epoch||f.policy_epoch!==head.policy_epoch||f.clock_revision!==clock_revision||
        (f.valid_from!=null&&now<f.valid_from)||(f.valid_until!=null&&now>=f.valid_until))
        return {code:'STATE_CHANGED',current_revision:head.revision,retryable:true};
      const noChange=jsonEqual({...c.workspace,revision:head.revision},workspace)&&jsonEqual(c.archive,archived);
      const nextRevision=head.revision+(noChange?0:1);
      if(c.workspace.revision!==nextRevision)fail('Candidate revision mismatch');
      const root=noChange?roots.get(head.generation_id):c.bundle.root;
      const receipt=validateReceipt({save_id:plan.save_id,request_hash:plan.request_hash,committed_revision:nextRevision,
        generation_id:root.generation_id,snapshot_root:clone(root),reconciliations:clone(plan.reconciliations??[]),accepted_at:now});
      // No await between guards and publication: simulates one atomic transition.
      if(!noChange){
        let policyChanged=false;
        const previousClasses=new Map(allClasses().map(x=>[x.id,x]));
        for(const next of [...c.workspace.classes,...c.archive]){
          const prev=previousClasses.get(next.id);
          if(!prev||!jsonEqual(policyShape(prev),policyShape(next))){policy.set(next.id,revision(next.id)+1);policyChanged=true;}
          previousClasses.delete(next.id);
        }
        for(const [class_id] of previousClasses){policy.set(class_id,revision(class_id)+1);policyChanged=true;}
        workspace=c.workspace;archived=c.archive;catalog=c.bundle.catalog;install(c.bundle);
        head={...head,revision:nextRevision,generation_id:root.generation_id,manifest_root_id:root.doc_id,
          archive_catalog_revision:workspace.archive_catalog_revision,policy_epoch:head.policy_epoch+(policyChanged?1:0)};}
      c.state='committed';saves.set(plan.save_id,{request_hash:plan.request_hash,receipt});return clone(receipt);
    },
    async acceptActivity(a,command){
      authorizeStudent(a);validateActivityCommand(command);
      const key=JSON.stringify([a.id,command.client_event_id]),previous=activity.get(key);
      if(previous){if(!jsonEqual(previous.command,command))fail('Event ID reused','STATE_CHANGED');return clone(previous.acceptance);}
      const course=findClass(command.class_id);
      if(!course||!active(course.id,a.id))forbidden();
      if(command.expected_policy_revision!==revision(course.id))changed();
      const unit=course.units.find(u=>u.items.some(i=>i.id===command.assignment_id));
      const item=unit?.items.find(i=>i.id===command.assignment_id);
      if(!item||item.version!==command.version||item.definition_revision!==command.definition_revision||
        !canParticipate({course,unit,item,membership:true,eligible:item.submission_student_ids?.includes(a.id),now}))changed();
      const acceptance={event_id:fixtureId('event',a.id,command.client_event_id),accepted_at:now,definition_revision:item.definition_revision,
        activity_epoch:head.activity_epoch+1};
      activity.set(key,{student_id:a.id,command:clone(command),acceptance});head.activity_epoch++;
      classEpochs.set(course.id,(classEpochs.get(course.id)??0)+1);
      if(command.kind==='submitted')history.set(a.id,[...personal(a),{assignment_id:item.id,version:item.version,
        definition_revision:item.definition_revision,event_id:acceptance.event_id,kind:'own-submission'}]);
      return clone(acceptance);
    },
    async changeMembership(a,command){
      authorizeAdmin(a);validateMembershipCommand(command);
      const old=membershipOps.get(command.client_operation_id);
      if(old){if(!jsonEqual(old.command,command))changed();return clone(old.receipt);}
      if(!findClass(command.class_id))forbidden();
      if(command.expected_policy_revision!==revision(command.class_id))changed();
      memberships.set(membershipKey(command.class_id,command.student_id),command.active);
      const next=revision(command.class_id)+1;policy.set(command.class_id,next);head.policy_epoch++;
      const receipt={client_operation_id:command.client_operation_id,policy_revision:next,active:command.active};
      membershipOps.set(command.client_operation_id,{command:clone(command),receipt});return clone(receipt);
    },
    async readAuthorizedViewState(a,identity,generation_token=null){
      authorizeStudent(a);validateViewIdentity(identity);
      if(generation_token!==null&&generation_token!==head.generation_id)changed();
      if(identity.assignment_id){
        const artifacts=personal(a).filter(x=>x.assignment_id===identity.assignment_id&&x.version===identity.version);
        if(!artifacts.length)forbidden();return {history:clone(artifacts),...clone(privatePreferences(a))};
      }
      const c=findClass(identity.class_id),d=views.get(identity.class_id);
      if(!c||!d||!active(c.id,a.id))forbidden();
      return {class_id:c.id,generation_id:head.generation_id,descriptor:clone(d.root),membership:true,publication_state:c.publication_state,
        policy_revision:revision(c.id),access_revision:head.policy_epoch,overlay_revision:head.activity_epoch,
        ...clone(privatePreferences(a))};
    },
    async readArchiveCatalog(a,generation_id,page_descriptor=null){
      authorizeTeacher(a);if(!roots.has(generation_id))forbidden();
      // Old generations remain readable; use the immutable prepared catalog.
      const d=docs.get(generation_id+':catalog');
      const records=JSON.parse(new TextDecoder().decode(await readAll(decodeDocument(d.descriptor,c=>d.gzip.get(c.chunk_id)))));
      const offset=page_descriptor?.offset??0;integer(offset);
      if(page_descriptor)validateCatalogContinuation(page_descriptor);
      if(page_descriptor&&(page_descriptor.generation_id!==generation_id||page_descriptor.raw_sha256!==d.descriptor.raw_sha256||page_descriptor.access_revision!==0))changed();
      return {records:records.slice(offset,offset+256),next:offset+256<records.length?{offset:offset+256,generation_id,raw_sha256:d.descriptor.raw_sha256,access_revision:0}:null};
    },
    async commitStudentPreferences(a,command){
      authorizeStudent(a);validatePreferenceCommand(command);
      const previous=privatePreferences(a);if(previous.preference_revision!==command.expected_preference_revision)changed();
      const next={preference_revision:previous.preference_revision+1,values:clone(command.values)};
      preferences.set(a.id,next);return clone(next);
    },
    async advanceClock(a,time){authorizeAdmin(a);integer(time);if(time<now)fail('Clock cannot go backwards');now=time;clock_revision++;return {now,revision:clock_revision};},
    // Fixture-only inspection, never an application port.
    inspect(){return {workspace:clone(workspace),archived:clone(archived),head:clone(head),now,catalog:clone(catalog)};},
    studentClasses(a){authorizeStudent(a);return allClasses().filter(c=>active(c.id,a.id)&&views.has(c.id)).map(c=>clone(c));},
    studentEvents(a){authorizeStudent(a);return [...activity.values()].filter(x=>x.student_id===a.id).map(clone);}
  };
  return assertPorts(storage,'storage');
}
async function readAll(stream){const parts=[];let length=0;for await(const b of stream){parts.push(b);length+=b.length;}const out=new Uint8Array(length);let offset=0;for(const b of parts){out.set(b,offset);offset+=b.length;}return out;}

export function createMemoryViews(storage){
  return assertPorts({
    async buildClassView(records,policy){const course=await materializeClass(records),view=publicFixtureClass(course,policy);return view?classRecords(view):[];},
    async readStudentManifest(a){
      const classes=storage.studentClasses(a);const states=await Promise.all(classes.map(c=>storage.readAuthorizedViewState(a,{class_id:c.id})));
      const {head,now}=storage.inspect();return {access_revision:head.policy_epoch,overlay_revision:head.activity_epoch,
        server_time:now,classes:states.map(s=>({class_id:s.class_id,descriptor:s.descriptor}))};
    },
    async readOverlay(a,access_revision){
      const {head,now}=storage.inspect();if(access_revision!==head.policy_epoch)changed();
      const eligibility=[];for(const c of storage.studentClasses(a)){
        const state=await storage.readAuthorizedViewState(a,{class_id:c.id});
        for(const u of c.units)for(const i of u.items)if(i.type==='assignment'&&isPublished(c,u,i))
          eligibility.push({class_id:c.id,assignment_id:i.id,version:i.version,definition_revision:i.definition_revision,
            policy_revision:state.policy_revision,eligible:canParticipate({course:c,unit:u,item:i,membership:true,eligible:i.submission_student_ids.includes(a.id),now})});
      }
      return {access_revision,overlay_revision:head.activity_epoch,eligibility,events:storage.studentEvents(a)};
    },
    async readHistory(a,assignment_id,version){return storage.readAuthorizedViewState(a,{assignment_id,version});}
  },'views');
}
export function createMemorySave(){
  return assertPorts({async planClass(base,submitted,current,save_id){
    const old=await materializeClass(base),next=await materializeClass(submitted);
    if(old.id!==next.id)fail('Cross-class move');
    // A test double preserves protected paths and makes deterministic replacements.
    // The complete reconciliation/time/archive algorithm belongs to PR 3.
    const retained_ids=[];
    for(const oldUnit of old.units)for(const original of oldUnit.items){
      if(original.type!=='assignment'||!current.activity.some(e=>e.command.assignment_id===original.id))continue;
      let unit=next.units.find(u=>u.id===oldUnit.id);
      if(!unit){unit={...oldUnit,items:[]};next.units.push(unit);retained_ids.push(unit.id);}
      const i=unit.items.findIndex(x=>x.id===original.id);
      if(i<0){unit.items.push(original);retained_ids.push(original.id);continue;}
      const edited=unit.items[i];
      if(edited.definition_revision!==original.definition_revision){
        const submittedStudents=new Set(current.activity.filter(e=>e.command.assignment_id===original.id&&e.command.kind==='submitted').map(e=>e.student_id));
        const replacement={...edited,id:fixtureId('replacement',save_id,original.id),version:original.version+1,
          predecessor_id:original.id,publication_state:'draft',submission_student_ids:edited.submission_student_ids.filter(s=>!submittedStudents.has(s))};
        unit.items.splice(i,1,{...original,closes_at:current.clock.now,close_origin:'manual_close',submission_student_ids:original.submission_student_ids.filter(s=>submittedStudents.has(s))},replacement);
        retained_ids.push(original.id);
      }
    }
    return {records:classRecords(next),retained_ids,view_input:classRecords(next)};
  }},'save');
}
export async function createMemoryWorkspaceStore(namespace,{initial}={}){
  id(namespace);let working=clone(initial),base=clone(initial),dirty=false,generation=0,outbox=null;
  const editable=()=>{if(outbox)changed();};
  return {
    async hydrate(snapshot){if(!dirty&&!outbox){base=clone(snapshot);working=clone(snapshot);}return clone(working);},
    async edit(fn){editable();const next=await fn(clone(working));working=await validateWorkspace(next);dirty=true;generation++;return clone(working);},
    async freezeSave(makeRequest){if(outbox)return clone(outbox);const request=await makeRequest(clone(working),base.revision);await verifyCommitRequest(request);
      outbox={request,workspace:clone(working),local_generation:generation};return clone(outbox);},
    async acknowledge(receipt,latest){if(!outbox||outbox.request.save_id!==receipt.save_id||outbox.request.request_hash!==receipt.request_hash)changed();
      if(!latest||latest.revision<receipt.committed_revision)return {acknowledgment_pending:true};
      base=clone(latest);working=clone(latest);outbox=null;dirty=false;return {acknowledgment_pending:false};},
    async discard(){editable();working=clone(base);dirty=false;return clone(working);},
    inspect(){return clone({namespace,working,base,dirty,generation,outbox});}
  };
}
export async function createMemoryClassesAdapter(store,transport){
  return {async load(){return store.hydrate(await transport.load());},async edit(fn){return store.edit(fn);},
    async save(makeRequest){const frozen=await store.freezeSave(makeRequest);const receipt=await transport.save(frozen);
      if(receipt.code)return receipt;let latest=null;try{latest=await transport.load();}catch{}
      return store.acknowledge(receipt,latest);},
    async refresh(){return store.hydrate(await transport.load());},
    async openComparison(generation_id){return {read_only:true,workspace:await transport.comparison(generation_id)};}};
}
export const browserDoubles=assertPorts({createWorkspaceStore:createMemoryWorkspaceStore,createClassesAdapter:createMemoryClassesAdapter},'browser');

// One-shot candidate source, shared by save producers and storage consumers.
export function candidateClasses(workspace,archived=[]){
  return {async *[Symbol.asyncIterator](){
    for(const course of workspace.classes)yield {scope:'working',records:classRecords(course)};
    for(const course of archived)yield {scope:'archived',records:classRecords(course)};
  }};
}
