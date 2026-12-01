const finite = value => value === null || value === undefined || value === '' ? null :
  Number.isFinite(Number(value)) ? Number(value) : null;

export function classCategory(course, now = Date.now()) {
  const start = finite(course?.starts_at), end = finite(course?.ends_at);
  if (start !== null && now < start) return 'future';
  if (end !== null && now >= end) return 'past';
  return 'current';
}

export function effectiveUnitStart(course, unit) {
  const values = [finite(course?.starts_at), finite(unit?.starts_at)].filter(value => value !== null);
  return values.length ? Math.max(...values) : null;
}

export function effectiveLessonStart(course, unit, lesson) {
  const values = [effectiveUnitStart(course, unit), finite(lesson?.starts_at)].filter(value => value !== null);
  return values.length ? Math.max(...values) : null;
}

export function effectiveAssignmentClose(course, assignment) {
  if(assignment?.content_lifecycle_active||course?.content_lifecycle_active)return finite(assignment?.closes_at);
  const ends=[finite(assignment?.closes_at),finite(course?.ends_at ?? assignment?.class_ends_at)].filter(value=>value!==null);
  return ends.length?Math.min(...ends):null;
}

export function assignmentVisibility(course, assignment, now = Date.now()) {
  const marker = finite(assignment?.release_at);
  const parent = effectiveUnitStart({starts_at:course?.starts_at ?? assignment?.class_starts_at},{starts_at:assignment?.unit_starts_at});
  const releaseAt = marker === null ? null : Math.max(marker,parent ?? 0);
  return {released: releaseAt !== null, visible: releaseAt !== null && now >= releaseAt,
    release_at: releaseAt, scheduled: releaseAt !== null && now < releaseAt};
}

export function studentResponsePolicy(course, assignment, now = Date.now()) {
  const visibility = assignmentVisibility(course, assignment, now);
  const closesAt = effectiveAssignmentClose(course, assignment);
  const closed = closesAt !== null && now >= closesAt;
  return {...visibility, closes_at: closesAt, closes_at_inherited: !assignment?.content_lifecycle_active && !course?.content_lifecycle_active && finite(assignment?.closes_at) === null,
    closed, can_submit: visibility.visible && !closed && !assignment?.closure_locked,
    reason: !visibility.visible ? (visibility.released ? 'not_released_yet' : 'unreleased') : closed ? 'closed' : assignment?.closure_locked ? 'closure_locked' : null};
}

export function timingAdvisories(course, assignment) {
  const start = finite(course?.starts_at), end = finite(course?.ends_at);
  const release = finite(assignment?.schedule_starts_at ?? (assignment?.release_at===-1?null:assignment?.release_at)), close = finite(assignment?.closes_at);
  const warnings = [];
  if (release !== null && start !== null && release < start)
    warnings.push({code:'RELEASE_BEFORE_CLASS',message:'The assignment is available before the class starts.'});
  if (release !== null && end !== null && release >= end)
    warnings.push({code:'RELEASE_AFTER_CLASS',message:'The assignment becomes available after the class ends.'});
  if (close !== null && end !== null && close > end)
    warnings.push({code:'CLOSE_AFTER_CLASS',message:'The assignment closes after the class ends.'});
  if (close !== null && start !== null && close <= start)
    warnings.push({code:'CLOSE_BEFORE_CLASS',message:'The assignment closes before the class starts.'});
  return warnings;
}

export const assignmentVisibleSQL = (assignmentAlias='a') =>
  `${assignmentAlias}.release_at IS NOT NULL AND MAX(${assignmentAlias}.release_at,COALESCE((SELECT MAX(COALESCE(u.starts_at,0),COALESCE(c.starts_at,0)) FROM units u JOIN classes c ON c.id=u.class_id WHERE u.id=${assignmentAlias}.unit_id),0))<=?`;
