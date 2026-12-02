import {operation,statement as st,conflict} from './assignment-operations.js';
import {assertContentStatement} from './shared-content.js';
import {contentLifecycleActive} from './content-lifecycle.js';
import {organizerSelection} from '../web/class-organization.js';
import {tagKey} from '../web/collection-tag-model.js';
const first=(env,sql,...args)=>st(env,sql,...args).first();
const json=value=>Response.json(value,{headers:{'Cache-Control':'private, no-store'}});
export async function classLabelsRoute(req,env,user,path){
  const preference=/^\/api\/class-organizer-preferences\/(teaching|participating)$/.exec(path);
  const match=/^\/api\/class-labels(?:\/([^/]+)(?:\/classes\/([^/]+))?)?$/.exec(path);
  const metadata=/^\/api\/class-labels\/classes\/([^/]+)\/(tags|favorite)$/.exec(path);
  if(!match&&!preference&&!metadata)return null;
  if(!await contentLifecycleActive(env))conflict('Content lifecycle is not activated.','CLIENT_UPDATE_REQUIRED',426);
  if(metadata){
    if(req.method!=='PUT')conflict('Use PUT for class metadata.','INVALID_REQUEST',405);
    const [,classId,kind]=metadata,body=await req.json(),op=await operation(env,user,body,'class_metadata_'+kind,classId);
    if(op.replay)return json(op.replay);
    const access="EXISTS(SELECT 1 FROM classes c WHERE c.id=? AND c.deleted_at IS NULL AND (c.owner_id=? OR (c.publication_state='published' AND EXISTS(SELECT 1 FROM class_memberships m WHERE m.class_id=c.id AND m.user_id=?))))";
    if(!await first(env,'SELECT 1 WHERE '+access,classId,user.id,user.id))conflict('Class unavailable.','FORBIDDEN',403);
    const statements=[assertContentStatement(env,access,[classId,user.id,user.id])];
    if(kind==='favorite'){
      if(typeof body.favorite!=='boolean')conflict('Choose a favorite state.','INVALID_REQUEST',400);
      statements.push(body.favorite?st(env,'INSERT OR IGNORE INTO class_favorites(owner_id,class_id) VALUES(?,?)',user.id,classId):st(env,'DELETE FROM class_favorites WHERE owner_id=? AND class_id=?',user.id,classId));
      return json(await op.commit(statements,{favorite:body.favorite}));
    }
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
    return json(await op.commit(statements,{ok:true}));
  }
  if(preference){
    const view=preference[1];
    const current=await first(env,'SELECT value_json,revision FROM class_organizer_preferences WHERE owner_id=? AND view=?',user.id,view);
    const labels=(await st(env,'SELECT id FROM class_labels WHERE owner_id=?',user.id).all()).results;
    if(req.method==='GET')return json({value:organizerSelection(current?JSON.parse(current.value_json):null,labels,view),revision:current?.revision??0});
    if(req.method!=='PUT')conflict('Use GET or PUT for preferences.','INVALID_REQUEST',405);
    const body=await req.json(),op=await operation(env,user,body,'class_organizer',view);
    if(op.replay)return json(op.replay);
    if(body.expected_revision!==(current?.revision??0))conflict('Organization changed on another device. Refresh and retry.','ORGANIZER_CONFLICT');
    const value=organizerSelection(body.value,labels,view),revision=(current?.revision??0)+1;
    return json(await op.commit([
      assertContentStatement(env,current?'EXISTS(SELECT 1 FROM class_organizer_preferences WHERE owner_id=? AND view=? AND revision=?)':'NOT EXISTS(SELECT 1 FROM class_organizer_preferences WHERE owner_id=? AND view=?)',current?[user.id,view,current.revision]:[user.id,view]),
      st(env,'INSERT INTO class_organizer_preferences(owner_id,view,value_json,revision) VALUES(?,?,?,?) ON CONFLICT(owner_id,view) DO UPDATE SET value_json=excluded.value_json,revision=excluded.revision',user.id,view,JSON.stringify(value),revision)
    ],{value,revision}));
  }
  const [,id]=match;
  if(req.method==='GET'&&!id)return json({favorites:(await st(env,"SELECT f.class_id FROM class_favorites f JOIN classes c ON c.id=f.class_id WHERE f.owner_id=? AND c.deleted_at IS NULL AND (c.owner_id=? OR (c.publication_state='published' AND EXISTS(SELECT 1 FROM class_memberships cm WHERE cm.class_id=c.id AND cm.user_id=?)))",user.id,user.id,user.id).all()).results.map(row=>row.class_id),labels:(await st(env,'SELECT id,name,position,revision FROM class_labels WHERE owner_id=? ORDER BY position,id',user.id).all()).results,memberships:(await st(env,"SELECT m.* FROM class_label_memberships m JOIN class_labels l ON l.id=m.label_id WHERE l.owner_id=? AND EXISTS(SELECT 1 FROM classes c WHERE c.id=m.class_id AND c.deleted_at IS NULL AND (c.owner_id=? OR (c.publication_state='published' AND EXISTS(SELECT 1 FROM class_memberships cm WHERE cm.class_id=c.id AND cm.user_id=?))))",user.id,user.id,user.id).all()).results});
  conflict('Use the class tags and favorite metadata endpoints.','INVALID_REQUEST',405);
}
