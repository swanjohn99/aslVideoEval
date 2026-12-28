// Pure, JSON-native per-class projections for Student Studio and Teacher Studio.
// Uses canonical Comment and Annotation projections. No browser or Worker I/O.
import {publicAssessment} from './instructional-content.js';
import {own} from './contracts.js';
import {participationWindow, scheduleStatus} from './scheduling.js';
import {
  collectRecordAssetIds,
  projectAnnotationForStudent,
  projectCommentForStudent
} from './studio-records.js';

const arrays = v => Array.isArray(v) ? v : [];

export function hasClassEnded(course, now = Date.now()) {
  return Boolean(course && course.publication_state !== 'draft' && course.ends_at != null && course.ends_at <= now);
}

export function* openPublishedAssignments(course, now = Date.now()) {
  for (const unit of arrays(course?.units)) {
    if (unit?.publication_state !== 'published') continue;
    for (const item of arrays(unit.items)) {
      if (item?.type !== 'assignment' || item.publication_state !== 'published') continue;
      const {start, end, cutoff} = participationWindow(course, unit, item);
      const status = scheduleStatus({start, due: end, cutoff}, now);
      if (status === 'open' || status === 'late') yield {unitId: unit.id, itemId: item.id, cutoff};
    }
  }
}

export function isInactiveClass(course, now = Date.now()) {
  if (!hasClassEnded(course, now)) return false;
  return openPublishedAssignments(course, now).next().done;
}

function projectStudentItem(item) {
  if (!item || item.publication_state !== 'published') return null;
  const base = {
    id: item.id,
    type: item.type,
    title: item.title,
    publication_state: 'published',
    starts_at: item.starts_at ?? null,
    ends_at: item.ends_at ?? null
  };
  if (own(item, 'comments') && Array.isArray(item.comments)) {
    base.comments = item.comments
      .map(c => projectCommentForStudent(c))
      .filter(Boolean);
  }
  if (own(item, 'annotations') && Array.isArray(item.annotations)) {
    base.annotations = item.annotations
      .map(a => projectAnnotationForStudent(a))
      .filter(Boolean);
  }
  if (own(item, 'start_origin')) base.start_origin = item.start_origin;
  if (own(item, 'end_origin')) base.end_origin = item.end_origin;
  if (item.type === 'lesson') {
    base.comments_private = Boolean(item.comments_private);
  }
  if (item.type === 'assignment') {
    base.group_id = item.group_id;
    base.version = item.version;
    base.predecessor_id = item.predecessor_id ?? null;
    base.grace_days = item.grace_days ?? 0;
    base.closes_at = item.closes_at ?? null;
    base.close_origin = item.close_origin ?? null;
    base.definition_revision = item.definition_revision;
    if (item.source_deleted === true) base.source_deleted = true;
    if (own(item, 'assessment') && item.assessment != null) {
      base.assessment = publicAssessment(item.assessment);
    }
  }
  return base;
}

function projectStudentUnit(unit) {
  if (!unit || unit.publication_state !== 'published') return null;
  const result = {
    id: unit.id,
    title: unit.title,
    publication_state: 'published',
    starts_at: unit.starts_at ?? null,
    ends_at: unit.ends_at ?? null,
    items: arrays(unit.items).map(projectStudentItem).filter(Boolean)
  };
  if (own(unit, 'start_origin')) result.start_origin = unit.start_origin;
  if (own(unit, 'end_origin')) result.end_origin = unit.end_origin;
  return result;
}

// Sanitized student-facing class document.
// Returns null for draft classes; strips drafts, teacher private notes, favorites/tags.
export function projectStudentClass(course) {
  if (!course || course.publication_state !== 'published') return null;
  const result = {
    id: course.id,
    title: course.title,
    publication_state: 'published',
    starts_at: course.starts_at ?? null,
    ends_at: course.ends_at ?? null,
    timezone: course.timezone,
    deadline_time: course.deadline_time,
    units: arrays(course.units).map(projectStudentUnit).filter(Boolean)
  };
  for (const key of ['allow_video_comments', 'allow_text_comments', 'video_retention_days', 'allow_content_export']) {
    if (own(course, key)) result[key] = course[key];
  }
  if (own(course, 'start_origin')) result.start_origin = course.start_origin;
  if (own(course, 'end_origin')) result.end_origin = course.end_origin;
  return result;
}

export function filterTeacherStudioClasses(classes) {
  return arrays(classes)
    .filter(c => c && c.publication_state === 'published')
    .map(c => ({
      ...c,
      units: arrays(c.units)
        .filter(u => u && u.publication_state === 'published')
        .map(u => ({
          ...u,
          items: arrays(u.items).filter(i => i && i.publication_state === 'published')
        }))
    }));
}

// Extracts deduplicated, sorted published asset and rich-text attachment IDs
// from a projected student class document.
export function collectStudentAssetIds(studentCourse) {
  if (!studentCourse || studentCourse.publication_state !== 'published') return [];
  const ids = new Set();
  for (const unit of arrays(studentCourse.units)) {
    if (!unit || unit.publication_state !== 'published') continue;
    for (const item of arrays(unit.items)) {
      if (!item || item.publication_state !== 'published') continue;
      for (const id of collectRecordAssetIds(item.comments, {publishedOnly: true})) ids.add(id);
      for (const id of collectRecordAssetIds(item.annotations, {publishedOnly: true})) ids.add(id);
    }
  }
  return [...ids].sort();
}

export function validateStudentClass(course) {
  if (!course || typeof course !== 'object' || Array.isArray(course)) {
    throw new Error('Invalid student class document');
  }
  if (typeof course.id !== 'string' || !course.id.trim()) throw new Error('Invalid student class ID');
  if (typeof course.title !== 'string' || !course.title.trim()) throw new Error('Invalid student class title');
  if (course.publication_state !== 'published') throw new Error('Student class must be published');
  if (!Array.isArray(course.units)) throw new Error('Invalid student class units');
  for (const unit of course.units) {
    if (!unit || typeof unit !== 'object' || typeof unit.id !== 'string' || !unit.id.trim() || !Array.isArray(unit.items)) {
      throw new Error('Invalid student unit');
    }
    for (const item of unit.items) {
      if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !item.id.trim() ||
        (item.type !== 'lesson' && item.type !== 'assignment')) {
        throw new Error('Invalid student item');
      }
    }
  }
  return course;
}
