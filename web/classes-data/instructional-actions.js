// Shared node-action orchestration for Classes and the 4 instructional Libraries.
// Explicit context adapters supply workspace-specific mutation and policy rules.
import {openNodeEditor} from './hierarchy-ui.js';
import {prepareLibraryEntryForCreation} from '../../shared/classes-data/library-model.js';
import {showToast} from '../clipboard-feedback.js';

export const ADD_TO_LIBRARY_LABEL='Add to Library';

export function formatLibraryCopyStatus(result,kind=''){
  if(result?.status==='saved'){
    return kind?'Copy saved to '+kind+' Library.':'Copy saved to Library.';
  }
  if(result?.status==='pending'){
    return 'Copy saved locally; sync pending. See Activity.';
  }
  return result?.error?.message||'Copy needs attention. See Activity.';
}

export async function runAddToLibrary({catalog,source,kind,options={},includeKindInStatus=false,onStatus,notify=showToast}){
  try{
    const result=await catalog.addCopy(source,kind,options);
    if(result?.status!=='saved'&&result?.status!=='pending'){
      throw Error(result?.error?.message||'Library copy needs attention. See Activity.');
    }
    const message=formatLibraryCopyStatus(result,includeKindInStatus?kind:'');
    onStatus?.(message,result);
    notify?.(formatLibraryCopyStatus(result,kind),{error:false});
    return result;
  }catch(error){
    const message=error?.message||'Library copy needs attention. See Activity.';
    notify?.(message,{error:true});
    throw error;
  }
}

export function addToLibraryChoice({disabled,onAdd,testId='add-to-library'}){
  return [ADD_TO_LIBRARY_LABEL,onAdd,Boolean(disabled),undefined,testId];
}

export async function detachLibraryNode({catalog,kind,libraryId,onDetach}){
  await catalog.entries(kind);
  const resolved=await catalog.workspace(kind).get(libraryId);
  if(!resolved)throw Error('Library source no longer exists.');
  await onDetach(resolved);
}

export function detachNodeChoice({disabled,onDetach,testId=undefined}){
  return ['Detach',onDetach,Boolean(disabled),undefined,testId];
}

async function persistCreatedLibraryEntry(workspace,entry,options){
  if(typeof workspace.create==='function')return workspace.create(entry,options);
  return workspace.save(entry,options);
}

/** @param {{entry: any, workspace: any, allocate?: any}} options */
export async function duplicateLibraryRootEntry({entry,workspace,allocate}){
  const duplicate=prepareLibraryEntryForCreation(
    entry,
    entry.library_type,
    {title:entry.title+' copy',tags:entry.tags,favorite:entry.favorite,...(allocate?{allocate}:{})}
  );
  await persistCreatedLibraryEntry(workspace,duplicate);
  return duplicate;
}

/** @param {{entries?: any[], type: string, workspace: any, backgroundCommit?: boolean, allocate?: any}} options */
export async function savePreparedLibraryEntries({entries=[],type,workspace,backgroundCommit=true,allocate}){
  const saved=[];
  for(const raw of entries){
    try{
      const prepared=prepareLibraryEntryForCreation(raw,type,{
        tags:raw.tags,
        favorite:raw.favorite,
        ...(allocate?{allocate}:{})
      });
      await persistCreatedLibraryEntry(workspace,prepared,{backgroundCommit});
      saved.push(prepared);
    }catch(error){
      if(error&&typeof error==='object')error.savedEntries=saved;
      throw error;
    }
  }
  return saved;
}

/** @param {{entries?: any[], type: string, workspace: any, allocate?: any, skippedCount?: number, onLocalSync: () => Promise<any>, pendingSummary: () => string, onAdded: (ids: string[], message: string) => any}} options */
export async function importPreparedLibraryEntries({entries=[],type,workspace,allocate=undefined,skippedCount=0,onLocalSync,pendingSummary,onAdded}){
  try{
    const saved=await savePreparedLibraryEntries({entries,type,workspace,allocate,backgroundCommit:true});
    await onLocalSync();
    const suffix=skippedCount?` (${skippedCount} identical skipped)`:'';
    await onAdded(saved.map(e=>e.id),(pendingSummary()||`Imported ${saved.length} entries.`)+suffix);
    return saved;
  }catch(error){
    const partial=Array.isArray(error?.savedEntries)?error.savedEntries:[];
    if(partial.length){
      await onLocalSync();
      await onAdded(partial.map(e=>e.id),`Imported ${partial.length} of ${entries.length} entries before an error occurred.`);
    }
    throw error;
  }
}

function countHiddenIds(ids,getVisibleIds){
  if(typeof getVisibleIds!=='function')return 0;
  const visible=new Set(getVisibleIds()||[]);
  return ids.filter(id=>!visible.has(id)).length;
}

function visibilityNotice({selectedDraft,hiddenCount,targetLabel,pluralLabel}){
  if(hiddenCount>0){
    const prefix=selectedDraft?' Switched to Drafts.':'';
    return `${prefix} Some newly added ${pluralLabel} are hidden by your current search, tag, or favorite filters.`;
  }
  return selectedDraft?` Switched to Drafts to display your newly added ${targetLabel}.`:'';
}

/** @param {{insertedIds?: any[], itemLabel?: string, pluralLabel?: string, baseMessage?: string, selectDraftFilter?: any, getVisibleIds?: any, onStatus?: any}} [options] */
export function finalizeAdditiveInsertion({
  insertedIds=[],
  itemLabel='item',
  pluralLabel=itemLabel==='class'?'classes':itemLabel+'s',
  baseMessage='',
  selectDraftFilter=null,
  getVisibleIds=null,
  onStatus=null
}={}){
  const ids=Array.isArray(insertedIds)?insertedIds.filter(Boolean):[];
  if(!ids.length){
    if(baseMessage)onStatus?.(baseMessage);
    return {selectedDraft:false,hiddenCount:0,message:baseMessage};
  }
  const selectedDraft=typeof selectDraftFilter==='function'?Boolean(selectDraftFilter()):false;
  const hiddenCount=countHiddenIds(ids,getVisibleIds);
  const targetLabel=ids.length===1?itemLabel:pluralLabel;
  const lead=baseMessage||(ids.length===1
    ?`1 ${itemLabel} added successfully as a draft.`
    :`${ids.length} ${pluralLabel} added successfully as drafts.`);
  const message=lead+visibilityNotice({selectedDraft,hiddenCount,targetLabel,pluralLabel});
  onStatus?.(message);
  return {selectedDraft,hiddenCount,message};
}

/** @param {{entry: any, mode: string, title: any, canEdit?: () => boolean, getDefaults?: () => Promise<any>, instantiate: any, command: any, onAdded?: any}} options */
export async function addClassFromLibraryAction({
  entry,
  mode,
  title,
  canEdit=()=>true,
  getDefaults=async()=>({}),
  instantiate,
  command,
  onAdded=null
}){
  if(!canEdit())throw Error('Workspace is read-only.');
  if(title===null||title===undefined)return false;
  const cleanTitle=String(title).trim();
  if(!cleanTitle)throw Error('Class title is required.');
  const defaults=await getDefaults();
  const course={...await instantiate(entry,{mode,title:cleanTitle}),...(defaults||{})};
  await command({type:'create_from_library',entity:course});
  await onAdded?.(course);
  return true;
}

export function duplicateNodeChoice({kind,disabled,onDuplicate}){
  return ['Copy '+kind,onDuplicate,Boolean(disabled)];
}

export async function confirmLibraryEntryDelete({entry,deletionImpact=null,onDelete}){
  let warning='Deletion impact is unavailable; open Teacher Classes to refresh its local cache first.';
  if(deletionImpact){
    try{
      const impact=await deletionImpact(entry.id);
      warning=`Cached saved classes: ${impact.class_count} affected active classes, ${impact.assignment_occurrence_count} affected assignment occurrences. Counts may be stale if Teacher Classes has not refreshed.`;
    }catch{/* Never imply that an unavailable cache contains zero affected classes. */}
  }
  if(!confirm(`Delete template "${entry.title}"? Independent classes are not deleted.\n\n${warning}`))return false;
  await onDelete();
  return true;
}

export function deleteNodeChoice({kind,title,linked=false,disabled=false,locked=false,confirmMessage=null,onDelete}){
  const label=linked
    ?'Remove link'
    :(locked&&kind==='assignment'?'Delete assignment (locked)':'Delete '+kind);
  const promptText=confirmMessage||(linked
    ?`Remove ${title} from this template?`
    :`Delete ${title}?`);
  return [label,()=>{
    if(confirm(promptText))return onDelete();
  },Boolean(disabled||locked)];
}

export function openInstructionalNodeDialog({
  kind,
  item=null,
  course=null,
  unit=null,
  renameOnly=false,
  mode='classes',
  classOptions=undefined,
  assignmentAccessOptions=null,
  assignmentAccommodationsOptions=null,
  lockedActivity=null,
  splitNotice=null,
  canEdit,
  onEditInStudio=null,
  editInStudioDisabledReason=null,
  studioLabel=null,
  studioReadOnly=false,
  onDone
}){
  if(!canEdit())return null;
  return openNodeEditor({
    kind,
    item,
    course,
    unit,
    renameOnly,
    mode,
    classOptions,
    assignmentAccessOptions,
    assignmentAccommodationsOptions,
    lockedActivity,
    splitNotice,
    canEdit,
    onEditInStudio,
    editInStudioDisabledReason,
    studioLabel,
    studioReadOnly,
    onDone
  });
}
