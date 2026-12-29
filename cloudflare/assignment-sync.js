import {isLinkedAssignment,preservedAssignment} from '../shared/classes-data/library-model.js';
import {hasClassEnded,isInactiveClass,projectStudentClass} from '../shared/classes-data/class-projection.js';
import {canonicalJson} from '../shared/classes-data/contracts.js';
import {validateSingleClass,protectedAssignmentSnapshot} from '../shared/classes-data/model.js';
import {isAssignmentOpenForSplit,partitionAssignmentAudience} from '../shared/classes-data/assignment-split-policy.js';

const invalid=()=>Object.assign(Error('Invalid assignment synchronization.'),{status:400,code:'INVALID_DOCUMENT'});
const valid=id=>typeof id==='string'&&id.length>0&&id.length<=128;
const same=(a,b)=>canonicalJson(a)===canonicalJson(b);
const distinct=ids=>Array.isArray(ids)&&ids.every(valid)&&new Set(ids).size===ids.length;

// Both the preflight and the conditional write evaluate the same sets.
// Work is deliberately independent of current class membership.
const sets=`
  scope AS (SELECT ? AS cid),
  targets AS (SELECT value AS op,json_extract(value,'$.id') AS id FROM json_each(?)),
  work AS (
    SELECT assignment_id AS id,student_id AS uid FROM assignment_response_blobs
    WHERE class_id=(SELECT cid FROM scope) AND assignment_id IN (SELECT id FROM targets)
    UNION
    SELECT lesson_id,student_id FROM lesson_student_comment_blobs
    WHERE class_id=(SELECT cid FROM scope) AND lesson_id IN (SELECT id FROM targets)
  ),
  eligible AS (
    SELECT t.id,m.user_id AS uid FROM targets t JOIN class_blob_memberships m ON m.class_id=(SELECT cid FROM scope)
    WHERE NOT EXISTS(SELECT 1 FROM class_blob_assignment_restrictions r WHERE r.class_id=m.class_id AND r.assignment_id=t.id)
       OR EXISTS(SELECT 1 FROM class_blob_assignment_grants g WHERE g.class_id=m.class_id AND g.assignment_id=t.id AND g.user_id=m.user_id)
  ),
  participating AS (SELECT id,uid FROM eligible INTERSECT SELECT id,uid FROM work)`;

export async function loadParticipation(db,owner,classId,ids){
  if(!distinct(ids)||!ids.length||ids.length>500)throw invalid();
  const {results}=await db.prepare(`WITH ${sets},
    submitted_work AS (
      SELECT assignment_id AS id,student_id AS uid FROM assignment_response_blobs
      WHERE class_id=(SELECT cid FROM scope) AND assignment_id IN (SELECT id FROM targets) AND submitted_at IS NOT NULL
    ),
    submitted_eligible AS (SELECT id,uid FROM eligible INTERSECT SELECT id,uid FROM submitted_work)
    SELECT t.id,EXISTS(SELECT 1 FROM work WHERE id=t.id) AS retained,
      EXISTS(SELECT 1 FROM class_blob_assignment_restrictions r WHERE r.class_id=(SELECT cid FROM scope) AND r.assignment_id=t.id) AS restricted,
      (SELECT json_group_array(uid) FROM eligible WHERE id=t.id) AS authorized,
      (SELECT json_group_array(uid) FROM participating WHERE id=t.id) AS started,
      (SELECT json_group_array(uid) FROM submitted_eligible WHERE id=t.id) AS submitted
    FROM targets t WHERE EXISTS(SELECT 1 FROM class_blobs WHERE class_id=? AND teacher_id=? AND marked_for_deletion=0)
  `).bind(classId,JSON.stringify(ids.map(id=>({id}))),classId,owner).all();
  return results.map(row=>({
    ...row,
    retained:Boolean(row.retained),
    restricted:Boolean(row.restricted),
    authorized:JSON.parse(row.authorized),
    started:JSON.parse(row.started),
    submitted:JSON.parse(row.submitted)
  }));
}

function differs(table,key){
  const actual='SELECT uid FROM '+table+' WHERE id=t.id';
  const expected="SELECT value FROM json_each(t.op,'$."+key+"')";
  return `EXISTS(${actual} EXCEPT ${expected}) OR EXISTS(${expected} EXCEPT ${actual})`;
}

export const syncGuard=` AND active=1 AND NOT EXISTS (
  WITH ${sets}
  SELECT 1 FROM targets t WHERE CASE json_extract(t.op,'$.type')
    WHEN 'in_place_protected' THEN EXISTS(SELECT 1 FROM work WHERE id=t.id)
    ELSE NOT EXISTS(SELECT 1 FROM work WHERE id=t.id)
      OR ${differs('eligible','authorized')} OR ${differs('participating','started')}
  END)`;

function validateSplitAudience(authorized,started){
  if(!distinct(authorized)||!distinct(started)||!started.every(uid=>authorized.includes(uid)))throw invalid();
  return partitionAssignmentAudience({authorized,started});
}

function validateLibrarySplitOp({op,before,a,b,prev,next,assigned,now}){
  if(!isLinkedAssignment(a.item))throw invalid();
  const {authorized,started,newId}=op;
  const partition=validateSplitAudience(authorized,started);
  if(!same(b.item,preservedAssignment(a.item,Boolean(newId))))throw invalid();
  const open=isAssignmentOpenForSplit(before,a.unit,a.item,now);
  if((partition.notStartedIds.length>0&&open)!==(newId!==null))
    throw Object.assign(Error('Assignment availability changed.'),{code:'SPLIT_CONFLICT',status:409});
  const opGrants=[{id:op.id,users:partition.startedIds}];
  if(newId!==null){
    const sibling=next.get(newId);
    if(!valid(newId)||prev.has(newId)||assigned.has(newId)||!sibling||sibling.unit.id!==a.unit.id)throw invalid();
    const item=sibling.item;
    if(!isLinkedAssignment(item)||item.group_id!==newId||item.predecessor_id!==null||item.version!==1||
      protectedAssignmentSnapshot(item)===protectedAssignmentSnapshot(a.item))throw invalid();
    for(const key of ['publication_state','starts_at','ends_at','grace_days','closes_at','close_origin','response_mode_override','template_slot_id','library_id','source_chain']){
      if(!same(item[key]??null,a.item[key]??null))throw invalid();
    }
    assigned.add(newId);
    opGrants.push({id:newId,users:partition.notStartedIds});
  }
  return opGrants;
}

function validateDirectSplitOp({op,before,a,b,prev,next,assigned,now}){
  if(isLinkedAssignment(a.item))throw invalid();
  const {authorized,started,newId}=op;
  const partition=validateSplitAudience(authorized,started);
  if(!same(b.item,a.item))throw invalid();
  const open=isAssignmentOpenForSplit(before,a.unit,a.item,now);
  if(!open||partition.notStartedIds.length===0){
    throw Object.assign(Error('Assignment availability or student participation changed.'),{code:'SPLIT_CONFLICT',status:409});
  }
  const sibling=next.get(newId);
  if(!valid(newId)||prev.has(newId)||assigned.has(newId)||!sibling||sibling.unit.id!==a.unit.id)throw invalid();
  const item=sibling.item;
  const expectedVersion=Math.max(1,Number(a.item.version)||1)+1;
  const expectedGroup=a.item.group_id||a.item.id;
  if(isLinkedAssignment(item)||item.publication_state!=='draft'||
     item.group_id!==expectedGroup||item.predecessor_id!==a.item.id||item.version!==expectedVersion||
     item.closes_at!=null||item.close_origin!=null||
     protectedAssignmentSnapshot(item)===protectedAssignmentSnapshot(a.item))throw invalid();
  assigned.add(newId);
  return [
    {id:op.id,users:partition.startedIds},
    {id:newId,users:partition.notStartedIds}
  ];
}

export async function validateSync(before,after,student,ops,now){
  if(!before||!Array.isArray(ops)||!ops.length||ops.length>500||!distinct(ops.map(op=>op?.id)))throw invalid();
  const hasDirectOp=ops.some(op=>op?.type==='direct_split');
  const hasLibraryOp=ops.some(op=>op?.type==='split');
  if(hasLibraryOp&&(hasClassEnded(before,now)||hasClassEnded(after,now)))throw invalid();
  if(hasDirectOp&&(before.archived_at||after.archived_at||isInactiveClass(before,now)||isInactiveClass(after,now)))throw invalid();
  if(!hasDirectOp&&!hasLibraryOp&&(hasClassEnded(before,now)||hasClassEnded(after,now)))throw invalid();
  try{await validateSingleClass(structuredClone(after));}catch{throw invalid();}
  if(!same(projectStudentClass(after),student))throw invalid();
  const index=c=>new Map(c.units.flatMap(unit=>unit.items.map(item=>[item.id,{item,unit}])));
  const prev=index(before),next=index(after),assigned=new Set(),grants=[];
  for(const op of ops){
    const a=prev.get(op.id),b=next.get(op.id);
    if(!a||!b||a.unit.id!==b.unit.id)throw invalid();
    if(op.type==='in_place_protected'){
      if(!isLinkedAssignment(a.item)||!isLinkedAssignment(b.item))throw invalid();
      continue;
    }
    if(op.type==='split'){
      grants.push(...validateLibrarySplitOp({op,before,a,b,prev,next,assigned,now}));
      continue;
    }
    if(op.type==='direct_split'){
      grants.push(...validateDirectSplitOp({op,before,a,b,prev,next,assigned,now}));
      continue;
    }
    throw invalid();
  }
  return grants;
}

export function accessStatements(db,grants,classId,teacherId,revision,saveId,now){
  if(!grants.length)return [];
  const json=JSON.stringify(grants);
  const gated=(sql,...params)=>db.prepare(sql+`
    AND EXISTS(SELECT 1 FROM class_blobs WHERE class_id=? AND teacher_id=? AND teacher_revision=? AND last_save_id=?)`)
    .bind(...params,classId,teacherId,revision,saveId);
  return [
    gated(`INSERT OR IGNORE INTO class_blob_assignment_restrictions(class_id,assignment_id,updated_at)
      SELECT ?,json_extract(value,'$.id'),? FROM json_each(?) WHERE 1`,classId,now,json),
    gated(`DELETE FROM class_blob_assignment_grants WHERE class_id=? AND assignment_id IN
      (SELECT json_extract(value,'$.id') FROM json_each(?))`,classId,json),
    gated(`INSERT INTO class_blob_assignment_grants(class_id,assignment_id,user_id,created_at)
      SELECT ?,json_extract(g.value,'$.id'),u.value,? FROM json_each(?) g,json_each(g.value,'$.users') u WHERE 1`,classId,now,json),
    gated('UPDATE class_blob_memberships SET assignment_access_revision=assignment_access_revision+1 WHERE class_id=?',classId)
  ];
}
