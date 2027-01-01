import {createLibraryWorkspace,libraryLockPrefix} from './library-workspace.js';
import {createActiveAppSession} from '../active-app-session.js';
import {createIndexedClassStorage,teacherClassNamespace} from './workspace-store.js';
import {INSTRUCTIONAL_LIBRARY_TYPES,LIBRARY_TYPES,computeDeletionImpact,instantiateFromLibrary,validateLibraryEntry,prepareLibraryCopy,isDirectLink} from '../../shared/classes-data/library-model.js';

// Account-scoped caches share the same codec and durable save pipeline in every surface.
/*
 * @param {{accountId: string, authorize?: (write: boolean) => Promise<boolean>, canWrite?: (type: string) => boolean, canExport?: () => boolean, onSaved?: (message: object) => void}} options
 */
/**
 * @param {{accountId: string, authorize?: (write: boolean) => Promise<boolean>, canWrite?: (type: string) => boolean, canExport?: () => boolean, onSaved?: (message: object) => void, resolveMedia?: any, mediaStorage?: any, mediaSession?: any}} options
 */
export function createLibraryCatalog({accountId,authorize,canWrite=()=>false,canExport=()=>false,onSaved,resolveMedia=null,mediaStorage=null,mediaSession=null}){
  const workspaces=new Map();
  const workspace=type=>{
    if(!LIBRARY_TYPES.includes(type))throw Error('Invalid Library type');
    if(!workspaces.has(type))workspaces.set(type,createLibraryWorkspace({accountId,type,authorize,canWrite:()=>canWrite(type),canAddCopy:canExport,onSaved,resolveMedia,mediaStorage,mediaSession}));
    return workspaces.get(type);
  };
  // Export is a separate destination edit: acquire its existing gate without disturbing a live editor.
  async function save(entry,options=undefined){
    const type=entry.library_type,ws=workspace(type);
    if(canWrite(type))return ws.save(entry,options);
    if(!canExport())throw Error('This workspace is read-only.');
    const gate=createActiveAppSession({prefix:libraryLockPrefix(type)});
    if(!await gate.acquire(accountId))throw Error('Close the other editor for this Library before adding content.');
    const destination=createLibraryWorkspace({accountId,type,authorize,onSaved,resolveMedia,mediaStorage,mediaSession,
      canWrite:()=>gate.snapshot().active&&canExport()});
    try{return await destination.save(entry,options);}
    finally{destination.close();gate.release();}
  }
  async function entries(type,{refresh=true}={}){
    const ws=workspace(type);
    return refresh?ws.refresh():ws.list();
  }
  function hasLibraryLink(node){
    if(!node||typeof node!=='object')return false;
    if(node.library_id)return true;
    return (node.units||node.items||[]).some(hasLibraryLink);
  }
  async function dependencies(entry){
    const map=new Map([[entry.id,entry]]);
    if(!hasLibraryLink(entry))return map;
    const visiting=new Set();
    async function walk(node){
      if(node.library_id){
        if(visiting.has(node.library_id))throw Error('Circular Library link');
        if(!map.has(node.library_id)){
          let target;
          const preferred=node.type==='lesson'||node.type==='assignment'?[node.type]:INSTRUCTIONAL_LIBRARY_TYPES;
          const searchOrder=[...new Set([...preferred,...INSTRUCTIONAL_LIBRARY_TYPES])];
          for(const type of searchOrder){target=await workspace(type).getAccepted(node.library_id);if(target)break;}
          if(!target)throw Error('Linked material is unavailable. Refresh its Library before copying offline.');
          map.set(target.id,validateLibraryEntry(target));
        }
        visiting.add(node.library_id);await walk(map.get(node.library_id));visiting.delete(node.library_id);
      }
      for(const child of node.units||node.items||[])await walk(child);
    }
    // Online refresh also validates deleted dependencies before creating links.
    if(globalThis.navigator?.onLine!==false){
      await Promise.all(INSTRUCTIONAL_LIBRARY_TYPES.map(type=>entries(type)));
    }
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
    addCopy(source,type,options={}){
      if(!canExport())throw Error('This workspace is read-only.');
      const entry=prepareLibraryCopy(source,type,options);
      return workspace(type).addCopy(entry);
    },
    async instantiate(entry,options={}){
      if(options.mode==='link'&&entry.revision<1)throw Error('Save this Library entry online before linking it.');
      return instantiateFromLibrary(entry,{...options,librariesById:await dependencies(entry)});
    },
    close(){for(const ws of workspaces.values())ws.close();workspaces.clear();}
  };
}
const nonEmpty=value=>typeof value==='string'&&value.trim().length>0;
function findOwnedLibraryNode(entry,nodeId){
  if(!entry||typeof entry!=='object'||!nonEmpty(nodeId))return null;
  function find(node){
    if(!node||typeof node!=='object'||isDirectLink(node))return null;
    if(node.id===nodeId)return node;
    for(const child of node.units||node.items||[]){
      const found=find(child);
      if(found)return found;
    }
    return null;
  }
  return find(entry);
}
function authoringNodeKind(entry,node){
  const kind=node===entry?entry.library_type:node.type;
  return kind==='lesson'||kind==='assignment'?kind:null;
}
function resolveOwnedAuthoringTarget(entry,nodeId){
  if(!entry||typeof entry!=='object'||!LIBRARY_TYPES.includes(entry.library_type)||!nonEmpty(entry.id))return null;
  const node=findOwnedLibraryNode(entry,nodeId);
  const kind=node?authoringNodeKind(entry,node):null;
  return kind?{kind,node}:null;
}
export function libraryNode(entry,nodeId=entry?.id){
  const node=findOwnedLibraryNode(entry,nodeId);
  if(!node)throw Error('Owned Library item is unavailable. Open the original Library source.');
  return node;
}
/**
 * @param {{accountId?: string, entry?: any, nodeId?: string}} [options]
 */
export function resolveLibraryAuthoringSource({accountId,entry,nodeId=entry?.id}={}){
  if(!nonEmpty(accountId))throw Error('Missing instructional source.');
  const target=resolveOwnedAuthoringTarget(entry,nodeId);
  if(!target)throw Error('Owned Library item is unavailable. Open the original Library source.');
  return {
    kind:target.kind,
    node:target.node,
    source:{
      accountId,
      workspace:entry.library_type,
      documentId:entry.id,
      nodeId:target.node.id
    }
  };
}
export function libraryStudioUrl(entry,node=entry){
  const target=resolveOwnedAuthoringTarget(entry,node?.id);
  if(!target||target.node!==node)return null;
  return '/studio?'+new URLSearchParams({
    view:'teaching',
    edit:'1',
    from:'library',
    library_entry:entry.id,
    library_workspace:entry.library_type,
    library_node:target.node.id,
    tab:target.kind==='assignment'?'assignments':'lessons'
  });
}
