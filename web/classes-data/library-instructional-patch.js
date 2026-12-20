import {libraryNode} from './library-catalog.js';
import {validateAssessment} from '../../shared/classes-data/instructional-content.js';

const LIBRARY_INSTRUCTIONAL_PATCH_KEYS=Object.freeze(['title','description','asset_id','comments','quiz','assessment']);

function applyLibraryAssessment(node,patch,isAssignmentNode){
  if(!isAssignmentNode||!Object.hasOwn(patch,'assessment'))return;
  if(patch.assessment===null){
    delete node.assessment;
    return;
  }
  validateAssessment(patch.assessment,{published:node.publication_state==='published'});
  node.assessment=structuredClone(patch.assessment);
}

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
  const isAssignmentNode=(node.type||node.library_type||next?.library_type)==='assignment';
  applyLibraryAssessment(node,patch,isAssignmentNode);
  if(Object.hasOwn(patch,'asset_id')&&node.asset_id&&node.asset_id!==patch.asset_id){
    node.video_replaced_at=now;
  }
  for(const key of LIBRARY_INSTRUCTIONAL_PATCH_KEYS){
    if(key==='assessment'||!Object.hasOwn(patch,key))continue;
    node[key]=structuredClone(patch[key]);
  }
  return next;
}
