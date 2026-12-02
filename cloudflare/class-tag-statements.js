import {statement as st,conflict} from './assignment-operations.js';
import {assertContentStatement} from './shared-content.js';
import {tagKey} from '../web/collection-tag-model.js';

// Shared tag validation and revision-fenced writes, committed by the caller.
export async function classTagStatements(env,user,classId,body){
    const statements=[];
    if(!Array.isArray(body.tags)||body.tags.length>12||body.tags.some(t=>typeof t!=='string'||!t.trim()||t.trim().length>80)||!Array.isArray(body.expected_labels))conflict('Choose up to 12 valid tags.','INVALID_REQUEST',400);
    const key=tagKey,names=body.tags.map(t=>t.trim());
    if(new Set(names.map(key)).size!==names.length)conflict('Duplicate tags.','INVALID_REQUEST',400);
    const catalog=(await st(env,'SELECT id,name,revision,position FROM class_labels WHERE owner_id=?',user.id).all()).results;
    const current=(await st(env,'SELECT l.id,l.revision FROM class_labels l JOIN class_label_memberships m ON m.label_id=l.id WHERE l.owner_id=? AND m.class_id=?',user.id,classId).all()).results;
    const expected=body.expected_labels;
    if(expected.length!==current.length||new Set(expected.map(l=>l?.id)).size!==current.length||expected.some(l=>!current.some(c=>c.id===l?.id&&c.revision===l?.revision)))conflict('Class tags changed. Reopen the tag editor and try again.','LABEL_CONFLICT');
    statements.push(assertContentStatement(env,'(SELECT COUNT(*) FROM class_label_memberships m JOIN class_labels l ON l.id=m.label_id WHERE l.owner_id=? AND m.class_id=?)=?',[user.id,classId,current.length]));
    for(const label of current)statements.push(assertContentStatement(env,'EXISTS(SELECT 1 FROM class_labels l JOIN class_label_memberships m ON m.label_id=l.id WHERE l.id=? AND l.owner_id=? AND l.revision=? AND m.class_id=?)',[label.id,user.id,label.revision,classId]));
    const desired=[];
    let position=Math.max(-1,...catalog.map(l=>l.position))+1;
    for(const name of names){
      let label=catalog.find(l=>key(l.name)===key(name));
      if(!label){
        if(name.length>60)conflict('New tags must be at most 60 characters.','INVALID_REQUEST',400);
        label={id:crypto.randomUUID(),name,revision:0};
        statements.push(assertContentStatement(env,'NOT EXISTS(SELECT 1 FROM class_labels WHERE owner_id=? AND lower(trim(name))=lower(?))',[user.id,name]),st(env,'INSERT INTO class_labels(id,owner_id,name,position) VALUES(?,?,?,?)',label.id,user.id,name,position++));
      }else statements.push(assertContentStatement(env,'EXISTS(SELECT 1 FROM class_labels WHERE id=? AND owner_id=? AND revision=?)',[label.id,user.id,label.revision]));
      desired.push(label.id);
      if(!current.some(c=>c.id===label.id))statements.push(st(env,'INSERT INTO class_label_memberships(label_id,class_id) VALUES(?,?)',label.id,classId),st(env,'UPDATE class_labels SET revision=revision+1 WHERE id=?',label.id));
    }
    for(const label of current)if(!desired.includes(label.id))statements.push(st(env,'DELETE FROM class_label_memberships WHERE label_id=? AND class_id=?',label.id,classId),st(env,'UPDATE class_labels SET revision=revision+1 WHERE id=?',label.id));
    return statements;
}
