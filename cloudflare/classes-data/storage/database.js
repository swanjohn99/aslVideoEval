import * as C from '../../../shared/classes-data/contracts.js';
import {verifyChunk,decodeDocument,splitDescriptor} from '../../../shared/classes-data/codec.js';

export const changed=()=>C.fail('State changed','STATE_CHANGED',{retryable:true});
export const forbidden=()=>C.fail('Content unavailable','FORBIDDEN');
export const teacher=a=>{C.validateActor(a);if(a.role!=='teacher')forbidden();return a.id;};
export const student=a=>{C.validateActor(a);if(a.role!=='student')forbidden();return a.id;};
export const admin=a=>{C.validateActor(a);if(a.role!=='fixture-admin'||!a.teacher_id)forbidden();return C.id(a.teacher_id);};
export const json=C.canonicalJson;
export const parse=JSON.parse;
export const same=(a,b)=>json(a)===json(b);
export const uid=()=>crypto.randomUUID();
export function database(env){
  if(!env?.CLASSES_DATA_DB?.prepare||!env.CLASSES_DATA_DB.batch)throw new Error('Missing isolated CLASSES_DATA_DB binding');
  const db=env.CLASSES_DATA_DB.withSession?.('first-primary')??env.CLASSES_DATA_DB;
  const sql=(q,...args)=>db.prepare(q).bind(...args);
  const one=(q,...args)=>sql(q,...args).first();
  const all=async(q,...args)=>(await sql(q,...args).all()).results;
  const run=(q,...args)=>sql(q,...args).run();
  const batch=statements=>{if(!statements.length||statements.length>50)throw new Error('Storage batch budget');return db.batch(statements);};
  return {sql,one,all,run,batch};
}
export function createDocumentStore(d){
  const {sql,one,all,run,batch}=d;
  const head=async t=>one('SELECT revision,generation_id,manifest_root_id,archive_catalog_revision,activity_epoch,policy_epoch FROM teacher_heads WHERE teacher_id=?',t);
  const clock=()=>one('SELECT now,clock_revision AS revision FROM experiment_clock');
  async function save(t,s,request=null){
    C.id(s);if(request!==null)C.digest(request);
    await run("INSERT INTO save_staging(teacher_id,save_id,request_hash,state,created_at,expires_at) SELECT ?,?,?,'staging',now,now+86400000 FROM experiment_clock WHERE writes_available=1 ON CONFLICT(teacher_id,save_id) DO NOTHING",t,s,request);
    if(request!==null)await run("UPDATE save_staging SET request_hash=? WHERE teacher_id=? AND save_id=? AND request_hash IS NULL AND state='staging'",request,t,s);
    const row=await one('SELECT * FROM save_staging WHERE teacher_id=? AND save_id=?',t,s);
    if(!row)C.fail('Writes unavailable','RETRYABLE',{retryable:true});
    if(request!==null&&row.request_hash!==request)C.fail('Save ID reused','SAVE_ID_REUSED');
    if(row.state==='abandoned')changed();
    return row;
  }
  async function stageChunk(a,s,chunk){
    const t=teacher(a);C.id(s);C.validateChunkUpload(chunk);
    const x=chunk.descriptor;
    if(x.chunk_id!==t+':'+x.raw_sha256)forbidden();
    await verifyChunk(x,chunk.gzip);
    await save(t,s);
    const token=uid();
    try{await batch([
      sql("INSERT INTO transition_guards SELECT ?,CASE WHEN EXISTS(SELECT 1 FROM save_staging WHERE teacher_id=? AND save_id=? AND state='staging') AND writes_available=1 THEN 1 ELSE 0 END,now FROM experiment_clock",token,t,s),
      sql('INSERT INTO chunks(teacher_id,chunk_id,gzip,raw_bytes,gzip_bytes,raw_sha256) VALUES(?,?,?,?,?,?) ON CONFLICT(teacher_id,chunk_id) DO NOTHING',t,x.chunk_id,chunk.gzip.buffer.slice(chunk.gzip.byteOffset,chunk.gzip.byteOffset+chunk.gzip.byteLength),x.raw_bytes,x.gzip_bytes,x.raw_sha256),
      sql('INSERT INTO staging_chunks VALUES(?,?,?) ON CONFLICT(teacher_id,save_id,chunk_id) DO NOTHING',t,s,x.chunk_id),
      sql('DELETE FROM transition_guards WHERE token=?',token)
    ]);}catch(e){if(/CHECK constraint|immutable/i.test(String(e)))changed();throw e;}
    const stored=await one('SELECT raw_bytes,gzip_bytes,raw_sha256 FROM chunks WHERE teacher_id=? AND chunk_id=?',t,x.chunk_id);
    if(stored.raw_bytes!==x.raw_bytes||stored.raw_sha256!==x.raw_sha256)C.fail('Chunk identity collision');
    return {...x,gzip_bytes:stored.gzip_bytes};
  }
  async function descriptor(t,doc){
    const row=await one('SELECT doc_id,kind,raw_bytes,raw_sha256 FROM documents WHERE teacher_id=? AND doc_id=?',t,doc);
    if(!row)forbidden();
    const chunks=[];
    for(let offset=0;;){
      const page=await all('SELECT m.ordinal,c.chunk_id,c.raw_bytes,c.gzip_bytes,c.raw_sha256 FROM document_chunks m JOIN chunks c USING(teacher_id,chunk_id) WHERE m.teacher_id=? AND m.doc_id=? AND m.ordinal>=? ORDER BY m.ordinal LIMIT 256',t,doc,offset);
      chunks.push(...page);if(page.length<256)break;offset=page.at(-1).ordinal+1;
    }
    return C.validateDocumentDescriptor({...row,chunks});
  }
  async function root(t,doc,generation,{persist=false}={}){
    const v=await splitDescriptor(await descriptor(t,doc),generation);
    if(persist){
      for(let i=0;i<v.pages.length;i+=40)await batch(v.pages.slice(i,i+40).map(p=>sql('INSERT INTO descriptor_pages VALUES(?,?,?,?,?,?) ON CONFLICT(teacher_id,doc_id,page_id) DO NOTHING',t,doc,p.ref.page_id,p.ref.ordinal,generation,json(p.page))));
    }
    return v.root;
  }
  async function authorized(a,doc){
    C.validateActor(a);C.id(doc);
    if(a.role==='teacher'){
      const row=await one("SELECT d.teacher_id,d.candidate_id AS generation_id FROM documents d JOIN generation_candidates g USING(teacher_id,candidate_id) WHERE d.teacher_id=? AND d.doc_id=? AND (g.state='committed' OR (d.kind='definition' AND EXISTS(SELECT 1 FROM assignment_versions v JOIN version_states vs ON vs.teacher_id=v.teacher_id AND vs.assignment_id=v.assignment_id AND vs.version=v.version AND vs.definition_revision=v.definition_revision JOIN class_states cs ON cs.teacher_id=vs.teacher_id AND cs.class_generation_id=vs.class_generation_id JOIN generation_candidates gc ON gc.teacher_id=cs.teacher_id AND gc.candidate_id=cs.candidate_id WHERE v.teacher_id=d.teacher_id AND v.document_id=d.doc_id AND gc.state='committed')))",a.id,doc);
      if(!row)forbidden();return row;
    }
    const s=student(a);
    const rows=await all("SELECT DISTINCT c.teacher_id,c.generation_id FROM active_classes c JOIN memberships m ON m.teacher_id=c.teacher_id AND m.class_id=c.class_id AND m.active=1 AND m.student_id=? JOIN projection_states p ON p.teacher_id=c.teacher_id AND p.class_generation_id=c.class_generation_id WHERE c.publication_state='published' AND p.document_id=? UNION SELECT DISTINCT h.teacher_id,d.candidate_id AS generation_id FROM personal_history h JOIN documents d ON d.teacher_id=h.teacher_id AND d.doc_id=h.document_id WHERE h.student_id=? AND h.document_id=? LIMIT 2",s,doc,s,doc);
    if(rows.length!==1)forbidden();return rows[0];
  }
  async function readDescriptor(a,doc){const scope=await authorized(a,doc);return descriptor(scope.teacher_id,doc);}
  async function readPage(a,doc,ref){
    C.validatePageReference(ref);const scope=await authorized(a,doc);
    const row=await one('SELECT p.page_json,p.generation_id,p.ordinal FROM descriptor_pages p JOIN generation_candidates g ON g.teacher_id=p.teacher_id AND g.candidate_id=p.generation_id WHERE p.teacher_id=? AND p.doc_id=? AND p.page_id=? AND g.state=\'committed\'',scope.teacher_id,doc,ref.page_id);
    if(!row||row.ordinal!==ref.ordinal||(a.role==='student'&&row.generation_id!==scope.generation_id))forbidden();
    const page=parse(row.page_json);
    if(await C.hashJson(C.logicalDescriptor(page))!==ref.raw_sha256)forbidden();
    await authorized(a,doc);return C.validateDescriptorPage(page);
  }
  async function readDocument(a,input){
    C.validateDocumentDescriptor(input);
    const scope=await authorized(a,input.doc_id),actual=await descriptor(scope.teacher_id,input.doc_id);
    if(!same(actual,input))C.fail('Descriptor mismatch');
    return decodeDocument(actual,async c=>{
      // Reauthorize on every chunk, not merely when creating the stream.
      const current=await authorized(a,input.doc_id);
      if(current.teacher_id!==scope.teacher_id||(a.role==='student'&&current.generation_id!==scope.generation_id))forbidden();
      const row=a.role==='teacher'
        ?await one('SELECT gzip FROM chunks WHERE teacher_id=? AND chunk_id=?',scope.teacher_id,c.chunk_id)
        :await one("SELECT ch.gzip FROM document_chunks dc JOIN chunks ch USING(teacher_id,chunk_id) WHERE dc.teacher_id=? AND dc.doc_id=? AND dc.ordinal=? AND (EXISTS(SELECT 1 FROM active_classes ac JOIN memberships m ON m.teacher_id=ac.teacher_id AND m.class_id=ac.class_id AND m.student_id=? AND m.active=1 JOIN projection_states p ON p.teacher_id=ac.teacher_id AND p.class_generation_id=ac.class_generation_id WHERE ac.teacher_id=dc.teacher_id AND ac.generation_id=? AND ac.publication_state='published' AND p.document_id=dc.doc_id) OR EXISTS(SELECT 1 FROM personal_history h WHERE h.teacher_id=dc.teacher_id AND h.student_id=? AND h.document_id=dc.doc_id))",scope.teacher_id,input.doc_id,c.ordinal,a.id,scope.generation_id,a.id);
      if(!row){if(a.role==='student')forbidden();C.fail('Missing chunk');}return new Uint8Array(row.gzip);
    });
  }
  async function readRoot(a,generation){
    const t=teacher(a);
    generation??=(await head(t))?.generation_id;
    if(!generation)forbidden();
    const row=await one("SELECT root_json FROM generation_candidates WHERE teacher_id=? AND candidate_id=? AND state='committed'",t,generation);
    if(!row?.root_json)forbidden();return C.validateRootDescriptor(parse(row.root_json));
  }
  return {head,clock,save,stageChunk,descriptor,root,readDescriptor,readPage,readDocument,readRoot,authorized};
}
