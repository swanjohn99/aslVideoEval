// Breadcrumb visibility is a teaching-side display preference, not an access rule.
export function visibleBreadcrumbClasses(classes) {
  return classes.filter(course => course.relationship !== 'teaching' || !course.breadcrumb_hidden);
}
export function visibleBreadcrumbUnits(course) {
  if (!course) return [];
  if (course.relationship !== 'teaching') return course.units || [];
  return course.breadcrumb_hidden ? [] : (course.units || []).filter(unit => !unit.breadcrumb_hidden);
}
