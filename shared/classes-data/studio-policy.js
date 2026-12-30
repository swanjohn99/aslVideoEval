// Centralized Studio permissions, validation, and action determination.
// Shared single decision path for both UI rendering/handlers and Worker authorization.
// Pure, JSON-native, no DOM or network I/O.

const allow = () => ({visible: true, enabled: true, reason: '', code: null, status: 200});
const deny = (reason, {visible = false, code = 'FORBIDDEN', status = 403} = {}) =>
  ({visible, enabled: false, reason, code, status});

const DEFERRED_FEEDBACK_LIBRARY_REASON = 'Teacher Feedback Library is temporarily unavailable while Studio is updated.';

function evaluateQuizAuthoringActions(ctx) {
  const {role, mode, itemType, isOwnerEditable, hasActivityLock, readOnly, selectedRecord, selectedVideoInstanceId, isQuizMode} = ctx;
  const isAuthoringAssignment = role === 'teacher' && mode === 'authoring' && itemType === 'assignment';
  if (!isAuthoringAssignment) {
    return {
      quizMode: deny('Quiz mode is only available when authoring an assignment.'),
      addQuizQuestion: deny('Quiz questions can only be authored on an assignment.')
    };
  }
  const hasInstructionVideo = Boolean(selectedRecord?.purpose === 'instruction' && selectedVideoInstanceId);
  if (!hasInstructionVideo) {
    return {
      quizMode: deny('Select an instructional video to configure Quiz mode.'),
      addQuizQuestion: deny('Select an instructional video to add a quiz question.')
    };
  }
  const lockedByReadOnly = readOnly || !isOwnerEditable;
  if (lockedByReadOnly) {
    const reason = readOnly ? 'This view is read-only.' : 'This item is linked or not editable here.';
    return {
      quizMode: deny(reason, {visible: !readOnly}),
      addQuizQuestion: deny(reason, {visible: !readOnly && Boolean(isQuizMode)})
    };
  }
  if (hasActivityLock) {
    const reason = 'Quiz mode cannot be changed while this assignment is locked.';
    return {
      quizMode: deny(reason, {visible: true}),
      addQuizQuestion: deny(reason, {visible: Boolean(isQuizMode)})
    };
  }
  return {
    quizMode: allow(),
    addQuizQuestion: isQuizMode
      ? allow()
      : deny('Enable Quiz mode before adding a quiz question.')
  };
}

function evaluateAuthoringActions(ctx) {
  const {role, mode, itemType, isOwnerEditable, hasActivityLock, readOnly, selectedRecord, selectedVideoInstanceId} = ctx;
  const isAuthoring = role === 'teacher' && mode === 'authoring';
  if (!isAuthoring) {
    return {
      addInstruction: deny('Instructions can only be authored in authoring mode.'),
      editInstruction: deny('Instructions can only be edited in authoring mode.'),
      deleteInstruction: deny('Instructions can only be deleted in authoring mode.'),
      replaceInstructionVideo: deny('Instruction videos can only be replaced in authoring mode.'),
      addTimedInstruction: deny('Timed instructions can only be authored in authoring mode.'),
      editTimedInstruction: deny('Timed instructions can only be edited in authoring mode.'),
      deleteTimedInstruction: deny('Timed instructions can only be deleted in authoring mode.')
    };
  }
  const lockedByReadOnly = readOnly || !isOwnerEditable;
  const lockReason = readOnly
    ? 'This view is read-only.'
    : 'This item is linked or not editable here.';
  const isInstructionTarget = selectedRecord?.purpose === 'instruction';
  const hasSelectedVideo = Boolean(selectedVideoInstanceId);

  return {
    addInstruction: lockedByReadOnly ? deny(lockReason, {visible: true}) : allow(),
    editInstruction: !isInstructionTarget
      ? deny('Select an instruction to edit.')
      : lockedByReadOnly ? deny(lockReason, {visible: true}) : allow(),
    deleteInstruction: !isInstructionTarget
      ? deny('Select an instruction to delete.')
      : lockedByReadOnly
        ? deny(lockReason, {visible: true})
        : (itemType === 'assignment' && hasActivityLock)
          ? deny('Cannot delete instructions on an assignment with student activity.', {visible: true})
          : allow(),
    replaceInstructionVideo: !isInstructionTarget || !hasSelectedVideo
      ? deny('Select an instructional video to replace.')
      : lockedByReadOnly ? deny(lockReason, {visible: true}) : allow(),
    addTimedInstruction: !hasSelectedVideo
      ? deny('Select an instructional video first.')
      : lockedByReadOnly ? deny(lockReason, {visible: true}) : allow(),
    editTimedInstruction: lockedByReadOnly ? deny(lockReason, {visible: true}) : allow(),
    deleteTimedInstruction: lockedByReadOnly ? deny(lockReason, {visible: true}) : allow()
  };
}

function evaluateLessonDiscussionActions(ctx) {
  const {
    role, mode, itemType, hasAccess, accessCode, isPublished,
    participationOpen, participationReason, participationCode, commentPreferences, readOnly
  } = ctx;
  if (itemType !== 'lesson' || mode === 'authoring') {
    const reason = itemType === 'assignment'
      ? 'Assignments do not have a lesson discussion thread.'
      : 'Discussion is unavailable in authoring mode.';
    return {
      addDiscussionComment: deny(reason),
      addVideoDiscussionComment: deny(reason),
      addTextDiscussionComment: deny(reason),
      replyDiscussionComment: deny(reason),
      addTimedDiscussionComment: deny(reason)
    };
  }
  if (!hasAccess || !isPublished) {
    const code = !hasAccess ? (accessCode || 'FORBIDDEN') : 'FORBIDDEN';
    return {
      addDiscussionComment: deny('You do not have access to this lesson.', {code, status: 403}),
      addVideoDiscussionComment: deny('You do not have access to this lesson.', {code, status: 403}),
      addTextDiscussionComment: deny('You do not have access to this lesson.', {code, status: 403}),
      replyDiscussionComment: deny('You do not have access to this lesson.', {code, status: 403}),
      addTimedDiscussionComment: deny('You do not have access to this lesson.', {code, status: 403})
    };
  }
  if (readOnly) {
    return {
      addDiscussionComment: deny('This view is read-only.', {visible: true}),
      addVideoDiscussionComment: deny('This view is read-only.', {visible: true}),
      addTextDiscussionComment: deny('This view is read-only.', {visible: true}),
      replyDiscussionComment: deny('This view is read-only.', {visible: true}),
      addTimedDiscussionComment: deny('This view is read-only.', {visible: true})
    };
  }
  if (role === 'student') {
    if (!participationOpen) {
      const msg = participationReason || 'Lesson participation is closed.';
      const code = participationCode || 'PARTICIPATION_CLOSED';
      return {
        addDiscussionComment: deny(msg, {visible: true, code, status: 403}),
        addVideoDiscussionComment: deny(msg, {visible: true, code, status: 403}),
        addTextDiscussionComment: deny(msg, {visible: true, code, status: 403}),
        replyDiscussionComment: deny(msg, {visible: true, code, status: 403}),
        addTimedDiscussionComment: deny(msg, {visible: true, code, status: 403})
      };
    }
    const allowVideo = commentPreferences?.allowVideo !== false;
    const allowText = commentPreferences?.allowText !== false;
    if (!allowVideo && !allowText) {
      const msg = 'Student comments are disabled for this class.';
      return {
        addDiscussionComment: deny(msg, {visible: true}),
        addVideoDiscussionComment: deny(msg, {visible: true}),
        addTextDiscussionComment: deny(msg, {visible: true}),
        replyDiscussionComment: deny(msg, {visible: true}),
        addTimedDiscussionComment: deny(msg, {visible: true})
      };
    }
    return {
      addDiscussionComment: allow(),
      addVideoDiscussionComment: allowVideo
        ? allow()
        : deny('Video comments are disabled for this class.', {visible: true}),
      addTextDiscussionComment: allowText
        ? allow()
        : deny('Written comments are disabled for this class.', {visible: true}),
      replyDiscussionComment: allow(),
      addTimedDiscussionComment: ctx.selectedVideoInstanceId ? allow() : deny('Select a lesson video first.')
    };
  }
  // Teacher in published lesson evaluation/participation view: replies only.
  const standaloneDeniedReason = 'Teachers can reply to student comments in Evaluation. Author lesson instructions in Classes or the Library.';
  return {
    addDiscussionComment: deny(standaloneDeniedReason),
    addVideoDiscussionComment: deny(standaloneDeniedReason),
    addTextDiscussionComment: deny(standaloneDeniedReason),
    replyDiscussionComment: allow(),
    addTimedDiscussionComment: deny(standaloneDeniedReason)
  };
}

function evaluateAssignmentStudentActions(ctx) {
  const {
    role, mode, itemType, hasAccess, accessCode, isPublished,
    participationOpen, participationReason, participationCode,
    assignmentLockedForStudent, maxAttempts, attemptCount, continuousRecording, readOnly,
  } = ctx;
  if (role !== 'student' || itemType !== 'assignment' || mode === 'authoring') {
    return {
      addWrittenSubmission: deny('Only students can submit assignment responses.'),
      editWrittenSubmission: deny('Only students can edit assignment responses.'),
      addVideoSubmission: deny('Only students can submit assignment responses.'),
      uploadVideoSubmission: deny('Only students can upload assignment videos.'),
      editVideoSubmission: deny('Only students can edit assignment responses.'),
      addStudentTimedComment: deny('Only students can add timed comments to their own submission videos.')
    };
  }
  if (!isPublished) {
    const msg = 'This published assignment is unavailable.';
    return {
      addWrittenSubmission: deny(msg, {code: 'ASSIGNMENT_NOT_FOUND', status: 404}),
      editWrittenSubmission: deny(msg, {code: 'ASSIGNMENT_NOT_FOUND', status: 404}),
      addVideoSubmission: deny(msg, {code: 'ASSIGNMENT_NOT_FOUND', status: 404}),
      uploadVideoSubmission: deny(msg, {code: 'ASSIGNMENT_NOT_FOUND', status: 404}),
      editVideoSubmission: deny(msg, {code: 'ASSIGNMENT_NOT_FOUND', status: 404}),
      addStudentTimedComment: deny(msg, {code: 'ASSIGNMENT_NOT_FOUND', status: 404})
    };
  }
  if (!hasAccess) {
    const msg = 'You are not eligible to submit this assignment.';
    const code = accessCode || 'NOT_ELIGIBLE';
    return {
      addWrittenSubmission: deny(msg, {code, status: 403}),
      editWrittenSubmission: deny(msg, {code, status: 403}),
      addVideoSubmission: deny(msg, {code, status: 403}),
      uploadVideoSubmission: deny(msg, {code, status: 403}),
      editVideoSubmission: deny(msg, {code, status: 403}),
      addStudentTimedComment: deny(msg, {code, status: 403})
    };
  }
  if (readOnly) {
    const msg = 'This view is read-only.';
    return {
      addWrittenSubmission: deny(msg, {visible: true}),
      editWrittenSubmission: deny(msg, {visible: true}),
      addVideoSubmission: deny(msg, {visible: true}),
      uploadVideoSubmission: deny(msg, {visible: true}),
      editVideoSubmission: deny(msg, {visible: true}),
      addStudentTimedComment: deny(msg, {visible: true})
    };
  }
  if (assignmentLockedForStudent) {
    const msg = 'Your teacher has started evaluating or locked this assignment. Your local draft is preserved.';
    return {
      addWrittenSubmission: deny(msg, {visible: true, code: 'SUBMISSION_LOCKED', status: 409}),
      editWrittenSubmission: deny(msg, {visible: true, code: 'SUBMISSION_LOCKED', status: 409}),
      addVideoSubmission: deny(msg, {visible: true, code: 'SUBMISSION_LOCKED', status: 409}),
      uploadVideoSubmission: deny(msg, {visible: true, code: 'SUBMISSION_LOCKED', status: 409}),
      editVideoSubmission: deny(msg, {visible: true, code: 'SUBMISSION_LOCKED', status: 409}),
      addStudentTimedComment: deny(msg, {visible: true, code: 'SUBMISSION_LOCKED', status: 409})
    };
  }
  if (!participationOpen) {
    const msg = participationReason || 'Assignment participation is closed.';
    const code = participationCode || 'PARTICIPATION_CLOSED';
    return {
      addWrittenSubmission: deny(msg, {visible: true, code, status: 403}),
      editWrittenSubmission: deny(msg, {visible: true, code, status: 403}),
      addVideoSubmission: deny(msg, {visible: true, code, status: 403}),
      uploadVideoSubmission: deny(msg, {visible: true, code, status: 403}),
      editVideoSubmission: deny(msg, {visible: true, code, status: 403}),
      addStudentTimedComment: deny(msg, {visible: true, code, status: 403})
    };
  }
  if (ctx.isQuizAssignment) {
    const msg = 'This video quiz is answered at its checkpoints rather than through an ordinary submission.';
    return {
      addWrittenSubmission: deny(msg),
      editWrittenSubmission: deny(msg),
      addVideoSubmission: deny(msg),
      uploadVideoSubmission: deny(msg),
      editVideoSubmission: deny(msg),
      addStudentTimedComment: deny(msg)
    };
  }
  // Expected response format (responseMode) is instructional guidance only;
  // students always retain access to both written and video submission formats.
  const attemptsExhausted = maxAttempts != null && attemptCount >= maxAttempts;

  const addWrittenSubmission = allow();
  const editWrittenSubmission = allow();
  const addVideoSubmission = attemptsExhausted
    ? deny('You have used all allowed video attempts.', {visible: true, code: 'ATTEMPT_LIMIT_REACHED', status: 409})
    : allow();
  const uploadVideoSubmission = continuousRecording
    ? deny('This assignment requires continuous camera recording. Video uploads are not allowed.', {visible: true, code: 'CONTINUOUS_RECORDING_REQUIRED', status: 400})
    : addVideoSubmission;
  const editVideoSubmission = addVideoSubmission;

  const addStudentTimedComment = studentTimedCommentDecision(ctx);
  return {
    addWrittenSubmission,
    editWrittenSubmission,
    addVideoSubmission,
    uploadVideoSubmission,
    editVideoSubmission,
    addStudentTimedComment
  };
}

function evaluateTeacherFeedbackActions(ctx) {
  const {role, mode, itemType, hasAccess, readOnly, selectedRecord, selectedVideoInstanceId, hasPublishableFeedback} = ctx;
  if (role !== 'teacher' || itemType !== 'assignment' || mode !== 'evaluation') {
    const reason = 'Feedback is only available to teachers evaluating assignments.';
    return {
      addGeneralFeedback: deny(reason),
      editGeneralFeedback: deny(reason),
      deleteGeneralFeedback: deny(reason),
      addTimedFeedback: deny(reason),
      editTimedFeedback: deny(reason),
      deleteTimedFeedback: deny(reason),
      saveFeedbackDraft: deny(reason),
      publishFeedback: deny(reason),
      toggleReviewDone: deny(reason)
    };
  }
  if (!hasAccess || readOnly) {
    const reason = readOnly ? 'This view is read-only.' : 'Teacher access is required.';
    return {
      addGeneralFeedback: deny(reason, {visible: true}),
      editGeneralFeedback: deny(reason, {visible: true}),
      deleteGeneralFeedback: deny(reason, {visible: true}),
      addTimedFeedback: deny(reason, {visible: true}),
      editTimedFeedback: deny(reason, {visible: true}),
      deleteTimedFeedback: deny(reason, {visible: true}),
      saveFeedbackDraft: deny(reason, {visible: true}),
      publishFeedback: deny(reason, {visible: true}),
      toggleReviewDone: deny(reason, {visible: true})
    };
  }
  const isQuiz = Boolean(ctx.isQuizAssignment);
  if (isQuiz && ctx.quizCompleted === false) {
    const reason = 'Feedback can be added once the student completes the quiz.';
    return {
      addGeneralFeedback: deny(reason, {visible: true, code: 'QUIZ_IN_PROGRESS', status: 409}),
      editGeneralFeedback: deny(reason, {code: 'QUIZ_IN_PROGRESS', status: 409}),
      deleteGeneralFeedback: deny(reason, {code: 'QUIZ_IN_PROGRESS', status: 409}),
      addTimedFeedback: deny(reason, {visible: true, code: 'QUIZ_IN_PROGRESS', status: 409}),
      editTimedFeedback: deny(reason, {code: 'QUIZ_IN_PROGRESS', status: 409}),
      deleteTimedFeedback: deny(reason, {code: 'QUIZ_IN_PROGRESS', status: 409}),
      saveFeedbackDraft: deny(reason, {code: 'QUIZ_IN_PROGRESS', status: 409}),
      publishFeedback: deny(reason, {visible: true, code: 'QUIZ_IN_PROGRESS', status: 409}),
      toggleReviewDone: allow()
    };
  }
  const isSubmissionEntry = selectedRecord?.purpose === 'writtenSubmission' || selectedRecord?.purpose === 'videoSubmission';
  const isVideoSubmission = selectedRecord?.purpose === 'videoSubmission' && Boolean(selectedVideoInstanceId);
  const isQuizQuestionTarget = isQuiz && Boolean(
    selectedRecord?.purpose === 'quizQuestion' ||
    (selectedRecord?.purpose === 'instruction' && selectedVideoInstanceId)
  );

  return {
    addGeneralFeedback: (isSubmissionEntry || isQuiz)
      ? allow()
      : deny('Select a student written or video submission to add feedback.'),
    editGeneralFeedback: allow(),
    deleteGeneralFeedback: allow(),
    addTimedFeedback: (isVideoSubmission || isQuizQuestionTarget)
      ? allow()
      : deny('Select a student video submission to add timed feedback.'),
    editTimedFeedback: (isVideoSubmission || isQuizQuestionTarget) ? allow() : deny('Select a student video submission first.'),
    deleteTimedFeedback: (isVideoSubmission || isQuizQuestionTarget) ? allow() : deny('Select a student video submission first.'),
    saveFeedbackDraft: allow(),
    publishFeedback: hasPublishableFeedback
      ? allow()
      : deny('Add public feedback before publishing.', {visible: true, code: 'INVALID_REQUEST', status: 400}),
    toggleReviewDone: allow()
  };
}

/**
 * Single centralized policy evaluator for Studio UI controls and Worker command guards.
 * @param {{
 *   role: 'teacher'|'student',
 *   mode: 'authoring'|'evaluation'|'participation'|'readonly',
 *   itemType: 'lesson'|'assignment',
 *   isPublished?: boolean,
 *   hasAccess?: boolean,
 *   accessCode?: string,
 *   isOwnerEditable?: boolean,
 *   participationOpen?: boolean,
 *   participationReason?: string,
 *   participationCode?: string,
 *   assignmentLockedForStudent?: boolean,
 *   hasActivityLock?: boolean,
 *   commentPreferences?: {allowVideo?: boolean, allowText?: boolean},
 *   responseMode?: 'video'|'written'|'both'|'choice',
 *   maxAttempts?: number|null,
 *   attemptCount?: number,
 *   continuousRecording?: boolean,
 *   selectedRecord?: any,
 *   selectedVideoInstanceId?: string|null,
 *   hasPublishableFeedback?: boolean,
 *   viewerId?: string|null,
 *   readOnly?: boolean,
 *   isQuizAssignment?: boolean,
 *   isQuizMode?: boolean,
 *   quizCompleted?: boolean
 * }} context
 */
export function evaluateStudioPolicy(context = {}) {
  const ctx = {
    role: context.role === 'teacher' ? 'teacher' : 'student',
    mode: context.mode || (context.role === 'teacher' ? 'evaluation' : 'participation'),
    itemType: context.itemType === 'assignment' ? 'assignment' : 'lesson',
    isPublished: Boolean(context.isPublished),
    hasAccess: context.hasAccess !== false,
    accessCode: typeof context.accessCode === 'string' ? context.accessCode : null,
    isOwnerEditable: Boolean(context.isOwnerEditable),
    participationOpen: context.participationOpen !== false,
    participationReason: typeof context.participationReason === 'string' ? context.participationReason : '',
    participationCode: typeof context.participationCode === 'string' ? context.participationCode : null,
    assignmentLockedForStudent: Boolean(context.assignmentLockedForStudent),
    hasActivityLock: Boolean(context.hasActivityLock),
    commentPreferences: context.commentPreferences || {allowVideo: true, allowText: true},
    responseMode: context.responseMode || 'choice',
    maxAttempts: context.maxAttempts ?? null,
    attemptCount: Number(context.attemptCount || 0),
    continuousRecording: Boolean(context.continuousRecording),
    selectedRecord: context.selectedRecord || null,
    selectedVideoInstanceId: context.selectedVideoInstanceId || null,
    hasPublishableFeedback: Boolean(context.hasPublishableFeedback),
    viewerId: context.viewerId ?? null,
    readOnly: Boolean(context.readOnly) || context.mode === 'readonly',
    isQuizAssignment: Boolean(context.isQuizAssignment),
    isQuizMode: Boolean(context.isQuizMode),
    quizCompleted: context.quizCompleted !== false
  };

  const canAnswerQuiz = Boolean(
    ctx.role === 'student' &&
    ctx.mode === 'participation' &&
    ctx.itemType === 'assignment' &&
    ctx.isQuizAssignment &&
    ctx.isPublished &&
    ctx.hasAccess &&
    !ctx.readOnly &&
    !ctx.assignmentLockedForStudent &&
    ctx.participationOpen
  );

  const actions = {
    ...evaluateAuthoringActions(ctx),
    ...evaluateQuizAuthoringActions(ctx),
    ...evaluateLessonDiscussionActions(ctx),
    ...evaluateAssignmentStudentActions(ctx),
    ...evaluateTeacherFeedbackActions(ctx),
    answerQuizQuestion: canAnswerQuiz
      ? allow()
      : deny(ctx.participationReason || 'This quiz is not accepting answers.', {
          visible: Boolean(ctx.role === 'student' && ctx.itemType === 'assignment' && ctx.isQuizAssignment)
        }),
    showHowToEdit: (ctx.role === 'teacher' && ctx.mode === 'evaluation' && !ctx.readOnly)
      ? allow()
      : deny('How to edit guidance is available in Teacher Evaluation.'),
    feedbackLibrary: deny(DEFERRED_FEEDBACK_LIBRARY_REASON, {visible: ctx.role === 'teacher' && ctx.mode === 'evaluation'})
  };

  return {
    context: ctx,
    actions,
    can(actionName) {
      return Boolean(actions[actionName]?.enabled);
    },
    reason(actionName) {
      return actions[actionName]?.reason || '';
    }
  };
}

export function assertStudioActionAllowed(policy, actionName) {
  const decision = policy?.actions?.[actionName];
  if (!decision?.enabled) {
    const error = new Error(decision?.reason || `Action "${actionName}" is not permitted.`);
    error.code = decision?.code || 'FORBIDDEN';
    error.status = decision?.status || 403;
    throw error;
  }
  return true;
}

function studentTimedCommentDecision({selectedRecord, selectedVideoInstanceId, commentPreferences, viewerId}) {
  const isOwnVideoSubmission = selectedRecord?.purpose === 'videoSubmission' &&
    selectedRecord.authorId === viewerId &&
    Boolean(selectedVideoInstanceId);
  const allowCommentFormat = (commentPreferences?.allowVideo !== false) || (commentPreferences?.allowText !== false);
  const addStudentTimedComment = !isOwnVideoSubmission
    ? deny('Select your own submitted video to add a timed comment.')
    : !allowCommentFormat
      ? deny('Student comments are disabled for this class.', {visible: true})
      : allow();
  return addStudentTimedComment;
}
