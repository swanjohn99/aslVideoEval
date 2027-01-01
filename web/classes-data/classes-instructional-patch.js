import {validateAssessment} from '../../shared/classes-data/instructional-content.js';
import {validateComment, validateInstructionAnnotations} from '../../shared/classes-data/studio-records.js';

const patchError = (code, message) => Object.assign(new Error(message), {code});

// Reject Classes-owned metadata edits before entering any write transaction.
export function assertInstructionalPatchAllowed(patch = {}) {
  if (patch.title !== undefined || patch.publication_state !== undefined) {
    throw patchError('READ_ONLY', 'Edit item titles and publication state in Classes.');
  }
}

function validatePatchInputs(patch) {
  if (patch.comments !== undefined && !Array.isArray(patch.comments)) {
    throw patchError('INVALID_REQUEST', 'Instruction comments must be an array.');
  }
  if (patch.annotations !== undefined && !Array.isArray(patch.annotations)) {
    throw patchError('INVALID_REQUEST', 'Instruction annotations must be an array.');
  }
  if (patch.appendComment !== undefined && !patch.appendComment?.id) {
    throw patchError('INVALID_REQUEST', 'Comment ID is required.');
  }
}

function applyQuizModePatch(item, quizMode) {
  if (quizMode === undefined) return;
  if (item.type !== 'assignment') {
    throw patchError('INVALID_REQUEST', 'Quiz mode can only be saved on assignments.');
  }
  if (typeof quizMode !== 'boolean') {
    throw patchError('INVALID_REQUEST', 'quiz_mode must be a boolean.');
  }
  if (quizMode) item.quiz_mode = true;
  else delete item.quiz_mode;
}

// Apply a canonical instructional content patch to an already authorized class item.
export function applyInstructionalPatch(item, patch = {}, _now = Date.now()) {
  void _now;
  assertInstructionalPatchAllowed(patch);
  validatePatchInputs(patch);

  let nextComments = Array.isArray(item.comments) ? structuredClone(item.comments) : [];
  if (patch.comments !== undefined) {
    nextComments = patch.comments.map(c => validateComment(c, {allowedPurposes: ['instruction']}));
  }
  if (patch.appendComment !== undefined) {
    if (nextComments.some(comment => comment.id === patch.appendComment.id)) {
      return {item, unchanged: true};
    }
    nextComments.push(validateComment(patch.appendComment, {allowedPurposes: ['instruction']}));
  }

  const nextAnnotations = patch.annotations === undefined
    ? undefined : validateInstructionAnnotations(patch.annotations, nextComments);

  if (patch.comments !== undefined || patch.appendComment !== undefined) {
    item.comments = nextComments;
  }
  if (nextAnnotations !== undefined) item.annotations = nextAnnotations;
  applyQuizModePatch(item, patch.quiz_mode);
  applyAssessmentPatch(item, patch.assessment);
  return {item, unchanged: false};
}

function applyAssessmentPatch(item, assessment) {
  if (assessment === undefined) return;
  if (item.type !== 'assignment') {
    throw patchError('INVALID_REQUEST', 'Assessments can only be saved on assignments.');
  }
  if (assessment === null) {
    delete item.assessment;
    return;
  }
  try {
    validateAssessment(assessment);
  } catch (error) {
    throw patchError('INVALID_REQUEST', error.message);
  }
  item.assessment = structuredClone(assessment);
}
