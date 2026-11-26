// Visit-local navigation: identifiers only, never authorization or persisted state.
export function createStudioNavigation() {
  const selections = new Map(), positions = new Map();
  const key = (scope, context, kind) => JSON.stringify([scope, context?.classId, context?.unitId, kind]);
  return {
    remember(scope, context, kind, selection) {
      if (context?.unitId && selection?.itemId) selections.set(key(scope, context, kind), {...selection});
    },
    resolve(scope, context, kind, ids, submissions = [], restore = true) {
      const k = key(scope, context, kind);
      const previous = restore ? selections.get(k) : null;
      const itemId = ids.includes(previous?.itemId) ? previous.itemId : ids[0] || null;
      if (previous && !ids.includes(previous.itemId)) selections.delete(k);
      const eligible = submissions.filter(row => row.assignment_id === itemId);
      const submissionId = kind === 'assignments' ? (eligible.find(row => row.id === previous?.submissionId)?.id || eligible[0]?.id || null) : null;
      return {kind, ...context, itemId, submissionId};
    },
    prune(valid) {
      for (const [k, selection] of selections) {
        const [scope, classId, unitId, kind] = JSON.parse(k);
        if (!valid({scope, classId, unitId, kind, ...selection})) selections.delete(k);
      }
    },
    savePosition(scope, kind, value) { positions.set(JSON.stringify([scope, kind]), value); },
    position(scope, kind) { return positions.get(JSON.stringify([scope, kind])); },
    clear() { selections.clear(); positions.clear(); }
  };
}
export function captureListPosition(list) {
  const top = list.getBoundingClientRect().top;
  const entry = [...list.querySelectorAll('[data-entry-id]')].find(node => node.getBoundingClientRect().bottom > top);
  return {scrollTop:list.scrollTop, anchorEntryId:entry?.dataset.entryId, anchorOffset:entry ? entry.getBoundingClientRect().top - top : 0};
}
export function restoreListPosition(list, position) {
  if (!position) return;
  list.scrollTop = position.scrollTop;
  const anchor = [...list.querySelectorAll('[data-entry-id]')].find(node => node.dataset.entryId === position.anchorEntryId);
  if (anchor) list.scrollTop += anchor.getBoundingClientRect().top - list.getBoundingClientRect().top - position.anchorOffset;
}
