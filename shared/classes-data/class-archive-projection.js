// Student class archive projection — DEFERRED integration point.
// Student archive integration for rewritten Studio Comments and Annotations is
// deferred to a subsequent phase. Do not emit or consume retired record formats.

export const STUDENT_ARCHIVE_FORMAT_VERSION = 2;
export const STUDENT_ARCHIVE_DEFERRED_REASON =
  'Student class archive export is temporarily unavailable while Studio content storage is updated.';

/**
 * Integration point for Phase 2 student archive projection over canonical
 * Comment and Annotation records.
 */
export function projectClassArchive() {
  const error = new Error(STUDENT_ARCHIVE_DEFERRED_REASON);
  error.code = 'ARCHIVE_DEFERRED';
  error.status = 503;
  throw error;
}
