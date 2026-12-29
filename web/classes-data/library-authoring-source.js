import {resolveLibraryAuthoringSource} from './library-catalog.js';
import {patchLibraryEntryContent} from './library-instructional-patch.js';
import {validateAssessment} from '../../shared/classes-data/instructional-content.js';

function libraryAssessmentPatch(patch) {
  if (!patch || !Object.hasOwn(patch, 'assessment')) return patch;
  const {assessment, ...rest} = patch;
  if (assessment === null || assessment?.type === 'submission') {
    return {...rest, quiz: null};
  }
  validateAssessment(assessment);
  return {
    ...rest,
    quiz: {
      written_response_enabled: Boolean(assessment.written_response_enabled),
      questions: structuredClone(assessment.questions || [])
    }
  };
}

export function libraryStudioDisabledReason({readOnly = false, blocked = false} = {}) {
  if (readOnly) return 'This Library tab is read-only. Use the active Library editor tab to edit in Studio.';
  if (blocked) return 'Resolve or wait for the pending save on this entry before editing in Studio.';
  return '';
}

function findBreadcrumbPath(node, targetId, trail = []) {
  if (!node || typeof node !== 'object') return null;
  const label = typeof node.title === 'string' && node.title.trim() ? node.title.trim() : '';
  const nextTrail = label ? [...trail, label] : trail;
  if (node.id === targetId) return nextTrail;
  for (const child of node.units || node.items || []) {
    const found = findBreadcrumbPath(child, targetId, nextTrail);
    if (found) return found;
  }
  return null;
}

export function libraryAuthoringBreadcrumb(entry, node) {
  const path = findBreadcrumbPath(entry, node?.id);
  if (path?.length) return path.join(' / ');
  return [entry?.title, node?.id !== entry?.id ? node?.title : ''].filter(Boolean).join(' / ');
}

function assertEditable({workspace, canEdit}) {
  if (!canEdit?.() || workspace?.isReadOnly?.() === true) {
    throw Error('This Library tab is read-only.');
  }
}

async function assertNotBlocked(workspace, entryId) {
  if (typeof workspace?.records !== 'function') return;
  const records = await workspace.records();
  const rec = records.find(row => row?.id === entryId);
  if (rec?.outbox && rec.attempted !== false) {
    throw Error('Retry or resolve the pending Library change first.');
  }
}

/**
 * @overload
 * @param {{accountId?: string, workspace?: any, entryId?: string, nodeId?: string, readOnly?: boolean, canEdit?: () => boolean}} [options]
 * @returns {Promise<{entry: any, kind: any, node: any, source: any, breadcrumb: string}>}
 */
/**
 * @param {{accountId?: string, workspace?: any, entryId?: string, nodeId?: string, canEdit?: () => boolean}} [options]
 */
export async function loadLibraryAuthoringTarget(options = {}) {
  const {accountId, workspace, entryId, nodeId = entryId, canEdit = () => true} = options;
  const readOnly = /** @type {{readOnly?: boolean}} */ (options).readOnly === true;
  if (!readOnly) assertEditable({workspace, canEdit});
  if (!entryId) throw Error('Library entry no longer exists.');
  const entry = await workspace.get(entryId);
  if (!readOnly) assertEditable({workspace, canEdit});
  if (!entry) throw Error('Library entry no longer exists.');
  const resolved = resolveLibraryAuthoringSource({accountId, entry, nodeId});
  return {
    entry,
    kind: resolved.kind,
    node: resolved.node,
    source: resolved.source,
    breadcrumb: libraryAuthoringBreadcrumb(entry, resolved.node)
  };
}

function normalizeSavedLibraryNode(node) {
  if (!node?.quiz || node.assessment) return node;
  const {quiz, ...restNode} = node;
  return {
    ...restNode,
    assessment: {
      type: 'quiz',
      written_response_enabled: Boolean(quiz.written_response_enabled),
      questions: structuredClone(quiz.questions || [])
    }
  };
}

/**
 * @param {{accountId?: string, workspace?: any, entryId?: string, nodeId?: string, patch?: any, isActive?: () => boolean, now?: number, backgroundCommit?: boolean}} [options]
 */
export async function saveLibraryAuthoringPatch({
  accountId,
  workspace,
  entryId,
  nodeId = entryId,
  patch = {},
  isActive = () => true,
  now = Date.now(),
  backgroundCommit = false
} = {}) {
  assertEditable({workspace, canEdit: isActive});
  await assertNotBlocked(workspace, entryId);
  assertEditable({workspace, canEdit: isActive});
  const entry = await workspace.get(entryId);
  assertEditable({workspace, canEdit: isActive});
  if (!entry) throw Error('Library entry no longer exists.');
  resolveLibraryAuthoringSource({accountId, entry, nodeId});
  patch = libraryAssessmentPatch(patch);
  const next = patchLibraryEntryContent(entry, patch, {nodeId, now});
  const result = await workspace.save(next, backgroundCommit ? {backgroundCommit: true} : undefined);
  if (result?.status === 'conflict' || result?.status === 'rejected') {
    throw Error(result.error?.message || 'Could not save Library changes.');
  }
  const savedDoc = (await workspace.get(entryId)) || next;
  const resolved = resolveLibraryAuthoringSource({accountId, entry: savedDoc, nodeId});
  return {
    item: normalizeSavedLibraryNode(resolved.node),
    entry: savedDoc,
    status: result?.status,
    pending: result?.status === 'pending'
  };
}
