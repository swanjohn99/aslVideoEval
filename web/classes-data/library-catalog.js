import {createLibraryWorkspace,libraryLockPrefix} from './library-workspace.js';
import {createActiveAppSession} from '../active-app-session.js';
import {createIndexedClassStorage,teacherClassNamespace} from './workspace-store.js';
import {LIBRARY_TYPES,computeDeletionImpact,instantiateFromLibrary,validateLibraryEntry} from '../../shared/classes-data/library-model.js';

// Account-scoped caches share the same codec and durable save pipeline in every surface.
/**
 * @param {{accountId: string, authorize?: (write: boolean) => Promise<boolean>, canWrite?: (type: string) => boolean, canExport?: () => boolean, onSaved?: (message: object) => void}} options
 */
export function createLibraryCatalog({accountId,authorize,canWrite=()=>false,canExport=()=>false,onSaved}){
  const workspaces=new Map();
  const workspace=type=>{
    if(!LIBRARY_TYPES.includes(type))throw Error('Invalid Library type');
    if(!workspaces.has(type))workspaces.set(type,createLibraryWorkspace({accountId,type,authorize,canWrite:()=>canWrite(type),onSaved}));
    return workspaces.get(type);
  };
  // Export is a separate destination edit: acquire its existing gate without disturbing a live editor.
  async function save(entry){
    const type=entry.library_type,ws=workspace(type);
    if(canWrite(type))return ws.save(entry);
    if(!canExport())throw Error('This workspace is read-only.');
    const gate=createActiveAppSession({prefix:libraryLockPrefix(type)});
    if(!await gate.acquire(accountId))throw Error('Close the other editor for this Library before adding content.');
    const destination=createLibraryWorkspace({accountId,type,authorize,onSaved,
      canWrite:()=>gate.snapshot().active&&canExport()});
    try{return await destination.save(entry);}
    finally{destination.close();gate.release();}
  }
  async function entries(type,{refresh=true}={}){
    const ws=workspace(type);
    if(refresh)await ws.refresh();
    return ws.list();
  }
  async function dependencies(entry){
    const map=new Map([[entry.id,entry]]),visiting=new Set();
    async function walk(node){
      if(node.library_id){
        if(visiting.has(node.library_id))throw Error('Circular Library link');
        if(!map.has(node.library_id)){
          let target;
          for(const type of LIBRARY_TYPES){target=await workspace(type).getAccepted(node.library_id);if(target)break;}
          if(!target)throw Error('Linked material is unavailable. Refresh its Library before copying offline.');
          map.set(target.id,validateLibraryEntry(target));
        }
        visiting.add(node.library_id);await walk(map.get(node.library_id));visiting.delete(node.library_id);
      }
      for(const child of node.units||node.items||[])await walk(child);
    }
    // Online refresh also validates deleted dependencies before creating links.
    if(globalThis.navigator?.onLine!==false)for(const type of LIBRARY_TYPES)await entries(type);
    await walk(entry);return map;
  }
  async function cachedDeletionImpact(targetLibraryId){
    const classes=createIndexedClassStorage(teacherClassNamespace({accountId}));
    try{
      const cached=await classes.readAll();
      const activeClasses=Object.values(cached.classes).filter(record=>record.active!==0&&record.saved).map(record=>record.saved);
      return computeDeletionImpact({activeClasses,targetLibraryId});
    }finally{classes.close();}
  }
  return {workspace,entries,save,dependencies,cachedDeletionImpact,
    async instantiate(entry,options={}){
      if(options.mode==='link'&&entry.revision<1)throw Error('Save this Library entry online before linking it.');
      return instantiateFromLibrary(entry,{...options,librariesById:await dependencies(entry)});
    },
    close(){for(const ws of workspaces.values())ws.close();workspaces.clear();}
  };
}
export function libraryNode(entry,nodeId=entry.id){
  function find(node){
    if(node.id===nodeId)return node;
    if(node.reuse_mode==='link'||node.library_id)return null;
    for(const child of node.units||node.items||[]){const found=find(child);if(found)return found;}
    return null;
  }
  const node=find(entry);
  if(!node)throw Error('Owned Library item is unavailable. Open the original Library source.');
  return node;
}
export function libraryStudioUrl(entry,node=entry){
  const kind=node.library_type||node.type;
  if(!['lesson','assignment'].includes(kind)||node.library_id)return null;
  return '/studio?'+new URLSearchParams({view:'teaching',edit:'1',from:'library',library_entry:entry.id,library_workspace:entry.library_type,library_node:node.id,tab:kind==='assignment'?'assignments':'lessons'});
}
