import {fail,id,integer,validateActor,validateStudentManifest,validateOverlay,validateAuthorizedViewState,
  validateRootDescriptor,validateCatalogPage,validateCatalogContinuation,validatePageReference,validateDocumentDescriptor,validateDescriptorPage} from '../../../shared/classes-data/contracts.js';
import {buildClassView} from './projection.js';

const forbidden=()=>fail('Content unavailable','FORBIDDEN');
const changed=()=>fail('Access changed; refresh the manifest','STATE_CHANGED',{retryable:true});
const student=a=>{validateActor(a);if(a.role!=='student')forbidden();};
const etag=d=>'"'+d.raw_sha256+'"';
function classState(value,classId) {
  validateAuthorizedViewState(value);
  if(value.class_id!==classId||value.membership!==true||value.publication_state!=='published') forbidden();
  return value;
}

// readStudentSnapshot(actor) is an injected primary-consistent indexed read:
// {manifest, overlay, boundaries?, preferences?}. It must read membership,
// committed heads, rosters, activity and clock in one consistent snapshot.
// The merged v1 storage registry lacks a student-wide enumeration port; the
// integration owner must supply this adapter (not a scan of teacher documents).
export function createViews({storage,readStudentSnapshot}) {
  if(!storage||typeof readStudentSnapshot!=='function') throw new TypeError('Storage and indexed student snapshot are required');
  async function snapshot(actor) {
    student(actor);
    const value=await readStudentSnapshot(actor);
    const manifest=validateStudentManifest(value.manifest);
    const overlay=validateOverlay(value.overlay);
    if(manifest.access_revision!==overlay.access_revision||manifest.overlay_revision!==overlay.overlay_revision) changed();
    if(overlay.events.some(e=>e.student_id!==actor.id)) forbidden();
    const classes=new Set(manifest.classes.map(c=>c.class_id));
    if(overlay.eligibility.some(e=>!classes.has(e.class_id))) forbidden();
    return {...value,manifest,overlay};
  }
  async function readStudentManifest(actor) {return (await snapshot(actor)).manifest;}
  async function readOverlay(actor,access_revision) {
    integer(access_revision);
    const {overlay}=await snapshot(actor);
    if(overlay.access_revision!==access_revision) changed();
    return overlay;
  }
  async function readHistory(actor,assignment_id,version) {
    student(actor);id(assignment_id);integer(version,'version',1);
    const state=validateAuthorizedViewState(await storage.readAuthorizedViewState(actor,{assignment_id,version}));
    if(!state.history?.length||state.history.some(h=>h.assignment_id!==assignment_id||h.version!==version)) forbidden();
    return state;
  }
  async function readClass(actor,classId,{ifNoneMatch}={}) {
    student(actor);id(classId);
    const current=classState(await storage.readAuthorizedViewState(actor,{class_id:classId}),classId);
    // A conditional response is an authorization decision, not a cache bypass.
    return {status:ifNoneMatch===etag(current.descriptor)?304:200,etag:etag(current.descriptor),
      descriptor:current.descriptor,access_revision:current.access_revision};
  }
  async function authorizeClassDocument(actor,classId,pinned) {
    student(actor);id(classId);validateRootDescriptor(pinned);
    const current=classState(await storage.readAuthorizedViewState(actor,{class_id:classId}),classId);
    // Even an enrolled student must not read a formerly active projection.
    // A reused immutable document may be selected by a later generation.
    if(pinned.kind!=='class-view'||pinned.doc_id!==current.descriptor.doc_id||
       pinned.raw_sha256!==current.descriptor.raw_sha256||pinned.raw_bytes!==current.descriptor.raw_bytes) forbidden();
    return current.descriptor;
  }
  async function readClassDescriptor(actor,classId,pinned) {
    const current=await authorizeClassDocument(actor,classId,pinned);
    const descriptor=validateDocumentDescriptor(await storage.readDescriptor(actor,current.doc_id));
    if(descriptor.doc_id!==current.doc_id||descriptor.kind!=='class-view'||descriptor.raw_sha256!==current.raw_sha256||descriptor.raw_bytes!==current.raw_bytes) forbidden();
    await authorizeClassDocument(actor,classId,pinned);
    return descriptor;
  }
  async function readClassPage(actor,classId,pinned,page) {
    validatePageReference(page);
    const current=await authorizeClassDocument(actor,classId,pinned);
    const result=validateDescriptorPage(await storage.readPage(actor,current.doc_id,page));
    if(result.doc_id!==current.doc_id||result.raw_sha256!==current.raw_sha256||result.generation_id!==current.generation_id) forbidden();
    await authorizeClassDocument(actor,classId,pinned);
    return result;
  }
  async function* readClassBytes(actor,classId,pinned) {
    const descriptor=await readClassDescriptor(actor,classId,pinned);
    for await(const bytes of await storage.readDocument(actor,descriptor)) {
      await authorizeClassDocument(actor,classId,pinned);
      yield bytes;
    }
    await authorizeClassDocument(actor,classId,pinned);
  }
  // Route layer must additionally call storage's authorized compressed chunk
  // reader (not a raw blob lookup) for each actual HTTP chunk response.
  async function readArchiveCatalog(actor,generationId,continuation=null) {
    validateActor(actor);id(generationId);
    if(!['teacher','student'].includes(actor.role))forbidden();
    if(continuation) {
      validateCatalogContinuation(continuation);
      if(continuation.generation_id!==generationId)changed();
    }
    const page=validateCatalogPage(await storage.readArchiveCatalog(actor,generationId,continuation));
    if(page.next&&(page.next.generation_id!==generationId||
      (continuation&&(page.next.access_revision!==continuation.access_revision||page.next.raw_sha256!==continuation.raw_sha256||page.next.offset<=continuation.offset))))changed();
    return page;
  }
  // The wire DTO is strict v1; expose boundary/preference metadata separately
  // until the shared contract amendment is agreed.
  async function readStudentContext(actor) {
    const {manifest,boundaries,preferences}=await snapshot(actor);
    return {access_revision:manifest.access_revision,overlay_revision:manifest.overlay_revision,
      server_time:manifest.server_time,boundaries:boundaries??[],preferences:preferences??null};
  }
  return {buildClassView,readStudentManifest,readOverlay,readHistory,readClass,authorizeClassDocument,
    readClassDescriptor,readClassPage,readClassBytes,readArchiveCatalog,readStudentContext};
}
