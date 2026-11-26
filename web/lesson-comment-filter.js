// Presentation only: the server has already enforced comment visibility.
export function commentMatchesFilter(comment, filter, isTeacher, userId) {
  if (filter === 'mine') return comment.author_id === userId;
  if (filter === 'other_role') return Boolean(comment.is_teacher) !== Boolean(isTeacher);
  return filter === 'all';
}
