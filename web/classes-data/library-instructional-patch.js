import {libraryNode} from './library-catalog.js';
import {validateAssessment} from '../../shared/classes-data/instructional-content.js';
import {validateComment, validateInstructionAnnotations} from '../../shared/classes-data/studio-records.js';

const LIBRARY_INSTRUCTIONAL_PATCH_KEYS = Object.freeze(['title', 'comments', 'annotations', 'assessment', 'quiz_mode']);

function applyLibraryAssessment(node, patch, isAssignmentNode) {
  if (!isAssignmentNode || !Object.hasOwn(patch, 'assessment')) return;
  if (patch.assessment === null) {
    delete node.assessment;
    return;
  }
  validateAssessment(patch.assessment);
  node.assessment = structuredClone(patch.assessment);
}

/**
 * Clone a Library document and patch only the selected owned node with allowlisted
 * canonical instructional fields.
 *
 * @param {any} document
 * @param {any} [patch]
 * @param {{nodeId?: string|null, now?: number}} [options]
 * @returns {any}
 */
export function patchLibraryEntryContent(document, patch = {}, {nodeId = null, now = Date.now()} = {}) {
  void now;
  const next = structuredClone(document);
  const node = libraryNode(next, nodeId || next?.id);
  const isAssignmentNode = (node.type || node.library_type || next?.library_type) === 'assignment';
  applyLibraryAssessment(node, patch, isAssignmentNode);

  if (Object.hasOwn(patch, 'comments')) {
    node.comments = (Array.isArray(patch.comments) ? patch.comments : [])
      .map(c => validateComment(c, {allowedPurposes: ['instruction']}));
  }
  if (Object.hasOwn(patch, 'annotations')) {
    node.annotations = validateInstructionAnnotations(Array.isArray(patch.annotations) ? patch.annotations : [], node.comments);
  }
  for (const key of LIBRARY_INSTRUCTIONAL_PATCH_KEYS) {
    if (key === 'assessment' || key === 'comments' || key === 'annotations' || !Object.hasOwn(patch, key)) continue;
    if (key === 'quiz_mode') {
      if (!isAssignmentNode) continue;
      if (patch.quiz_mode) node.quiz_mode = true;
      else delete node.quiz_mode;
      continue;
    }
    node[key] = structuredClone(patch[key]);
  }
  return next;
}
