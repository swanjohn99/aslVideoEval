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
  integer(v.ordinal,'ordinal');id(v.chunk_id);integer(v.raw_bytes,'raw bytes',1,MAX_RAW_CHUNK_BYTES);
  integer(v.gzip_bytes,'gzip bytes',1,MAX_GZIP_CHUNK_BYTES-1);digest(v.raw_sha256);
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
  array(v.pages,(p,i)=>{validatePageReference(p);if(p.ordinal!==i) fail('Unordered descriptor pages');},'pages',MAX_PAGE_REFERENCES);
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
    readHead:['actor'],readDocument:['actor','descriptor'],readSave:['actor','save_id'],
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
