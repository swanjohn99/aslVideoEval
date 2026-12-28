import {resolveInstructionalPermissions} from '../../shared/classes-data/instructional-permissions.js';
import {studioEditUrl} from './views/node-editor.js';

const unavailable=()=>Error('This item is no longer available for editing in Studio.');

function resolveClass(current,target){
  if((!current.editable&&!current.readOnly)||!target.accountId||current.accountId!==target.accountId)
    throw Error('This workspace is read-only.');
  const course=current.dashboard?.classes_teaching?.find(value=>value.id===target.classId);
  const state=current.classStates?.[target.classId];
  if(!course||!state||state.marked_for_deletion)throw unavailable();
  return {course,state};
}

// Resolve a class occurrence for Studio authoring (read/write) or read-only viewing
// (linked occurrences, read-only/archived classes, or read-only workspace tabs).
// Never resolve a bare link against the current Library revision.
export function resolveClassesAuthoringSource(current,target){
  const {course,state}=resolveClass(current,target);
  const {kind,unitId,itemId}=target;
  const unit=course.units?.find(value=>value.id===unitId);
  const item=unit?.content_items?.find(value=>value.id===itemId);
  if(!item||item.type!==kind||!['lesson','assignment'].includes(kind))throw unavailable();
  const classReadOnly=Boolean(course.read_only||course.archived_at);
  const blocked=Boolean(state&&(state.conflict||state.rejected));
  const permissions=resolveInstructionalPermissions({
    workspace:'classes',
    kind,
    node:item,
    ancestors:[{kind:'class',node:course},{kind:'unit',node:unit}],
    workspaceReadOnly:current.readOnly===true,
    workspaceEditable:current.editable===true&&current.readOnly!==true,
    classReadOnly,
    classArchived:Boolean(course.archived_at),
    blocked,
    hasMaterializedContent:Array.isArray(item.comments)
  });
  const readOnly=permissions.studio.mode!=='edit';
  if(target.requireEdit===true&&readOnly)throw unavailable();
  if(!readOnly&&blocked)throw Error('Resolve the save issue for this class before editing in Studio.');
  if(permissions.effectivelyLinked&&!Array.isArray(item.comments)){
    throw Error('The saved instructions are no longer available in this class.');
  }
  return {kind,course,unit,item,state,readOnly,permissions,source:{
    accountId:current.accountId,workspace:'classes',documentId:course.id,nodeId:item.id
  }};
}

const needsSave=state=>state.dirty||state.pending||(state.revision??0)<1;

// Until embedded Authoring is wired up, keep the existing save-before-launch
// mechanism, but never construct a URL using a stale occurrence.
export async function launchClassesAuthoringSource(target,{current,online,save,launch,mount=null,shouldMount=null,urlFor=studioEditUrl}){
  let resolved=resolveClassesAuthoringSource(current(),target);
  if(typeof mount==='function'&&(typeof shouldMount==='function'?shouldMount(resolved):true))return mount(resolved);
  if(resolved.readOnly)throw unavailable();
  if(resolved.state.sending)return;
  if(needsSave(resolved.state)){
    if(!online())throw Error('Go online and save this class before editing in Studio.');
    await save(resolved.course.id);
    resolved=resolveClassesAuthoringSource(current(),target);
    if(resolved.readOnly)throw unavailable();
    if(needsSave(resolved.state)||resolved.state.sending)return;
  }
  return launch(urlFor(resolved),resolved.source.accountId);
}

export function supportsEmbeddedClassesAuthoring(resolved){
  return resolved?.kind==='lesson'||resolved?.kind==='assignment';
}

export function studioDisabledReason({editable,course,state}){
  if(!editable)return 'This Classes tab is read-only. Use the active Classes editor tab to edit in Studio.';
  if(course?.read_only||course?.archived_at)return 'Archived or ended classes are read-only.';
  if(state&&(state.conflict||state.rejected||state.pending||state.sending))return 'Resolve the save issue for this class before editing in Studio.';
  return '';
}
