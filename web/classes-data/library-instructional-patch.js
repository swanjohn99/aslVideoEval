import {libraryNode} from './library-catalog.js';

const LIBRARY_INSTRUCTIONAL_PATCH_KEYS=Object.freeze(['title','description','asset_id','comments','quiz']);

/**
 * Clone a Library document and patch only the selected owned node with allowlisted instructional fields.
 * Callers retain workspace.save, workspace.get, notification, recovery, and lock responsibilities.
 *
 * @param {any} document
 * @param {any} [patch]
 * @param {{nodeId?: string|null, now?: number}} [options]
 * @returns {any}
 */
export function patchLibraryEntryContent(document,patch={},{nodeId=null,now=Date.now()}={}){
  const next=structuredClone(document);
  const node=libraryNode(next,nodeId||next?.id);
  if(Object.hasOwn(patch,'asset_id')&&node.asset_id&&node.asset_id!==patch.asset_id){
    node.video_replaced_at=now;
  }
  for(const key of LIBRARY_INSTRUCTIONAL_PATCH_KEYS){
    if(Object.hasOwn(patch,key))node[key]=structuredClone(patch[key]);
  }
  return next;
}
