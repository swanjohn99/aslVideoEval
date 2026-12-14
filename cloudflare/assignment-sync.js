import {isLinkedAssignment,preservedAssignment} from '../shared/classes-data/library-model.js';
import {hasClassEnded,projectStudentClass} from '../shared/classes-data/class-projection.js';
import {participationWindow} from '../shared/classes-data/scheduling.js';
import {canonicalJson} from '../shared/classes-data/contracts.js';
import {validateSingleClass,protectedAssignmentSnapshot} from '../shared/classes-data/model.js';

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
  const {results}=await db.prepare(`WITH ${sets}
    SELECT t.id,EXISTS(SELECT 1 FROM work WHERE id=t.id) AS retained,
      (SELECT json_group_array(uid) FROM eligible WHERE id=t.id) AS authorized,
      (SELECT json_group_array(uid) FROM participating WHERE id=t.id) AS started
    FROM targets t WHERE EXISTS(SELECT 1 FROM class_blobs WHERE class_id=? AND teacher_id=? AND marked_for_deletion=0)
  `).bind(classId,JSON.stringify(ids.map(id=>({id}))),classId,owner).all();
  return results.map(row=>({...row,retained:Boolean(row.retained),authorized:JSON.parse(row.authorized),started:JSON.parse(row.started)}));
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

export async function validateSync(before,after,student,ops,now){
  if(!before||!Array.isArray(ops)||!ops.length||ops.length>500||!distinct(ops.map(op=>op?.id))||
     hasClassEnded(before,now)||hasClassEnded(after,now))throw invalid();
  try{await validateSingleClass(structuredClone(after));}catch{throw invalid();}
  if(!same(projectStudentClass(after),student))throw invalid();
  const index=c=>new Map(c.units.flatMap(unit=>unit.items.map(item=>[item.id,{item,unit}])));
  const prev=index(before),next=index(after),assigned=new Set(),grants=[];
  for(const op of ops){
    const a=prev.get(op.id),b=next.get(op.id);
    if(!a||!b||a.unit.id!==b.unit.id||!isLinkedAssignment(a.item))throw invalid();
    if(op.type==='in_place_protected'){
      if(!isLinkedAssignment(b.item))throw invalid();
      continue;
    }
    const {authorized,started,newId}=op;
    if(op.type!=='split'||!distinct(authorized)||!distinct(started)||!started.every(uid=>authorized.includes(uid))||
       !same(b.item,preservedAssignment(a.item,Boolean(newId))))throw invalid();
    const {cutoff}=participationWindow(before,a.unit,a.item);
    const remaining=authorized.filter(uid=>!started.includes(uid));
    if((remaining.length>0&&(cutoff==null||cutoff>now))!==(newId!==null))
      throw Object.assign(Error('Assignment availability changed.'),{code:'SPLIT_CONFLICT',status:409});
    grants.push({id:op.id,users:started});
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
      grants.push({id:newId,users:remaining});
    }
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
