// One ordering model for every assignment in the teacher Studio sidebar.
// Quiz summary entries have the same assignment grouping and activity priority
// as video submissions, but keep their own rendering and navigation.
const time = value => {
  const result = Number(value);
  return Number.isFinite(result) && result > 0 ? result : 0;
};

export function sortTeacherSidebarEntries({submissions = [], quizAssignments = [], activeAssignmentId = null, assignmentLabel = id => id} = {}) {
  const entries = [
    ...submissions.map(item => ({type: item.notSubmitted ? 'missing' : 'submission', item})),
    ...quizAssignments.filter(item => Number(item.quiz_question_count || 0) > 0 || item.text_response_required&&!submissions.some(row=>row.assignment_id===item.id))
      .map(item => ({type: 'quiz', item})),
  ];
  const assignmentId = entry => String(entry.type === 'quiz' ? entry.item.id : entry.item.assignment_id || '');
  const activity = entry => time(entry.type === 'quiz'
    ? entry.item.quiz_latest_activity_at
    : (entry.item.activity_at || entry.item.created_at));
  const latestByAssignment = new Map();
  for (const entry of entries) {
    const id = assignmentId(entry);
    latestByAssignment.set(id, Math.max(latestByAssignment.get(id) || 0, activity(entry)));
  }
  const activeId = String(activeAssignmentId || '');
  entries.sort((a, b) => {
    const idA = assignmentId(a), idB = assignmentId(b);
    if (idA !== idB) {
      if (activeId && idA === activeId) return -1;
      if (activeId && idB === activeId) return 1;
      const byActivity = (latestByAssignment.get(idB) || 0) - (latestByAssignment.get(idA) || 0);
      if (byActivity) return byActivity;
      const labelA = String(assignmentLabel(idA) || idA);
      const labelB = String(assignmentLabel(idB) || idB);
      return labelA.localeCompare(labelB, undefined, {numeric: true, sensitivity: 'base'})
        || idA.localeCompare(idB);
    }
    // Preserve newest-first ordering within an assignment for both quiz
    // responses and submitted videos. An empty quiz remains a single entry.
    return activity(b) - activity(a)
      || (a.type === 'quiz' ? -1 : 0) - (b.type === 'quiz' ? -1 : 0)
      || String(a.item.id).localeCompare(String(b.item.id));
  });
  return entries;
}
