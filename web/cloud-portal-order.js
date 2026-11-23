// The class dashboard is newest-first; the studio keeps its own ordering.
const descending = (entries, field) => [...entries].sort((a, b) =>
  (Number(b[field]) || 0) - (Number(a[field]) || 0));

export function orderClassesNewestFirst(classes) {
  return descending(classes, 'created_at').map(course => ({
    ...course,
    units: descending(course.units, 'position').map(unit => ({
      ...unit,
      lessons: descending(unit.lessons||[], 'position'),
      assignments: descending(unit.assignments, 'position'),
    })),
  }));
}
