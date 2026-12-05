// Protocol v1: shared by browser, Worker and fixture providers. No runtime I/O.
export const PROTOCOL_VERSION = 1;
export const MAX_RAW_CHUNK_BYTES = 1_000_000;
export const MAX_GZIP_CHUNK_BYTES = 1_800_000; // exclusive
export const MAX_PAGE_REFERENCES = 256;
export const MAX_RECEIPT_BYTES = 16 * 1024;
export const MAX_JSON_DEPTH = 64;
export const ERROR_STATUS = Object.freeze({
  WORKSPACE_CHANGED:409, STATE_CHANGED:409, SAVE_ID_REUSED:409,
  CHUNK_TOO_LARGE:413, INVALID_DOCUMENT:422, INVALID_SCHEDULE:422,
  PROTECTED_DELETION:422, FORBIDDEN:403, RETRYABLE:503
});
export class ContractError extends Error {
  constructor(code, message, details={}) {
    super(message); this.name='ClassesDataError'; this.code=code;
    this.status=ERROR_STATUS[code]; this.details=details;
    if (!this.status) throw new TypeError('Unknown contract error');
  }
  toJSON() {
    const error={code:this.code,message:this.message};
    for(const key of ['entity_ids','current_revision','retryable','comparison'])
      if(this.details[key]!==undefined) error[key]=this.details[key];
    return {error};
  }
}
export function fail(message,code='INVALID_DOCUMENT',details) {
  throw new ContractError(code,message,details);
}
export const own=(obj,key)=>Object.prototype.hasOwnProperty.call(obj,key);
export function object(value,name='object') {
  if(!value || typeof value!=='object' || Array.isArray(value) ||
    ![Object.prototype,null].includes(Object.getPrototypeOf(value))) fail('Invalid '+name);
  return value;
}
export function keys(value,required,optional=[],name='object') {
  object(value,name);
  for(const key of required) if(!own(value,key)) fail(name+' missing '+key);
  for(const key of Object.keys(value)) if(!required.includes(key)&&!optional.includes(key)) fail(name+' unknown '+key);
  return value;
}
export function id(value,name='id') {
  if(typeof value!=='string'||!value.length||value.length>256||!/^[A-Za-z0-9_.:-]+$/.test(value)) fail('Invalid '+name);
  return value;
}
export function integer(value,name='integer',min=0,max=Number.MAX_SAFE_INTEGER) {
  if(!Number.isSafeInteger(value)||value<min||value>max) fail('Invalid '+name);
  return value;
}
export function digest(value,name='hash') {
  if(typeof value!=='string'||!/^[0-9a-f]{64}$/.test(value)) fail('Invalid '+name);
  return value;
}
export function bool(value,name='boolean') {
  if(typeof value!=='boolean') fail('Invalid '+name);
  return value;
}
export function string(value,name='string') {
  if(typeof value!=='string') fail('Invalid '+name);
  return value;
}
export function oneOf(value,allowed,name='value') {
  if(!allowed.includes(value)) fail('Invalid '+name);
  return value;
}
export function nullable(value,validate) {return value===null?null:validate(value);}
export function array(value,validate,name='array',max=Infinity) {
  if(!Array.isArray(value)||value.length>max) fail('Invalid '+name);
  for(let i=0;i<value.length;i++) {
    if(!own(value,i)) fail('Sparse '+name);
    validate(value[i],i);
  }
  return value;
}
export function uniqueIds(value) {
  array(value,x=>id(x)); if(new Set(value).size!==value.length) fail('Duplicate ID'); return value;
}
// JSON canonicalization: recursively sorted keys, array order intact, no lossy JS values.
export function canonicalJson(value) {
  const seen=new Set();
  function visit(v,depth) {
    if(depth>MAX_JSON_DEPTH) fail('JSON nesting exceeds limit');
    if(v===null||typeof v==='boolean'||typeof v==='string') return JSON.stringify(v);
    if(typeof v==='number') {
      if(!Number.isFinite(v)) fail('Non-finite number'); return JSON.stringify(v);
    }
    if(typeof v!=='object'||seen.has(v)) fail('Non-JSON or cyclic value');
    seen.add(v);
    let result;
    if(Array.isArray(v)) {
      array(v,()=>{}); result='['+v.map(x=>visit(x,depth+1)).join(',')+']';
    } else {
      object(v);
      result='{'+Object.keys(v).sort().map(k=>{
        if(['__proto__','constructor','prototype'].includes(k)) fail('Unsafe JSON key');
        return JSON.stringify(k)+':'+visit(v[k],depth+1);
      }).join(',')+'}';
    }
    seen.delete(v); return result;
  }
  return visit(value,0);
}
export async function sha256(bytes) {
  const hash=await globalThis.crypto.subtle.digest('SHA-256',bytes);
  return Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('');
}
export async function hashJson(value) {return sha256(new TextEncoder().encode(canonicalJson(value)));}
export const DOCUMENT_KINDS=Object.freeze(['working-class','archived-class','catalog','manifest','class-view','definition','personal-history','reconciliations','descriptor-page']);
export function validateChunkDescriptor(v) {
  keys(v,['ordinal','chunk_id','raw_bytes','gzip_bytes','raw_sha256']);
  integer(v.ordinal,'ordinal');id(v.chunk_id);integer(v.raw_bytes,'raw bytes',1);integer(v.gzip_bytes,'gzip bytes',1);
  if(v.raw_bytes>MAX_RAW_CHUNK_BYTES||v.gzip_bytes>=MAX_GZIP_CHUNK_BYTES)fail('Chunk exceeds transport limit','CHUNK_TOO_LARGE');digest(v.raw_sha256);
  return v;
}
export function validateDocumentDescriptor(v) {
  keys(v,['doc_id','kind','raw_bytes','raw_sha256','chunks']);
  id(v.doc_id);oneOf(v.kind,DOCUMENT_KINDS,'document kind');integer(v.raw_bytes);digest(v.raw_sha256);
  let total=0;
  array(v.chunks,(c,i)=>{validateChunkDescriptor(c);if(c.ordinal!==i) fail('Unordered chunks');total+=c.raw_bytes;});
  if(total!==v.raw_bytes) fail('Document byte count mismatch');return v;
}
// A page reference addresses an immutable descriptor page, not a guessed chunk count.
export function validatePageReference(v) {
  keys(v,['page_id','ordinal','raw_sha256']);id(v.page_id);integer(v.ordinal);digest(v.raw_sha256);return v;
}
export function validateRootDescriptor(v) {
  keys(v,['doc_id','kind','raw_bytes','raw_sha256','generation_id','pages']);
  id(v.doc_id);oneOf(v.kind,DOCUMENT_KINDS);integer(v.raw_bytes);digest(v.raw_sha256);id(v.generation_id);
  array(v.pages,(p,i)=>{validatePageReference(p);if(p.ordinal!==i) fail('Unordered descriptor pages');},'pages',1);
  if(v.raw_bytes>0&&!v.pages.length) fail('Missing descriptor pages');return v;
}
export function validateDescriptorPage(v) {
  keys(v,['doc_id','generation_id','raw_sha256','chunks','next']);
  id(v.doc_id);id(v.generation_id);digest(v.raw_sha256);
  array(v.chunks,(c,i)=>{validateChunkDescriptor(c);if(i&&c.ordinal!==v.chunks[i-1].ordinal+1) fail('Unordered page');},'chunks',MAX_PAGE_REFERENCES);
  nullable(v.next,validatePageReference);return v;
}
export function validateTeacherHead(v) {
  keys(v,['revision','generation_id','manifest_root_id','archive_catalog_revision','activity_epoch','policy_epoch']);
  for(const k of ['revision','archive_catalog_revision','activity_epoch','policy_epoch']) integer(v[k],k);
  id(v.generation_id);id(v.manifest_root_id);return v;
}
export function validateActor(v) {
  object(v);id(v.id);oneOf(v.role,['teacher','student','fixture-admin'],'actor role');
  // Actor is supplied by trusted authentication, never deserialized from a command.
  return v;
}
export function validateAction(v) {
  keys(v,['kind','entity_id'],['entity_type','student_ids','starts_at','ends_at','due_at','grace_days','closes_at']);
  oneOf(v.kind,['draft','publish','publish_all','close','delete','roster','schedule'],'action');
  id(v.entity_id);
  if(own(v,'entity_type')) oneOf(v.entity_type,['class','unit','lesson','assignment']);
  if(v.kind==='roster') {if(!own(v,'student_ids')) fail('Missing roster');uniqueIds(v.student_ids);}
  else if(own(v,'student_ids')) fail('Roster on non-roster action');
  for(const k of ['starts_at','ends_at','due_at','closes_at','grace_days']) if(own(v,k)) {
    if(v.kind!=='schedule') fail('Schedule field on non-schedule action');
    nullable(v[k],x=>integer(x,k));
  }
  return v;
}
export function validateCommitRequest(v) {
  keys(v,['protocol_version','save_id','base_revision','reviewed_revision','root_descriptor','actions','request_hash']);
  if(v.protocol_version!==PROTOCOL_VERSION) fail('Unsupported protocol');
  id(v.save_id);integer(v.base_revision);nullable(v.reviewed_revision,integer);
  validateRootDescriptor(v.root_descriptor);array(v.actions,validateAction);digest(v.request_hash);
  return v;
}
// Exclude gzip_bytes only inside chunk descriptors; arbitrary action payloads never get stripped.
export function logicalDescriptor(v) {
  if(Array.isArray(v)) return v.map(logicalDescriptor);
  if(v===null||typeof v!=='object') return v;
  const chunk=own(v,'chunk_id')&&own(v,'ordinal')&&own(v,'raw_sha256');
  return Object.fromEntries(Object.entries(v).filter(([k])=>!(chunk&&k==='gzip_bytes')).map(([k,x])=>[k,logicalDescriptor(x)]));
}
export async function requestHash(v) {
  const {request_hash,...logical}=v;
  validateCommitRequest({...logical,request_hash:'0'.repeat(64)});
  return hashJson({...logical,root_descriptor:logicalDescriptor(logical.root_descriptor)});
}
export async function verifyCommitRequest(v) {
  validateCommitRequest(v);
  if(await requestHash(v)!==v.request_hash) fail('Request hash mismatch');
  return v;
}
export function validateReceipt(v) {
  keys(v,['save_id','request_hash','committed_revision','generation_id','snapshot_root','reconciliations','accepted_at']);
  id(v.save_id);digest(v.request_hash);integer(v.committed_revision);id(v.generation_id);
  validateRootDescriptor(v.snapshot_root);
  if(v.snapshot_root.generation_id!==v.generation_id) fail('Receipt generation mismatch');
  if(Array.isArray(v.reconciliations)) array(v.reconciliations,x=>{keys(x,['code','entity_ids']);id(x.code);uniqueIds(x.entity_ids);});
  else {keys(v.reconciliations,['result_descriptor']);validateRootDescriptor(v.reconciliations.result_descriptor);}
  integer(v.accepted_at);
  if(new TextEncoder().encode(canonicalJson(v)).length>MAX_RECEIPT_BYTES) fail('Receipt metadata exceeds limit');
  return v;
}
export function validateActivityCommand(v) {
  keys(v,['client_event_id','class_id','assignment_id','version','definition_revision','kind','expected_policy_revision']);
  for(const k of ['client_event_id','class_id','assignment_id']) id(v[k]);
  integer(v.version,'version',1);digest(v.definition_revision);oneOf(v.kind,['started','submitted']);integer(v.expected_policy_revision);return v;
}
export function validateAcceptance(v) {
  keys(v,['event_id','accepted_at','definition_revision','activity_epoch']);
  id(v.event_id);integer(v.accepted_at);digest(v.definition_revision);integer(v.activity_epoch);return v;
}
export function validateMembershipCommand(v) {
  keys(v,['client_operation_id','class_id','student_id','active','expected_policy_revision']);
  for(const k of ['client_operation_id','class_id','student_id']) id(v[k]);
  bool(v.active);integer(v.expected_policy_revision);return v;
}
export function validatePreferenceCommand(v) {
  keys(v,['expected_preference_revision','values']);
  integer(v.expected_preference_revision);object(v.values);canonicalJson(v.values);return v;
}
export function validateMembershipReceipt(v) {
  keys(v,['client_operation_id','policy_revision','active']);id(v.client_operation_id);integer(v.policy_revision);bool(v.active);return v;
}
export function validateFenceConflict(v) {
  keys(v,['code','current_revision'],['comparison','retryable','entity_ids']);
  oneOf(v.code,['WORKSPACE_CHANGED','STATE_CHANGED']);integer(v.current_revision);
  if(v.code==='WORKSPACE_CHANGED'&&!own(v,'comparison')) fail('Missing comparison');
  if(own(v,'comparison')) validateRootDescriptor(v.comparison);
  if(own(v,'retryable')) bool(v.retryable);
  if(own(v,'entity_ids')) uniqueIds(v.entity_ids);
  return v;
}
export function validateErrorEnvelope(v) {
  keys(v,['error']);const e=v.error;keys(e,['code','message'],['entity_ids','current_revision','retryable','comparison']);
  oneOf(e.code,Object.keys(ERROR_STATUS));string(e.message);
  if(own(e,'entity_ids')) uniqueIds(e.entity_ids);
  if(own(e,'current_revision')) integer(e.current_revision);
  if(own(e,'retryable')) bool(e.retryable);
  if(own(e,'comparison')) validateRootDescriptor(e.comparison);
  if(e.code==='FORBIDDEN'&&(own(e,'comparison')||own(e,'current_revision'))) fail('Authorization error exposes head');
  return v;
}
export const ROUTES=Object.freeze({
  teacherManifest:'GET /teacher/manifest',teacherGeneration:'GET /teacher/generations/:generationId',
  document:'GET /documents/:docId',chunk:'GET /documents/:docId/chunks/:ordinal',
  stageChunk:'PUT /teacher/saves/:saveId/chunks/:chunkId',commit:'POST /teacher/saves/:saveId/commit',
  save:'GET /teacher/saves/:saveId',archives:'GET /teacher/archives',
  studentManifest:'GET /student/manifest',studentClass:'GET /student/classes/:classId',
  overlay:'GET /student/overlay',preferences:'PUT /student/preferences',
  history:'GET /student/history/:assignmentId/:version',activity:'POST /test/activity',
  clock:'POST /test/clock',reconcileArchives:'POST /test/reconcile-archives',membership:'POST /test/membership'
});
export const API_PREFIX='/api/classes-data';
// All provider operations return promises; stream results are async iterables.
// Named positional arguments deliberately remain stable for independent PRs.
export const PORTS=Object.freeze({
  storage:Object.freeze({
    readHead:['actor'],readRoot:['actor','generation_id'],readDescriptor:['actor','doc_id'],readPage:['actor','doc_id','page_reference'],readDocument:['actor','descriptor'],readSave:['actor','save_id'],
    stageChunk:['actor','save_id','chunk'],stageCandidate:['actor','save_id','records'],
    sealCandidate:['actor','candidate_id','expected'],readPlanningState:['actor','affected_ids'],
    commitPlan:['actor','plan'],acceptActivity:['actor','command'],changeMembership:['actor','command'],
    readAuthorizedViewState:['actor','identity','generation_token'],readArchiveCatalog:['actor','generation_id','page_descriptor'],
    commitStudentPreferences:['actor','command']
  }),
  save:Object.freeze({planClass:['base_records','submitted_records','current_state','save_id']}),
  views:Object.freeze({buildClassView:['records','access_policy'],readStudentManifest:['actor'],readOverlay:['actor','access_revision'],readHistory:['actor','assignment_id','version']}),
  browser:Object.freeze({createWorkspaceStore:['namespace','dependencies'],createClassesAdapter:['store','transport']})
});
export function assertPorts(provider,group) {
  if(!own(PORTS,group)) fail('Unknown port group');
  for(const name of Object.keys(PORTS[group])) if(typeof provider?.[name]!=='function') fail('Missing '+group+'.'+name);
  return provider;
}

// Explicit DTO validators used by providers and contract test harnesses.
export function validateFences(v) {
  keys(v,['revision','activity_epoch','policy_epoch','clock_revision'],['valid_from','valid_until']);
  for(const k of ['revision','activity_epoch','policy_epoch','clock_revision']) integer(v[k],k);
  for(const k of ['valid_from','valid_until']) if(own(v,k)) nullable(v[k],integer);
  if(v.valid_from!=null&&v.valid_until!=null&&v.valid_from>=v.valid_until)fail('Invalid fence time interval','INVALID_SCHEDULE');
  return v;
}
export function validateClassFence(v) {
  keys(v,['class_id','activity_epoch','policy_revision']);id(v.class_id);integer(v.activity_epoch);integer(v.policy_revision);return v;
}
export function validateClock(v) {
  keys(v,['now','revision']);integer(v.now);integer(v.revision);return v;
}
export function validateActivityRecord(v) {
  keys(v,['student_id','command','acceptance']);id(v.student_id);validateActivityCommand(v.command);validateAcceptance(v.acceptance);
  if(v.command.definition_revision!==v.acceptance.definition_revision)fail('Activity definition mismatch');
  return v;
}
export function validatePlanningState(v) {
  keys(v,['head','root','clock','class_fences','activity']);
  validateTeacherHead(v.head);validateRootDescriptor(v.root);validateClock(v.clock);
  if(v.head.generation_id!==v.root.generation_id||v.head.manifest_root_id!==v.root.doc_id)fail('Planning head/root mismatch');
  array(v.class_fences,validateClassFence);uniqueIds(v.class_fences.map(x=>x.class_id));
  array(v.activity,validateActivityRecord);
  return v;
}
export function validateSealExpectation(v) {
  keys(v,['fences','root_hash','document_count']);validateFences(v.fences);digest(v.root_hash);integer(v.document_count,'document count',1);return v;
}
export function validateSealedCandidate(v) {
  keys(v,['candidate_id','root','fences']);id(v.candidate_id);validateRootDescriptor(v.root);validateFences(v.fences);return v;
}
export function validateCommitPlan(v) {
  keys(v,['save_id','candidate_id','request_hash','expected_revision'],['reconciliations']);
  id(v.save_id);id(v.candidate_id);digest(v.request_hash);integer(v.expected_revision);
  if(own(v,'reconciliations')) validateReconciliations(v.reconciliations);
  return v;
}
export function validateReconciliations(v) {
  if(Array.isArray(v))array(v,x=>{keys(x,['code','entity_ids']);id(x.code);uniqueIds(x.entity_ids);});
  else {keys(v,['result_descriptor']);validateRootDescriptor(v.result_descriptor);}
  return v;
}
export function validateCandidateRecords(v) {
  keys(v,['request','workspace','fences','classes']);validateCommitRequest(v.request);validateFences(v.fences);
  keys(v.workspace,['schema_version','teacher_id','revision','archive_catalog_revision']);
  if(v.workspace.schema_version!==PROTOCOL_VERSION)fail('Unsupported workspace schema');
  id(v.workspace.teacher_id);integer(v.workspace.revision);integer(v.workspace.archive_catalog_revision);
  validateRecordSource(v.classes);return v;
}
export function validateSaveStatus(v) {
  if(v===null)return v;
  if(own(v,'committed_revision'))return validateReceipt(v);
  keys(v,['state','save_id','request_hash']);oneOf(v.state,['staging']);id(v.save_id);nullable(v.request_hash,digest);return v;
}
export function validateViewIdentity(v) {
  object(v);
  if(own(v,'class_id')){keys(v,['class_id']);id(v.class_id);}
  else {keys(v,['assignment_id','version']);id(v.assignment_id);integer(v.version,'version',1);}
  return v;
}
export function validatePreferenceState(v) {
  keys(v,['preference_revision','values']);integer(v.preference_revision);object(v.values);canonicalJson(v.values);return v;
}
export function validateStudentManifest(v) {
  keys(v,['access_revision','overlay_revision','server_time','classes']);
  for(const k of ['access_revision','overlay_revision','server_time'])integer(v[k],k);
  array(v.classes,c=>{keys(c,['class_id','descriptor']);id(c.class_id);validateRootDescriptor(c.descriptor);
    if(c.descriptor.kind!=='class-view')fail('Not a shared class descriptor');});
  uniqueIds(v.classes.map(c=>c.class_id));return v;
}
export function validateEligibility(v){
  keys(v,['class_id','assignment_id','version','definition_revision','policy_revision','eligible']);
  id(v.class_id);id(v.assignment_id);integer(v.version,'version',1);digest(v.definition_revision);integer(v.policy_revision);bool(v.eligible);return v;
}
export function validateOverlay(v){
  keys(v,['access_revision','overlay_revision','eligibility','events']);
  integer(v.access_revision);integer(v.overlay_revision);array(v.eligibility,validateEligibility);array(v.events,validateActivityRecord);return v;
}
export function validateHistoryArtifact(v){
  keys(v,['assignment_id','version','definition_revision','event_id','kind'],['document_id']);
  id(v.assignment_id);integer(v.version,'version',1);digest(v.definition_revision);id(v.event_id);
  oneOf(v.kind,['own-submission','returned-feedback']);if(own(v,'document_id'))id(v.document_id);return v;
}
export function validateAuthorizedViewState(v){
  if(own(v,'history')){
    keys(v,['history','preference_revision','values']);array(v.history,validateHistoryArtifact);
  }else{
    keys(v,['class_id','generation_id','descriptor','membership','publication_state','policy_revision','access_revision','overlay_revision','preference_revision','values']);
    id(v.class_id);id(v.generation_id);validateRootDescriptor(v.descriptor);
    if(v.descriptor.generation_id!==v.generation_id||v.descriptor.kind!=='class-view')fail('View identity mismatch');
    if(v.membership!==true||v.publication_state!=='published')fail('Unauthorized view','FORBIDDEN');
    for(const k of ['policy_revision','access_revision','overlay_revision'])integer(v[k],k);
  }
  validatePreferenceState({preference_revision:v.preference_revision,values:v.values});return v;
}
export function validateCatalogContinuation(v){
  keys(v,['offset','generation_id','raw_sha256','access_revision']);integer(v.offset);id(v.generation_id);digest(v.raw_sha256);integer(v.access_revision);return v;
}
export function validateCatalogPage(v){
  keys(v,['records','next']);
  array(v.records,x=>{object(x);id(x.id);string(x.title);canonicalJson(x);},'archive records',MAX_PAGE_REFERENCES);
  nullable(v.next,validateCatalogContinuation);return v;
}
export function validateChunkUpload(v){
  keys(v,['descriptor','gzip']);validateChunkDescriptor(v.descriptor);
  if(!(v.gzip instanceof Uint8Array))fail('Expected compressed bytes');
  if(v.gzip.length>=MAX_GZIP_CHUNK_BYTES)fail('Compressed chunk exceeds limit','CHUNK_TOO_LARGE');
  if(v.gzip.length!==v.descriptor.gzip_bytes)fail('Compressed length mismatch');return v;
}
export function validateAsyncIterable(v){
  if(!v||typeof v[Symbol.asyncIterator]!=='function')fail('Expected async iterable');return v;
}
export function validateRecordSource(v){
  if(!v||!(typeof v[Symbol.asyncIterator]==='function'||typeof v[Symbol.iterator]==='function'))fail('Expected record source');return v;
}
export function validatePlannedClass(v){
  keys(v,['records','retained_ids','view_input']);validateRecordSource(v.records);uniqueIds(v.retained_ids);validateRecordSource(v.view_input);return v;
}
export function validateWorkspaceStore(v){
  for(const name of ['hydrate','edit','freezeSave','acknowledge','discard'])if(typeof v?.[name]!=='function')fail('Missing workspace store '+name);return v;
}
export function validateClassesAdapter(v){
  for(const name of ['load','edit','save','refresh','openComparison'])if(typeof v?.[name]!=='function')fail('Missing classes adapter '+name);return v;
}
// Storage provider boundary shape registry. Semantic authorization, actual
// digest verification and stream exhaustion remain provider responsibilities.
const optionalId=v=>v==null?v:id(v);
const nullableContinuation=v=>v==null?v:validateCatalogContinuation(v);
export const PORT_VALIDATORS=Object.freeze({
  storage:Object.freeze({
    readHead:{args:[validateActor],result:validateTeacherHead},
    readRoot:{args:[validateActor,optionalId],result:validateRootDescriptor},
    readDescriptor:{args:[validateActor,id],result:validateDocumentDescriptor},
    readPage:{args:[validateActor,id,validatePageReference],result:validateDescriptorPage},
    readDocument:{args:[validateActor,validateDocumentDescriptor],result:validateAsyncIterable},
    readSave:{args:[validateActor,id],result:validateSaveStatus},
    stageChunk:{args:[validateActor,id,validateChunkUpload],result:validateChunkDescriptor},
    stageCandidate:{args:[validateActor,id,validateCandidateRecords],result:id},
    sealCandidate:{args:[validateActor,id,validateSealExpectation],result:validateSealedCandidate},
    readPlanningState:{args:[validateActor,uniqueIds],result:validatePlanningState},
    commitPlan:{args:[validateActor,validateCommitPlan],result:v=>own(v,'code')?validateFenceConflict(v):validateReceipt(v)},
    acceptActivity:{args:[validateActor,validateActivityCommand],result:validateAcceptance},
    changeMembership:{args:[validateActor,validateMembershipCommand],result:validateMembershipReceipt},
    readAuthorizedViewState:{args:[validateActor,validateViewIdentity,optionalId],result:validateAuthorizedViewState},
    readArchiveCatalog:{args:[validateActor,id,nullableContinuation],result:validateCatalogPage},
    commitStudentPreferences:{args:[validateActor,validatePreferenceCommand],result:validatePreferenceState}
  }),
  save:Object.freeze({planClass:{args:[validateRecordSource,validateRecordSource,validatePlanningState,id],result:validatePlannedClass}}),
  views:Object.freeze({
    buildClassView:{args:[validateRecordSource,object],result:validateRecordSource},
    readStudentManifest:{args:[validateActor],result:validateStudentManifest},
    readOverlay:{args:[validateActor,integer],result:validateOverlay},
    readHistory:{args:[validateActor,id,v=>integer(v,'version',1)],result:validateAuthorizedViewState}
  }),
  browser:Object.freeze({
    createWorkspaceStore:{args:[id,object],result:validateWorkspaceStore},
    createClassesAdapter:{args:[validateWorkspaceStore,object],result:validateClassesAdapter}
  })
});
// Opt-in runtime checking for development/doubles, without requiring a proxy
// in production. Awaiting a port preserves its async interface.
export function checkedProvider(provider,group){
  assertPorts(provider,group);
  return Object.fromEntries(Object.entries(PORT_VALIDATORS[group]).map(([name,schema])=>[name,async(...args)=>{
    if(args.length>schema.args.length)fail('Too many arguments to '+name);
    schema.args.forEach((check,i)=>check(args[i]));
    const result=await provider[name](...args);schema.result(result);return result;
  }]));
}
