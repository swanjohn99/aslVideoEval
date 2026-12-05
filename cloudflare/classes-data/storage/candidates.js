import * as C from '../../../shared/classes-data/contracts.js';
import {compressChunk,StreamingSha256,decodeDocument} from '../../../shared/classes-data/codec.js';
import {validateClass,isPublished} from '../../../shared/classes-data/model.js';
import {teacher,changed,forbidden,json,parse,same,uid} from './database.js';

const enc=new TextEncoder();
const pick=(o,keys)=>Object.fromEntries(keys.filter(k=>Object.hasOwn(o,k)).map(k=>[k,o[k]]));
const schedule=['id','title','publication_state','starts_at','ends_at'];
function publicDescription(node){
  if(!node||typeof node!=='object'||Array.isArray(node)||!['doc','paragraph','text','heading','bulletList','orderedList','listItem','hardBreak','blockquote'].includes(node.type))return null;
  return {type:node.type,...(node.type==='text'&&typeof node.text==='string'?{text:node.text}:{}),...(Array.isArray(node.content)?{content:node.content.map(publicDescription).filter(Boolean)}:{})};
}
// PR 4 can supply the full public projection policy. This safe baseline never
// copies opaque assignment metadata, quiz answers, rosters or private assets.
const publicItem=i=>({...pick(i,[...schedule,'type','version','group_id','predecessor_id','definition_revision','due_at','grace_days','closes_at','close_origin','response_type']),description:publicDescription(i.description),asset_id:null});
function objectParts(o,child){
  const keys=Object.keys(o).sort(),before=keys.filter(k=>k<child),after=keys.filter(k=>k>child);
  const pairs=ks=>ks.map(k=>JSON.stringify(k)+':'+json(o[k])).join(',');
  return ['{'+(before.length?pairs(before)+',':'')+JSON.stringify(child)+':[',
    ']'+(after.length?','+pairs(after):'')+'}'];
}
export function createCandidateStore(d,docs){
  const {sql,one,all,run,batch}=d;
  // Compression buffer is bounded. The only accumulated data is descriptor
  // metadata; gzip payloads are immediately placed in isolated D1.
  async function writer(a,s,g,doc,kind){
    const t=teacher(a),hash=new StreamingSha256(),buf=new Uint8Array(C.MAX_RAW_CHUNK_BYTES);
    let size=0,used=0,ordinal=0;
    await run('INSERT INTO documents(teacher_id,doc_id,candidate_id,kind,raw_sha256,raw_bytes) VALUES(?,?,?,?,?,0)',t,doc,g,kind,'0'.repeat(64));
    async function flush(){
      if(!used)return;
      const bytes=buf.subarray(0,used),raw_sha256=await C.sha256(bytes),gzip=await compressChunk(bytes);
      const descriptor={ordinal,chunk_id:t+':'+raw_sha256,raw_bytes:used,gzip_bytes:gzip.length,raw_sha256};
      await docs.stageChunk(a,s,{descriptor,gzip});
      await run('INSERT INTO document_chunks VALUES(?,?,?,?)',t,doc,ordinal++,descriptor.chunk_id);
      used=0;
    }
    return {
      async write(text){
        const bytes=typeof text==='string'?enc.encode(text):text;
        hash.update(bytes);size+=bytes.length;C.integer(size);
        for(let p=0;p<bytes.length;){const n=Math.min(buf.length-used,bytes.length-p);buf.set(bytes.subarray(p,p+n),used);used+=n;p+=n;if(used===buf.length)await flush();}
      },
      async close(){
        await flush();const digest=hash.hex();
        await run('UPDATE documents SET raw_sha256=?,raw_bytes=? WHERE teacher_id=? AND doc_id=?',digest,size,t,doc);
        const root=await docs.root(t,doc,g,{persist:true});
        await run('UPDATE documents SET chunk_manifest_root=? WHERE teacher_id=? AND doc_id=?',root.pages[0]?.page_id??null,t,doc);
        return root;
      }
    };
  }
  async function writeValue(a,s,g,doc,kind,value){const w=await writer(a,s,g,doc,kind);await w.write(json(value));return w.close();}
  async function stageClass(a,s,g,entry,ordinal,seen,base){
    const t=teacher(a);C.keys(entry,['scope','records']);C.oneOf(entry.scope,['working','archived']);C.validateRecordSource(entry.records);
    let course,unit,raw,view,courseTail,unitTail,viewCourseTail,viewUnitTail,unitCount=0,itemCount=0,viewUnits=0,viewItems=0,visibleUnit=false;
    const policy=new StreamingSha256();const addPolicy=x=>policy.update(enc.encode(json(x)+'\n'));
    let cg,doc,viewDoc,previous;
    for await(const record of validateClass(entry.records,{seen})){
      const v=record.value;
      if(record.kind==='class'){
        course=v;cg=uid();doc=cg+':class';viewDoc=cg+':view';
        previous=await one('SELECT c.*,i.policy_revision AS membership_revision FROM generation_classes m JOIN class_states c USING(teacher_id,class_generation_id) JOIN class_index i ON i.teacher_id=c.teacher_id AND i.class_id=c.class_id WHERE m.teacher_id=? AND m.generation_id=? AND m.class_id=?',t,base?.generation_id??'',v.id);
        await run('INSERT INTO class_index(teacher_id,class_id) VALUES(?,?) ON CONFLICT(teacher_id,class_id) DO NOTHING',t,v.id);
        raw=await writer(a,s,g,doc,entry.scope==='working'?'working-class':'archived-class');
        await run('INSERT INTO class_states(teacher_id,class_generation_id,candidate_id,class_id,class_revision,starts_at,ends_at,publication_state,archive_partition,document_id,policy_hash,policy_generation_revision) VALUES(?,?,?,?,?,?,?,?,?,?,?,0)',t,cg,g,v.id,v.revision,v.starts_at,v.ends_at,v.publication_state,entry.scope,doc,'pending');
        const [start,end]=objectParts(v,'units');courseTail=end;await raw.write(start);
        if(isPublished(v)){view=await writer(a,s,g,viewDoc,'class-view');const [vs,ve]=objectParts(pick(v,[...schedule,'revision','timezone','deadline_time']),'units');viewCourseTail=ve;await view.write(vs);}
        addPolicy(pick(v,['id','publication_state','starts_at','ends_at']));
      }else if(record.kind==='unit'){
        if(unit){await raw.write(unitTail);if(visibleUnit)await view.write(viewUnitTail);}
        unit=v;itemCount=0;viewItems=0;visibleUnit=!!view&&isPublished(v);
        const [start,end]=objectParts(v,'items');unitTail=end;
        await raw.write((unitCount++?',':'')+start);
        if(visibleUnit){const [vs,ve]=objectParts(pick(v,schedule),'items');viewUnitTail=ve;await view.write((viewUnits++?',':'')+vs);}
        addPolicy(pick(v,['id','publication_state','starts_at','ends_at']));
      }else{
        await raw.write((itemCount++?',':'')+json(v));
        if(visibleUnit&&isPublished(v))await view.write((viewItems++?',':'')+json(publicItem(v)));
        if(v.type!=='assignment'){addPolicy(pick(v,['id','publication_state','starts_at','ends_at']));continue;}
        const effective={state:isPublished(course,unit,v)?'published':'draft',starts_at:Math.max(course.starts_at??0,unit.starts_at??0,v.starts_at??0),closes_at:v.closes_at};
        addPolicy({id:v.id,version:v.version,definition_revision:v.definition_revision,...effective,roster:[...v.submission_student_ids].sort()});
        const accepted=await one('SELECT 1 AS found FROM activity WHERE teacher_id=? AND class_id=? AND assignment_id=? AND version=? AND definition_revision<>? LIMIT 1',t,course.id,v.id,v.version,v.definition_revision);
        if(accepted)C.fail('Accepted definition cannot be changed in place','PROTECTED_DELETION',{entity_ids:[v.id]});
        const old=await one('SELECT class_id,group_id,document_id FROM assignment_versions WHERE teacher_id=? AND assignment_id=? AND version=? AND definition_revision=?',t,v.id,v.version,v.definition_revision);
        if(old&&(old.class_id!==course.id||old.group_id!==v.group_id))C.fail('Assignment definition identity reused');
        if(!old){
          const def=uid()+':definition';
          // The first accepted definition document is immutable and private.
          await writeValue(a,s,g,def,'definition',v);
          await run('INSERT INTO assignment_versions VALUES(?,?,?,?,?,?,?) ON CONFLICT(teacher_id,assignment_id,version,definition_revision) DO NOTHING',t,v.id,v.version,v.definition_revision,course.id,v.group_id,def);
        }else{
          // An abandoned candidate may have prepared this immutable definition.
          // Retain its bytes and publish a descriptor page under this candidate.
          await docs.root(t,old.document_id,g,{persist:true});
        }
        const stable=await one('SELECT class_id,group_id FROM assignment_versions WHERE teacher_id=? AND assignment_id=? AND version=? AND definition_revision=?',t,v.id,v.version,v.definition_revision);
        if(stable.class_id!==course.id||stable.group_id!==v.group_id)C.fail('Assignment definition identity reused');
        await run('INSERT INTO version_states VALUES(?,?,?,?,?,?,?,?,?)',t,cg,course.id,v.id,v.version,v.definition_revision,effective.state,effective.starts_at,effective.closes_at);
        for(let i=0;i<v.submission_student_ids.length;i+=40)await batch(v.submission_student_ids.slice(i,i+40).map(student=>sql('INSERT INTO version_rosters VALUES(?,?,?,?,?,1,0)',t,cg,v.id,v.version,student)));
      }
    }
    if(unit){await raw.write(unitTail);if(visibleUnit)await view.write(viewUnitTail);}
    await raw.write(courseTail);const root=await raw.close();
    if(view){await view.write(viewCourseTail);await view.close();await run('INSERT INTO projection_states VALUES(?,?,?,?,?)',t,cg,course.revision,course.revision,viewDoc);}
    const policyHash=policy.hex();
    const policyRevision=previous?.policy_hash===policyHash?previous.policy_generation_revision:(base?.revision??0)+1;
    await run('UPDATE class_states SET policy_hash=?,policy_generation_revision=? WHERE teacher_id=? AND class_generation_id=?',policyHash,policyRevision,t,cg);
    const idx=await one('SELECT policy_revision FROM class_index WHERE teacher_id=? AND class_id=?',t,course.id);
    await run('UPDATE version_rosters SET policy_revision=? WHERE teacher_id=? AND class_generation_id=?',policyRevision+idx.policy_revision,t,cg);
    let selected=cg;
    if(previous&&previous.archive_partition===entry.scope&&previous.policy_hash===policyHash){
      const old=await one('SELECT raw_sha256 FROM documents WHERE teacher_id=? AND doc_id=?',t,previous.document_id);
      if(old.raw_sha256===root.raw_sha256){
        selected=previous.class_generation_id;
        // Build new generation descriptor pages for reused immutable documents.
        await docs.root(t,previous.document_id,g,{persist:true});
        const p=await one('SELECT document_id FROM projection_states WHERE teacher_id=? AND class_generation_id=?',t,selected);
        if(p)await docs.root(t,p.document_id,g,{persist:true});
      }
    }
    await run('INSERT INTO generation_classes VALUES(?,?,?,?,?)',t,g,course.id,selected,ordinal);
    if(entry.scope==='archived'){
      const n=await one('SELECT COUNT(*) AS n FROM archive_records WHERE teacher_id=? AND generation_id=?',t,g);
      await run('INSERT INTO archive_records VALUES(?,?,?,?)',t,g,n.n,json(pick(course,['id','title','starts_at','ends_at','tags','favorite','publication_state','revision'])));
    }
  }
  // A linked chain of semantic pages keeps the root small independently of
  // the number of classes. Descriptor pages are a separate transport layer.
  async function manifestPages(a,s,g,count,kind){
    const t=teacher(a);let next=null;
    for(let offset=Math.floor((count-1)/256)*256;offset>=0;offset-=256){
      let records;
      if(kind==='catalog'){
        const rows=await all('SELECT record_json FROM archive_records WHERE teacher_id=? AND generation_id=? AND ordinal>=? ORDER BY ordinal LIMIT 256',t,g,offset);
        records=rows.map(x=>parse(x.record_json));
      }else{
        const rows=await all('SELECT c.class_id,c.class_generation_id,c.document_id,c.archive_partition FROM generation_classes m JOIN class_states c USING(teacher_id,class_generation_id) WHERE m.teacher_id=? AND m.generation_id=? AND m.ordinal>=? ORDER BY m.ordinal LIMIT 256',t,g,offset);
        records=[];
        for(const c of rows)records.push({class_id:c.class_id,class_generation_id:c.class_generation_id,scope:c.archive_partition,descriptor:await docs.root(t,c.document_id,g)});
      }
      next=await writeValue(a,s,g,g+':'+kind+':'+offset,kind,{records,next});
    }
    return next;
  }
  async function stageCandidate(a,s,records){
    const t=teacher(a);C.validateCandidateRecords(records);await C.verifyCommitRequest(records.request);
    if(records.request.save_id!==s)C.fail('Save ID mismatch');
    if(records.workspace.teacher_id!==t)forbidden();
    const f=records.fences,base=await docs.head(t),clock=await docs.clock();
    if((records.request.reviewed_revision??records.request.base_revision)!==f.revision||records.workspace.revision<f.revision||records.workspace.revision>f.revision+1)C.fail('Invalid candidate revision');
    const existing=await docs.save(t,s,records.request.request_hash);
    if(existing.state==='committed'){const receipt=await one('SELECT generation_id FROM save_receipts WHERE teacher_id=? AND save_id=?',t,s);return receipt.generation_id;}
    if((base?.revision??0)!==f.revision||(base?.activity_epoch??0)!==f.activity_epoch||(base?.policy_epoch??0)!==f.policy_epoch||clock.revision!==f.clock_revision)changed();
    const g=uid();
    await run("INSERT INTO generation_candidates(teacher_id,candidate_id,save_id,request_hash,state,revision,archive_catalog_revision,expected_revision,expected_activity,expected_policy,clock_revision,action_time,valid_from,valid_until) VALUES(?,?,?,?,'staging',?,?,?,?,?,?,?,?,?)",t,g,s,records.request.request_hash,records.workspace.revision,records.workspace.archive_catalog_revision,f.revision,f.activity_epoch,f.policy_epoch,f.clock_revision,clock.now,f.valid_from??null,f.valid_until??null);
    let count=0;const seen=new Set();
    for await(const entry of records.classes)await stageClass(a,s,g,entry,count++,seen,base);
    const archive=await one('SELECT COUNT(*) AS n FROM archive_records WHERE teacher_id=? AND generation_id=?',t,g);
    const catalogPage=await manifestPages(a,s,g,archive.n,'catalog');
    const catalog=await writeValue(a,s,g,g+':catalog','catalog',{count:archive.n,first:catalogPage});
    const first=await manifestPages(a,s,g,count,'manifest');
    const root=await writeValue(a,s,g,g+':manifest','manifest',{...records.workspace,class_count:count,first,catalog});
    const n=await one('SELECT COUNT(*) AS n FROM documents WHERE teacher_id=? AND candidate_id=?',t,g);
    const diff=await one('SELECT EXISTS(SELECT 1 FROM generation_classes n JOIN class_states nc USING(teacher_id,class_generation_id) LEFT JOIN generation_classes o ON o.teacher_id=n.teacher_id AND o.generation_id=? AND o.class_id=n.class_id LEFT JOIN class_states oc ON oc.teacher_id=o.teacher_id AND oc.class_generation_id=o.class_generation_id WHERE n.teacher_id=? AND n.generation_id=? AND (oc.class_id IS NULL OR oc.policy_hash<>nc.policy_hash)) OR EXISTS(SELECT 1 FROM generation_classes o WHERE o.teacher_id=? AND o.generation_id=? AND NOT EXISTS(SELECT 1 FROM generation_classes n WHERE n.teacher_id=o.teacher_id AND n.generation_id=? AND n.class_id=o.class_id)) AS changed',base?.generation_id??'',t,g,t,base?.generation_id??'',g);
    await run('UPDATE generation_candidates SET manifest_root_id=?,manifest_hash=?,root_json=?,document_count=?,class_count=?,policy_changed=? WHERE teacher_id=? AND candidate_id=? AND state=\'staging\'',root.doc_id,root.raw_sha256,json(root),n.n,count,diff.changed,t,g);
    return g;
  }
  const get=(t,g)=>one('SELECT * FROM generation_candidates WHERE teacher_id=? AND candidate_id=?',t,g);
  function fences(c){return {revision:c.expected_revision,activity_epoch:c.expected_activity,policy_epoch:c.expected_policy,clock_revision:c.clock_revision,...(c.valid_from===null?{}:{valid_from:c.valid_from}),...(c.valid_until===null?{}:{valid_until:c.valid_until})};}
  async function readCandidate(a,g){const c=await get(teacher(a),g);if(!c?.root_json)forbidden();return {root:parse(c.root_json),document_count:c.document_count};}
  async function sealCandidate(a,g,expected){
    const t=teacher(a);C.validateSealExpectation(expected);
    const c=await get(t,g);if(!c||c.state!=='staging'||!c.root_json)changed();
    const f=fences(c);const normalize=x=>({...x,valid_from:x.valid_from??null,valid_until:x.valid_until??null});
    if(!same(normalize(f),normalize(expected.fences))||c.manifest_hash!==expected.root_hash||c.document_count!==expected.document_count)C.fail('Candidate seal mismatch');
    // Exhaust all stored document streams before sealing; trust no advertised
    // hash. Keyset pagination keeps the scan bounded.
    let last='',count=0;
    for(;;){
      const rows=await all('SELECT doc_id FROM documents WHERE teacher_id=? AND candidate_id=? AND doc_id>? ORDER BY doc_id LIMIT 64',t,g,last);
      for(const row of rows){
        const descriptor=await docs.descriptor(t,row.doc_id);
        for await(const bytes of decodeDocument(descriptor,async ch=>new Uint8Array((await one('SELECT gzip FROM chunks WHERE teacher_id=? AND chunk_id=?',t,ch.chunk_id)).gzip))){void bytes;}
        last=row.doc_id;count++;
      }
      if(rows.length<64)break;
    }
    if(count!==c.document_count)C.fail('Document count mismatch');
    const n=await one('SELECT COUNT(*) AS n,COALESCE(MAX(ordinal),-1) AS last FROM generation_classes WHERE teacher_id=? AND generation_id=?',t,g);
    if(n.n!==c.class_count||n.last!==n.n-1)C.fail('Generation map incomplete');
    if(c.revision===c.expected_revision){
      const h=await docs.head(t);
      if(!h||h.archive_catalog_revision!==c.archive_catalog_revision)C.fail('Invalid no-op');
      const delta=await one('SELECT EXISTS(SELECT 1 FROM generation_classes n LEFT JOIN generation_classes o ON o.teacher_id=n.teacher_id AND o.generation_id=? AND o.class_id=n.class_id WHERE n.teacher_id=? AND n.generation_id=? AND (o.class_id IS NULL OR o.class_generation_id<>n.class_generation_id OR o.ordinal<>n.ordinal)) OR (SELECT COUNT(*) FROM generation_classes WHERE teacher_id=? AND generation_id=?)<>? AS different',h.generation_id,t,g,t,h.generation_id,c.class_count);
      if(delta.different)C.fail('Changed candidate cannot retain revision');
    }
    const result=await run("UPDATE generation_candidates SET state='sealed' WHERE teacher_id=? AND candidate_id=? AND state='staging' AND document_count=? AND class_count=? AND EXISTS(SELECT 1 FROM save_staging WHERE teacher_id=? AND save_id=? AND state='staging' AND request_hash=?)",t,g,count,n.n,t,c.save_id,c.request_hash);
    if(result.meta.changes!==1)changed();
    return {candidate_id:g,root:parse(c.root_json),fences:expected.fences};
  }
  // Trusted planner helper: stage large reconciliation results before sealing.
  // Each page is limited to 256 result records, with a linked root.
  async function stageReconciliations(a,g,source){
    const t=teacher(a),c=await get(t,g);
    if(!c||c.state!=='staging'||!c.root_json)changed();
    C.validateRecordSource(source);
    const pageIds=[];let page=[],count=0;
    async function flush(){
      if(!page.length)return;
      const descriptor=await writeValue(a,c.save_id,g,g+':reconciliation:'+pageIds.length,'reconciliations',page);
      pageIds.push(descriptor);page=[];
    }
    for await(const record of source){C.validateReconciliations([record]);page.push(record);count++;if(page.length===256)await flush();}
    await flush();
    let next=null;
    for(let offset=Math.floor((pageIds.length-1)/256)*256;offset>=0;offset-=256)
      next=await writeValue(a,c.save_id,g,g+':reconciliation-index:'+offset,'reconciliations',{pages:pageIds.slice(offset,offset+256),next});
    const root=await writeValue(a,c.save_id,g,g+':reconciliation-root','reconciliations',{count,first:next});
    const n=await one('SELECT COUNT(*) AS n FROM documents WHERE teacher_id=? AND candidate_id=?',t,g);
    await run("UPDATE generation_candidates SET document_count=? WHERE teacher_id=? AND candidate_id=? AND state='staging'",n.n,t,g);
    return {result_descriptor:root};
  }
  return {stageCandidate,sealCandidate,readCandidate,stageReconciliations,get,fences};
}
