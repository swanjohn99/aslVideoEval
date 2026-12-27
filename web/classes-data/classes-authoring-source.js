import {isLinkedLibraryItem,studioEditUrl} from './views/node-editor.js';

const unavailable=()=>Error('This item is no longer available for editing in Studio.');

function resolveClass(current,target){
  if((!current.editable&&!current.readOnly)||!target.accountId||current.accountId!==target.accountId)
    throw Error('This workspace is read-only.');
  const course=current.dashboard?.classes_teaching?.find(value=>value.id===target.classId);
  const state=current.classStates?.[target.classId];
  if(!course||!state||(!current.readOnly&&(course.read_only||course.archived_at))||state.marked_for_deletion)throw unavailable();
  if(!current.readOnly&&(state.conflict||state.rejected))throw Error('Resolve the save issue for this class before editing in Studio.');
  return {course,state};
}

// Resolve only the current owned occurrence. This is an identity lookup,
// not permission to modify protected instructions or a persisted document.
export function resolveClassesAuthoringSource(current,target){
  const {course,state}=resolveClass(current,target);
  const {kind,unitId,itemId}=target;
  const unit=course.units?.find(value=>value.id===unitId);
  const item=unit?.content_items?.find(value=>value.id===itemId);
  if(!item||item.type!==kind||!['lesson','assignment'].includes(kind))throw unavailable();
  // Only materialized class occurrences carry their own instruction snapshot.
  // Never resolve a bare link against the current Library revision.
  if([course,unit,item].some(isLinkedLibraryItem)){
    if(current.readOnly!==true)throw unavailable();
    if(!Array.isArray(item.comments))throw Error('The saved instructions are no longer available in this class.');
  }
  return {kind,course,unit,item,state,readOnly:current.readOnly===true,source:{
    accountId:current.accountId,workspace:'classes',documentId:course.id,nodeId:item.id
  }};
}

const needsSave=state=>state.dirty||state.pending||(state.revision??0)<1;

// Until embedded Authoring is wired up, keep the existing save-before-launch
// mechanism, but never construct a URL using a stale occurrence.
export async function launchClassesAuthoringSource(target,{current,online,save,launch,mount=null,shouldMount=null,urlFor=studioEditUrl}){
  let resolved=resolveClassesAuthoringSource(current(),target);
  if(typeof mount==='function'&&(typeof shouldMount==='function'?shouldMount(resolved):true))return mount(resolved);
  if(resolved.state.sending)return;
  if(needsSave(resolved.state)){
    if(!online())throw Error('Go online and save this class before editing in Studio.');
    await save(resolved.course.id);
    resolved=resolveClassesAuthoringSource(current(),target);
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
