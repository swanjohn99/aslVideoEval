// Pure shared permission resolver for instructional tree nodes
// (Class, Unit, Lesson, Assignment) across Teacher Classes and the
// four instructional Libraries (Class, Unit, Lesson, Assignment).
// No DOM, IndexedDB, network, or runtime side effects.

export const NODE_MODES = Object.freeze({
  READ_WRITE: 'read_write',
  LINKED: 'linked',
  READ_ONLY: 'read_only'
});

const INSTRUCTIONAL_WORKSPACES = new Set(['classes', 'class', 'unit', 'lesson', 'assignment', 'response']);
const NODE_KINDS = new Set(['class', 'unit', 'lesson', 'assignment', 'response']);

/**
 * Canonical direct-link predicate.
 * Distinguishes a direct link from a copy or an inherited descendant
 * (never infers a direct link merely from a non-empty source_chain).
 * @param {any} node
 * @returns {boolean}
 */
export function isDirectLink(node) {
  if (!node || typeof node !== 'object') return false;
  const mode = node.source?.mode || node.reuse_mode || null;
  if (mode === 'link') return true;
  if (mode === 'copy') return false;
  return Boolean(node.library_id);
}

/**
 * Normalize an ancestor entry into a stable descriptor.
 * @param {{kind: string, node: any}|null|undefined} entry
 */
function normalizeAncestor(entry) {
  if (!entry?.node || typeof entry.node !== 'object') return null;
  const kind = entry.kind || entry.node.library_type || entry.node.type || 'class';
  return {
    kind,
    node: entry.node,
    id: entry.node.id ?? null,
    title: String(entry.node.title || entry.node.name || '').trim(),
    libraryId: entry.node.library_id ?? null
  };
}

/**
 * Find the outermost directly linked ancestor (excluding the current node).
 * @param {Array<{kind: string, node: any}>} [ancestors]
 */
export function findControllingLinkedAncestor(ancestors = []) {
  if (!Array.isArray(ancestors)) return null;
  for (const raw of ancestors) {
    const entry = normalizeAncestor(raw);
    if (entry && isDirectLink(entry.node)) return entry;
  }
  return null;
}

function capitalize(word) {
  return word ? word[0].toUpperCase() + word.slice(1) : '';
}

function buildDetachDisabledReason({directLink, controllingAncestor, fullReadOnly, blocked, isLibraryRoot}) {
  if (isLibraryRoot) return 'Library root entries cannot be detached.';
  if (controllingAncestor) {
    return `Detach the parent linked ${capitalize(controllingAncestor.kind)} first.`;
  }
  if (!directLink) return 'This item is not directly linked to a Library entry.';
  if (fullReadOnly) return 'Detaching is unavailable in read-only mode.';
  if (blocked) return 'Resolve or wait for the pending save before detaching.';
  return '';
}

function buildStudioPermission({
  isClasses,
  isLeaf,
  mode,
  effectivelyLinked,
  hasMaterializedContent,
  workspaceReadOnly,
  classReadOnly,
  blocked,
  fullReadOnly,
  allowPendingStudioEdit,
  canMutateContext
}) {
  if (!isLeaf) {
    return {visible: false, mode: null, label: '', enabled: false, readOnly: true, reason: ''};
  }
  // Library linked children are bare references without materialized snapshots.
  if (!isClasses && effectivelyLinked) {
    return {
      visible: false,
      mode: null,
      label: '',
      enabled: false,
      readOnly: true,
      reason: 'Open the linked Library source to view or edit this item.'
    };
  }
  const studioMode = mode === NODE_MODES.READ_WRITE ? 'edit' : 'view';
  const label = studioMode === 'edit' ? 'Edit in Studio' : 'View in Studio';
  if (studioMode === 'edit') {
    const studioCanEdit = canMutateContext || (allowPendingStudioEdit && !fullReadOnly && !effectivelyLinked);
    let reason = '';
    if (!studioCanEdit) {
      if (workspaceReadOnly) {
        reason = isClasses
          ? 'This Classes tab is read-only. Use the active Classes editor tab to edit in Studio.'
          : 'This Library tab is read-only. Use the active Library editor tab to edit in Studio.';
      } else if (classReadOnly) {
        reason = 'Archived or ended classes are read-only.';
      } else if (blocked) {
        reason = isClasses
          ? 'Resolve the save issue for this class before editing in Studio.'
          : 'Resolve or wait for the pending save on this entry before editing in Studio.';
      }
    }
    return {visible: true, mode: 'edit', label, enabled: studioCanEdit, readOnly: false, reason};
  }
  if (isClasses && effectivelyLinked && !hasMaterializedContent) {
    return {
      visible: true,
      mode: 'view',
      label,
      enabled: false,
      readOnly: true,
      reason: 'The saved instructions are no longer available in this class.'
    };
  }
  return {visible: true, mode: 'view', label, enabled: true, readOnly: true, reason: ''};
}

function buildIndicator({activeLinkBoundary, controllingAncestor, kind, node}) {
  if (activeLinkBoundary) {
    return {
      type: 'linked',
      label: 'Linked · Open source',
      kind,
      libraryId: node?.library_id ?? null,
      explanation: `Directly linked to ${capitalize(kind)} Library.`
    };
  }
  if (controllingAncestor) {
    const ancestorKind = controllingAncestor.kind;
    const labelKind = capitalize(ancestorKind);
    const named = controllingAncestor.title ? ` "${controllingAncestor.title}"` : '';
    return {
      type: 'inherited-lock',
      label: `Locked · Linked ${labelKind}`,
      controllingKind: ancestorKind,
      controllingTitle: controllingAncestor.title,
      controllingLibraryId: controllingAncestor.libraryId,
      explanation: `Controlled by linked ${labelKind}${named}. Detach the ${ancestorKind} to edit here.`
    };
  }
  return null;
}

/**
 * Resolve effective permissions for an instructional tree node.
 * @param {{
 *   workspace?: string,
 *   kind?: string,
 *   node?: any,
 *   ancestors?: Array<{kind: string, node: any}>,
 *   isRoot?: boolean,
 *   workspaceReadOnly?: boolean,
 *   workspaceEditable?: boolean,
 *   classReadOnly?: boolean,
 *   classArchived?: boolean,
 *   blocked?: boolean,
 *   allowPendingStudioEdit?: boolean,
 *   lockedActivity?: boolean,
 *   hasMaterializedContent?: boolean,
 *   index?: number,
 *   siblingCount?: number
 * }} [context]
 */
export function resolveInstructionalPermissions(context = {}) {
  const {workspace, isClasses, kind, node, ancestors, isRoot} = instructionalContext(context);
  const {workspaceReadOnly, workspaceEditable, classReadOnly, classArchived, blocked, allowPendingStudioEdit, lockedActivity, hasMaterializedContent} = editingContext(context, isClasses, kind, node);
  const {directLink, controllingAncestor, hasLinkedAncestor, effectivelyLinked, activeLinkBoundary, inheritedLock, fullReadOnly, mode} = linkContext(node, ancestors, workspaceReadOnly, workspaceEditable, classReadOnly);
  const canMutateContext = !fullReadOnly && !blocked;
  const canMutateWorkspace = !workspaceReadOnly && workspaceEditable && !blocked;
  const isLeaf = kind === 'lesson' || kind === 'assignment';
  const isLibraryRoot = !isClasses && isRoot;

  const studio = buildStudioPermission({
    isClasses,
    isLeaf,
    mode,
    effectivelyLinked,
    hasMaterializedContent,
    workspaceReadOnly,
    classReadOnly,
    blocked,
    fullReadOnly,
    allowPendingStudioEdit,
    canMutateContext
  });

  const {canRename, canAddChild, canReorder, canMoveUp, canMoveDown} = treeActions(context, {canMutateContext, isClasses, kind, effectivelyLinked, mode, blocked, isRoot, hasLinkedAncestor});
  const {canDelete, canDuplicate, canAddToLibrary} = copyAndDeleteActions({isClasses, kind, canMutateWorkspace, classArchived, hasLinkedAncestor, canMutateContext, lockedActivity, isRoot, effectivelyLinked});
  const showDetach = !isLibraryRoot && activeLinkBoundary;
  const canDetach = showDetach && canMutateContext;
  const detachDisabledReason = buildDetachDisabledReason({
    directLink,
    controllingAncestor,
    fullReadOnly,
    blocked,
    isLibraryRoot
  });

  const {canEditSchedule, canEditPublication, canEditGracePeriod, canEditStudentAccess, canEditAccommodations, canEditResponseFormatOverride, canEditClassSettings, canOpenMetadataDialog} = metadataActions(isClasses, kind, canMutateContext, effectivelyLinked);
  const controllingBoundary = controllingAncestor || (directLink ? normalizeAncestor({kind, node}) : null);

  return {
    workspace,
    kind,
    mode,
    directLink,
    hasLinkedAncestor,
    effectivelyLinked,
    activeLinkBoundary,
    inheritedLock,
    fullReadOnly,
    controllingAncestor,
    controllingBoundary,
    indicator: buildIndicator({activeLinkBoundary, controllingAncestor, kind, node}),
    studio,
    actions: {
      canViewContent: studio.visible && studio.enabled,
      canEditContent: studio.mode === 'edit' && studio.enabled,
      canRename,
      canAddChild,
      canReorder,
      canMoveUp,
      canMoveDown,
      canDelete,
      canDuplicate,
      canAddToLibrary,
      showDetach,
      canDetach,
      canEditSchedule,
      canEditPublication,
      canEditGracePeriod,
      canEditStudentAccess,
      canEditAccommodations,
      canEditResponseFormatOverride,
      canEditClassSettings,
      canOpenMetadataDialog
    },
    reasons: {
      studio: studio.reason,
      detach: detachDisabledReason
    }
  };
}

/**
 * Count the immediate transition impact of detaching a directly linked node.
 * Derived directly from the live tree so counts never become stale or misleading.
 * @param {any} node
 * @returns {{ownedCount: number, independentLinkedCount: number}}
 */
export function describeDetachTransition(node) {
  let ownedCount = 0;
  let independentLinkedCount = 0;
  const walk = container => {
    const children = [
      ...(Array.isArray(container?.units) ? container.units : []),
      ...(Array.isArray(container?.items) ? container.items : Array.isArray(container?.content_items) ? container.content_items : [])
    ];
    for (const child of children) {
      if (isDirectLink(child)) {
        independentLinkedCount += 1;
        // Nested children inside an independently linked subtree remain controlled
        // by that subtree until it is detached separately.
      } else {
        ownedCount += 1;
        walk(child);
      }
    }
  };
  walk(node);
  return {ownedCount, independentLinkedCount};
}

/**
 * Format a clear teacher-facing confirmation prompt before detaching a linked node.
 * @param {string} kind
 * @param {any} node
 * @param {{workspace?: string}} [options]
 * @returns {string}
 */
export function formatDetachConfirmation(kind, node, {workspace = 'classes'} = {}) {
  const title = String(node?.title || node?.name || kind || 'this item').trim();
  const scope = workspace === 'classes' ? 'this class' : 'this template';
  const {ownedCount, independentLinkedCount} = describeDetachTransition(node);
  const details = [
    `This ${kind} will become an independent copy in ${scope}. Changes in the Library will no longer update it.`
  ];
  if (ownedCount > 0) {
    details.push(`${ownedCount} included item${ownedCount === 1 ? '' : 's'} will become editable here.`);
  }
  if (independentLinkedCount > 0) {
    details.push(`${independentLinkedCount} independently linked child item${independentLinkedCount === 1 ? '' : 's'} will remain linked and can be detached separately.`);
  }
  return `Detach "${title}" from the Library?\n\n${details.join(' ')}`;
}

function instructionalContext(context) {
  const workspace = INSTRUCTIONAL_WORKSPACES.has(context.workspace) ? context.workspace : 'classes';
  const isClasses = workspace === 'classes';
  const kind = NODE_KINDS.has(context.kind) ? context.kind : (context.node?.library_type || context.node?.type || 'class');
  const node = context.node || null;
  const ancestors = Array.isArray(context.ancestors) ? context.ancestors : [];
  const isRoot = context.isRoot !== undefined ? Boolean(context.isRoot) : ancestors.length === 0;
  return {workspace, isClasses, kind, node, ancestors, isRoot};
}

function editingContext(context, isClasses, kind, node) {
  const workspaceReadOnly = Boolean(context.workspaceReadOnly);
  const workspaceEditable = context.workspaceEditable !== undefined ? Boolean(context.workspaceEditable) : !workspaceReadOnly;
  const classReadOnly = isClasses && Boolean(context.classReadOnly);
  const classArchived = isClasses && Boolean(context.classArchived);
  const blocked = Boolean(context.blocked);
  const allowPendingStudioEdit = isClasses && kind === 'assignment' && Boolean(context.allowPendingStudioEdit);
  const lockedActivity = isClasses && kind === 'assignment' && Boolean(context.lockedActivity);
  const hasMaterializedContent = context.hasMaterializedContent !== undefined
    ? Boolean(context.hasMaterializedContent)
    : Array.isArray(node?.comments);
  return {workspaceReadOnly, workspaceEditable, classReadOnly, classArchived, blocked, allowPendingStudioEdit, lockedActivity, hasMaterializedContent};
}

function linkContext(node, ancestors, workspaceReadOnly, workspaceEditable, classReadOnly) {
  const directLink = isDirectLink(node);
  const controllingAncestor = findControllingLinkedAncestor(ancestors);
  const hasLinkedAncestor = Boolean(controllingAncestor);
  const effectivelyLinked = directLink || hasLinkedAncestor;
  const activeLinkBoundary = directLink && !hasLinkedAncestor;
  const inheritedLock = hasLinkedAncestor;

  const fullReadOnly = workspaceReadOnly || !workspaceEditable || classReadOnly;
  const mode = fullReadOnly
    ? NODE_MODES.READ_ONLY
    : effectivelyLinked
      ? NODE_MODES.LINKED
      : NODE_MODES.READ_WRITE;
  return {directLink, controllingAncestor, hasLinkedAncestor, effectivelyLinked, activeLinkBoundary, inheritedLock, fullReadOnly, mode};
}

function treeActions(context, {canMutateContext, isClasses, kind, effectivelyLinked, mode, blocked, isRoot, hasLinkedAncestor}) {
  const canRename = canMutateContext && (isClasses && kind === 'class' || !effectivelyLinked);
  const canAddChild = (kind === 'class' || kind === 'unit') && mode === NODE_MODES.READ_WRITE && !blocked;
  const canReorder = isClasses
    ? canAddChild
    : !isRoot && canMutateContext && !hasLinkedAncestor;

  const index = Number.isInteger(context.index) ? context.index : -1;
  const siblingCount = Number.isInteger(context.siblingCount) ? context.siblingCount : 0;
  const canMoveUp = canReorder && index > 0;
  const canMoveDown = canReorder && siblingCount > 0 && index >= 0 && index < siblingCount - 1;
  return {canRename, canAddChild, canReorder, canMoveUp, canMoveDown};
}

function copyAndDeleteActions({isClasses, kind, canMutateWorkspace, classArchived, hasLinkedAncestor, canMutateContext, lockedActivity, isRoot, effectivelyLinked}) {
  const canDelete = isClasses
    ? (kind === 'class'
      ? canMutateWorkspace && !classArchived && !hasLinkedAncestor
      : canMutateContext && !hasLinkedAncestor && !lockedActivity)
    : (isRoot ? canMutateContext : canMutateContext && !hasLinkedAncestor);

  const canDuplicate = isClasses
    ? kind === 'class' && canMutateWorkspace
    : (isRoot ? canMutateContext : canMutateContext && !effectivelyLinked);

  const canAddToLibrary = isClasses
    ? (kind === 'class' ? canMutateWorkspace : canMutateContext && !effectivelyLinked)
    : (!isRoot && canMutateContext && !effectivelyLinked);
  return {canDelete, canDuplicate, canAddToLibrary};
}

function metadataActions(isClasses, kind, canMutateContext, effectivelyLinked) {
  const canEditSchedule = isClasses && canMutateContext;
  const canEditPublication = isClasses && canMutateContext;
  const canEditGracePeriod = isClasses && kind === 'assignment' && canMutateContext;
  const canEditStudentAccess = isClasses && (kind === 'class' || kind === 'assignment') && canMutateContext;
  const canEditAccommodations = isClasses && kind === 'assignment' && canMutateContext;
  const canEditResponseFormatOverride = isClasses && kind === 'assignment' && canMutateContext;
  const canEditClassSettings = isClasses && kind === 'class' && canMutateContext;
  const canOpenMetadataDialog = isClasses
    ? canMutateContext
    : canMutateContext && !effectivelyLinked;
  return {canEditSchedule, canEditPublication, canEditGracePeriod, canEditStudentAccess, canEditAccommodations, canEditResponseFormatOverride, canEditClassSettings, canOpenMetadataDialog};
}
