import {
  PROTOCOL_VERSION,
  fail,
  keys,
  object,
  id,
  integer,
  string,
  bool,
  oneOf,
  array,
  uniqueIds,
  nullable,
  own,
  canonicalJson,
  hashJson,
  digest
} from './contracts.js';
import {validateInstructionalContent, validateResponseModeOverride} from './instructional-content.js';
import {validateScheduleHierarchy, participationWindow} from './scheduling.js';
import {instructionSnapshot as protectedAssignmentBody} from './protected-instructions.js';
import {
  validateAnnotation,
  validateAnnotationTarget,
  validateComment
} from './studio-records.js';

export function newEntityId() {
  return globalThis.crypto.randomUUID();
}

const state = v => oneOf(v, ['draft', 'published'], 'publication state');
const timestamp = v => nullable(v, x => integer(x, 'UTC milliseconds'));
const required = ['id', 'title', 'publication_state', 'starts_at', 'ends_at'];
const originFields = ['start_origin', 'end_origin'];
const classFields = [...required, 'revision', 'timezone', 'deadline_time', 'tags', 'favorite'];
const itemFields = [...required, 'type'];
const assignmentFields = ['group_id', 'version', 'predecessor_id', 'grace_days', 'closes_at', 'close_origin', 'definition_revision'];
const libraryLinkFields = ['library_id', 'reuse_mode', 'source', 'template_slot_id', 'source_chain', 'source_deleted'];
const protectedAssignmentFields = ['assignment_metadata', 'assessment', 'comments', 'annotations'];
const additionalAssignmentFields = [
  ...protectedAssignmentFields,
  'quiz_mode',
  'expected_response_format',
  'response_mode_override',
  ...libraryLinkFields
];
const lessonOptionalFields = [...originFields, 'comments_private', 'comments', 'annotations', ...libraryLinkFields];

function core(v) {
  id(v.id);
  string(v.title);
  if (!v.title.trim()) fail('Empty title');
  state(v.publication_state);
  timestamp(v.starts_at);
  timestamp(v.ends_at);
  for (const key of originFields) if (own(v, key)) nullable(v[key], string);
}

function validateLibraryLinkFields(v) {
  if (own(v, 'library_id')) nullable(v.library_id, id);
  if (own(v, 'reuse_mode')) nullable(v.reuse_mode, x => oneOf(x, ['link', 'copy'], 'reuse_mode'));
  if (own(v, 'source')) nullable(v.source, s => canonicalJson(s));
  if (own(v, 'template_slot_id')) nullable(v.template_slot_id, id);
  if (own(v, 'source_chain')) nullable(v.source_chain, arr => array(arr, x => id(x, 'source_chain entry'), 'source_chain'));
  if (own(v, 'source_deleted')) bool(v.source_deleted, 'source_deleted');
}

function classHeader(v) {
  keys(
    v,
    classFields,
    [...originFields, 'allow_video_comments', 'allow_text_comments', 'video_retention_days', 'allow_content_export', 'synced_library_revision', ...libraryLinkFields],
    'class'
  );
  core(v);
  integer(v.revision);
  if (own(v, 'video_retention_days')) oneOf(v.video_retention_days, [60, 90, 180, 365, 730], 'retention days');
  for (const key of ['allow_video_comments', 'allow_text_comments', 'allow_content_export']) {
    if (own(v, key)) bool(v[key], key);
  }
  if (own(v, 'synced_library_revision')) nullable(v.synced_library_revision, x => integer(x, 'synced_library_revision'));
  validateLibraryLinkFields(v);
  string(v.timezone);
  try {
    new Intl.DateTimeFormat('en-US', {timeZone: v.timezone});
  } catch {
    fail('Invalid IANA timezone', 'INVALID_SCHEDULE', {entity_ids: [v.id]});
  }
  if (typeof v.deadline_time !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v.deadline_time)) {
    fail('Invalid deadline time', 'INVALID_SCHEDULE', {entity_ids: [v.id]});
  }
  uniqueIds(v.tags);
  bool(v.favorite);
  return v;
}

function unitHeader(v) {
  keys(v, required, [...originFields, ...libraryLinkFields], 'unit');
  core(v);
  validateLibraryLinkFields(v);
  return v;
}

function validateItemInstructions(v, courseId) {
  const expectedOwner = {scope: 'class', classId: courseId, itemId: v.id};
  const comments = [];
  const seenCommentIds = new Set();
  if (own(v, 'comments')) {
    array(v.comments, c => {
      const validated = validateComment(c, {
        expectedOwner,
        allowedPurposes: ['instruction']
      });
      if (seenCommentIds.has(validated.id)) fail('Duplicate instruction Comment ID');
      seenCommentIds.add(validated.id);
      comments.push(validated);
    }, 'instruction comments', 500);
  }
  const seenAnnotationIds = new Set();
  if (own(v, 'annotations')) {
    const allowedPurposes = v.type === 'assignment' ? ['timedInstruction', 'quizQuestion'] : ['timedInstruction'];
    array(v.annotations, a => {
      const validated = validateAnnotation(a, {
        expectedOwner,
        allowedPurposes
      });
      if (seenAnnotationIds.has(validated.id)) fail('Duplicate instruction Annotation ID');
      seenAnnotationIds.add(validated.id);
      validateAnnotationTarget(validated, comments);
    }, 'instruction annotations', 500);
  }
}

function itemHeader(v, courseId) {
  object(v);
  oneOf(v.type, ['lesson', 'assignment'], 'item type');
  keys(
    v,
    v.type === 'assignment' ? [...itemFields, ...assignmentFields] : itemFields,
    v.type === 'assignment' ? [...originFields, ...additionalAssignmentFields] : lessonOptionalFields,
    'item'
  );
  core(v);
  if (v.type === 'lesson' && own(v, 'comments_private')) bool(v.comments_private, 'comments_private');
  validateItemInstructions(v, courseId);
  validateLibraryLinkFields(v);
  if (v.type === 'assignment' && own(v, 'quiz_mode')) {
    bool(v.quiz_mode, 'quiz_mode');
  }
  if (v.type === 'assignment' && own(v, 'expected_response_format')) {
    oneOf(v.expected_response_format, ['video', 'written', 'both', 'choice'], 'expected_response_format');
  }
  if (v.type === 'assignment' && own(v, 'response_mode_override')) {
    validateResponseModeOverride(v.response_mode_override);
  }
  validateInstructionalContent(v);
  if (v.type === 'assignment') {
    id(v.group_id);
    integer(v.version, 'version', 1);
    nullable(v.predecessor_id, id);
    integer(v.grace_days, 'grace days');
    timestamp(v.closes_at);
    nullable(v.close_origin, string);
    digest(v.definition_revision);
    for (const field of protectedAssignmentFields) if (own(v, field)) canonicalJson(v[field]);
  }
  return v;
}

export function protectedAssignmentSnapshot(item) {
  return canonicalJson(protectedAssignmentBody(item));
}

export async function definitionRevision(item) {
  return hashJson(protectedAssignmentBody(item));
}

export function* classRecords(course) {
  object(course);
  const {units, ...header} = course;
  array(units, () => {});
  yield {kind: 'class', parent_id: null, value: header};
  for (const unit of units) {
    object(unit);
    const {items, ...unitValue} = unit;
    array(items, () => {});
    yield {kind: 'unit', parent_id: course.id, value: unitValue};
    for (const item of items) yield {kind: 'item', parent_id: unit.id, value: item};
  }
}

async function verifyItemDefinition(v) {
  if (v.type === 'assignment' && await definitionRevision(v) !== v.definition_revision) {
    fail('Instruction definition hash mismatch', 'INVALID_DOCUMENT', {entity_ids: [v.id]});
  }
}

export async function* validateClass(records, {seen = new Set(), verifyDefinitions = true, clone = true} = {}) {
  let course = null;
  let unit = null;
  for await (const record of records) {
    keys(record, ['kind', 'parent_id', 'value']);
    const v = record.value;
    if (clone) canonicalJson(v);
    if (record.kind === 'class') {
      if (course || record.parent_id !== null) fail('Invalid class root');
      course = classHeader(v);
    } else if (record.kind === 'unit') {
      if (!course || record.parent_id !== course.id) fail('Unit parent mismatch');
      unit = unitHeader(v);
    } else if (record.kind === 'item') {
      if (!unit || record.parent_id !== unit.id) fail('Item parent or order mismatch');
      itemHeader(v, course.id);
      if (verifyDefinitions) await verifyItemDefinition(v);
    } else {
      fail('Unknown record kind');
    }
    if (seen.has(v.id)) fail('Duplicate entity ID', 'INVALID_DOCUMENT', {entity_ids: [v.id]});
    seen.add(v.id);
    yield clone ? JSON.parse(canonicalJson(record)) : record;
  }
  if (!course) fail('Missing class root');
}

export async function validateSingleClass(course, {validateSchedule = true} = {}) {
  object(course, 'class');
  const seen = new Set();
  for await (const record of validateClass(classRecords(course), {seen, clone: false})) {
    void record;
  }
  if (validateSchedule) validateScheduleHierarchy(course);
  return JSON.parse(canonicalJson(course));
}

export async function validateWorkspace(v) {
  keys(v, ['schema_version', 'teacher_id', 'revision', 'classes']);
  if (v.schema_version !== PROTOCOL_VERSION) fail('Unsupported workspace schema');
  id(v.teacher_id);
  integer(v.revision);
  array(v.classes, () => {});
  const seen = new Set();
  for (const course of v.classes) {
    for await (const record of validateClass(classRecords(course), {seen, clone: false})) {
      void record;
    }
    validateScheduleHierarchy(course);
  }
  return JSON.parse(canonicalJson(v));
}

export const isPublished = (...ancestors) => ancestors.length > 0 && ancestors.every(x => x?.publication_state === 'published');

export function canParticipate({course, unit, item, membership, eligible, now}) {
  if (!membership || !eligible || !isPublished(course, unit, item) || item.type !== 'assignment') return false;
  const {start, cutoff} = participationWindow(course, unit, item);
  return (start == null || now >= start) && (cutoff == null || now < cutoff);
}

export function preserveAssignmentMetadata(item, extra) {
  object(extra);
  canonicalJson(extra);
  return {...item, assignment_metadata: {...item.assignment_metadata, ...extra}};
}
