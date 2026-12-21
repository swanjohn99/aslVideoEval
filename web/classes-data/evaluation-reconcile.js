// Pure reconciliation planner for accepted teacher class updates in an open
// Evaluation tab. Preserves selection, playback, unsaved feedback, recordings,
// and replies while safely handling accepted updates, unpublishing, and deletion.

export function findPublishedAssignmentInClasses(classes, assignmentId) {
  if (!assignmentId) return null;
  for (const course of classes || []) {
    for (const unit of course?.units || []) {
      const assignment = (unit?.assignments || []).find(item => item?.id === assignmentId);
      if (assignment) return {course, unit, assignment};
    }
  }
  return null;
}

export function buildEvaluationAssignmentEntry(assignment) {
  return {
    ...assignment,
    asset_id: assignment.video_asset_id || assignment.asset_id || null,
    description: assignment.description_rich || assignment.description || [],
    is_assignment: true,
    comments_private: true,
    class_blobs: true
  };
}

function resolveFallbackContext(classes, currentClassId) {
  const list = Array.isArray(classes) ? classes : [];
  const existing = currentClassId ? list.find(course => course?.id === currentClassId) || null : null;
  const chosen = existing || list[0] || null;
  return {
    classId: chosen?.id || null,
    unitId: chosen?.units?.[0]?.id || null
  };
}

function removalPlan({kind, label, busy, fallbackContext}) {
  if (busy) {
    return {
      action: 'defer-removed',
      kind,
      fallbackContext,
      notice: `This ${label} was removed or unpublished. Finish or discard your unsaved work before leaving.`
    };
  }
  return {
    action: 'clear-removed',
    kind,
    fallbackContext,
    notice: `This ${label} is no longer published or available in Evaluation.`
  };
}

function reconcileLessonTarget(classes, lessons, current, fallbackContext) {
  const lesson = current.lessonId ? lessons.find(item => item?.id === current.lessonId) || null : null;
  const course = lesson ? classes.find(item => item?.id === lesson.class_id) || null : null;
  const unit = course ? (course.units || []).find(item => item?.id === lesson.unit_id) || null : null;
  if (lesson && course && unit) {
    return {action: 'update-in-place', kind: 'lesson', entry: lesson, lesson, context: {course, unit}};
  }
  return removalPlan({kind: 'lessons', label: 'lesson', busy: current.busy, fallbackContext});
}

function reconcileAssignmentTarget(classes, current, fallbackContext) {
  const found = findPublishedAssignmentInClasses(classes, current.assignmentId);
  if (found?.assignment) {
    return {
      action: 'update-in-place',
      kind: 'assignment',
      entry: buildEvaluationAssignmentEntry(found.assignment),
      context: {course: found.course, unit: found.unit}
    };
  }
  return removalPlan({kind: 'assignments', label: 'assignment', busy: current.busy, fallbackContext});
}

/** @param {{teacherData?: any, current?: any}} [options] */
export function reconcileEvaluationTeacherUpdate({teacherData, current = {}} = {}) {
  const classes = Array.isArray(teacherData?.classes_teaching) ? teacherData.classes_teaching : [];
  const lessons = Array.isArray(teacherData?.unit_lessons) ? teacherData.unit_lessons : [];
  const fallbackContext = resolveFallbackContext(classes, current.classId);

  if (!current.hasDiscussion) {
    const classRemoved = Boolean(current.classId) && !classes.some(course => course?.id === current.classId);
    if (classRemoved && !current.busy) {
      return removalPlan({
        kind: current.studioKind === 'lessons' ? 'lessons' : 'assignments',
        label: 'class',
        busy: false,
        fallbackContext
      });
    }
    return {action: 'refresh-list', fallbackContext};
  }

  if (current.studioKind === 'lessons' || current.hasUnitContext) {
    return reconcileLessonTarget(classes, lessons, current, fallbackContext);
  }
  if (current.assignmentId) {
    return reconcileAssignmentTarget(classes, current, fallbackContext);
  }
  return {action: 'refresh-list', fallbackContext};
}
