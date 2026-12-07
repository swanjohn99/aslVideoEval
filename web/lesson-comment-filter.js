// Presentation only: the server has already enforced comment visibility.
export function commentMatchesFilter(comment, filter, isTeacher, userId) {
  if (filter === 'mine') return comment.author_id === userId;
  if (filter === 'other_role') return Boolean(comment.is_teacher) !== Boolean(isTeacher);
  return filter === 'all';
}

function compareChronological(a, b) {
  const ta = a.timestamp == null ? Number.POSITIVE_INFINITY : Number(a.timestamp);
  const tb = b.timestamp == null ? Number.POSITIVE_INFINITY : Number(b.timestamp);
  if (ta !== tb) return ta - tb;
  if ((a.created_at || 0) !== (b.created_at || 0)) return (a.created_at || 0) - (b.created_at || 0);
  return String(a.id || '').localeCompare(String(b.id || ''));
}

function compareCreatedAt(a, b) {
  if ((a.created_at || 0) !== (b.created_at || 0)) return (a.created_at || 0) - (b.created_at || 0);
  return String(a.id || '').localeCompare(String(b.id || ''));
}

export function sortAndFilterThreadComments(
  comments,
  {filter = 'all', sortMode = 'chronological', isTeacher = false, userId = null} = {}
) {
  const list = Array.isArray(comments) ? comments : [];
  const filtered = list.filter(item => commentMatchesFilter(item, filter, isTeacher, userId));
  const hiddenByStudent = new Map();

  if (sortMode !== 'assignment_first' && sortMode !== 'by_student') {
    const prompts = filtered.filter(item => item.is_prompt);
    const rest = filtered.filter(item => !item.is_prompt).sort(compareChronological);
    return {items: [...prompts, ...rest], hiddenByStudent};
  }

  const teacherItems = [
    ...filtered.filter(item => item.is_prompt),
    ...filtered.filter(item => !item.is_prompt && item.is_teacher).sort(compareChronological)
  ];

  const byStudent = new Map();
  for (const item of filtered) {
    if (item.is_prompt || item.is_teacher) continue;
    const key = String(item.author_id || '');
    if (!byStudent.has(key)) {
      byStudent.set(key, {
        student_id: key,
        student_name: String(item.author_name || 'Student'),
        items: []
      });
    }
    byStudent.get(key).items.push(item);
  }

  const sortedGroups = [...byStudent.values()].sort(
    (a, b) =>
      a.student_name.localeCompare(b.student_name, undefined, {sensitivity: 'base', numeric: true}) ||
      a.student_id.localeCompare(b.student_id)
  );

  const studentItems = [];
  for (const group of sortedGroups) {
    const ordered = [...group.items].sort(compareCreatedAt);
    if (sortMode === 'assignment_first') {
      const firstResponse = ordered[0] || null;
      const firstVideo = ordered.find(item => Boolean(item.asset_id)) || null;
      const selected = [];
      if (firstResponse) selected.push(firstResponse);
      if (firstVideo && firstVideo.id !== firstResponse?.id) selected.push(firstVideo);
      const hiddenCount = ordered.length - selected.length;
      if (hiddenCount > 0) hiddenByStudent.set(group.student_id, hiddenCount);
      studentItems.push(...selected);
    } else {
      studentItems.push(...ordered);
    }
  }

  return {items: [...teacherItems, ...studentItems], hiddenByStudent};
}
