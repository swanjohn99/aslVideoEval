// Shared sliding evaluation/timed-instruction panel over canonical Annotation records.
// Preserves the approved #feedback-panel markup, studio-evaluation-* IDs, and playback handoff.
import {uid, DEFAULT_KEYS} from './core.js';
import {clearMediaPlayer} from './media-session.js';
import {createFeedbackHandoff} from './feedback-handoff.js';
import {recordStudentSubmission} from './student-recorder.js';
import {
  annotationPrivateNote,
  commentDisplayText,
  convertMsToSeconds,
  convertSecondsToMs,
  createRichTextParagraph,
  hasAnnotationContent,
  hasPublicAnnotationContent,
  nextRecordUpdatedAt
} from '../shared/classes-data/studio-records.js';
import {createTimedMarkerPlayback, renderTimedMarkers} from './studio-timed-markers.js';

export {renderTimedMarkers as renderEvaluationMarkers};

import {mountResponseLibrary} from './studio-workspace-responses.js';

function makeDraftAnnotation({owner, authorId, purpose, videoInstanceId, timestampMs}) {
  const now = Date.now();
  return {
    id: uid(),
    owner: structuredClone(owner),
    authorId: authorId || 'teacher',
    authorRole: 'teacher',
    purpose,
    videoInstanceId,
    timestampMs,
    content: {richText: [], videos: []},
    ...(purpose === 'quizQuestion'
      ? {question: {format: 'multiple_choice', options: [], correctOptionId: null}}
      : {}),
    status: 'draft',
    createdAt: now,
    updatedAt: now
  };
}

function parseQuizChoiceLines(rawText, existingOptions = []) {
  const lines = String(rawText || '')
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);
  return lines.map((text, index) => ({
    id: existingOptions[index]?.id || uid(),
    text: text.slice(0, 500)
  }));
}

function normalizeQuizQuestionForSave(question) {
  const format = question?.format === 'written' ? 'written' : 'multiple_choice';
  if (format === 'written') return {format: 'written'};
  const options = Array.isArray(question?.options)
    ? question.options.filter(o => o && typeof o.text === 'string' && o.text.trim())
    : [];
  const validIds = new Set(options.map(o => o.id));
  const correctOptionId = question?.correctOptionId && validIds.has(question.correctOptionId)
    ? question.correctOptionId
    : null;
  return {format: 'multiple_choice', options, correctOptionId};
}

function isQuizAnnotationReady(annotation) {
  if (!annotation || annotation.purpose !== 'quizQuestion') return true;
  if (!commentDisplayText(annotation)) return false;
  const q = normalizeQuizQuestionForSave(annotation.question);
  if (q.format === 'multiple_choice' && q.options.length < 2) return false;
  return true;
}

function cloneEvaluationPanelDom(root) {
  const source = root.ownerDocument.getElementById('feedback-panel');
  if (!source) return null;
  const panel = source.cloneNode(true);
  // Navigation temporarily makes the source inert; the mounted panel must not inherit that lock.
  panel.removeAttribute('inert');
  const fields = new Map([...panel.querySelectorAll('[id]')].map(node => [node.id, node]));
  for (const [id, node] of fields) node.id = 'studio-evaluation-' + id;
  for (const label of panel.querySelectorAll('label[for]')) label.htmlFor = 'studio-evaluation-' + label.htmlFor;
  panel.id = 'studio-evaluation-panel';
  panel.className = 'studio-evaluation-panel feedback-panel';
  panel.setAttribute('aria-label', 'Evaluation');
  panel.hidden = true;
  root.querySelector('.unit-comments').append(panel);
  const $ = id => fields.get(id);
  const preview = $('feedback-clip-video');
  $('feedback-resize-handle').remove();
  $('close-feedback').hidden = false;
  $('feedback-start').closest('.feedback-timestamp').classList.add('studio-evaluation-time');
  for (const id of ['feedback-text-editor', 'feedback-clip-edit-controls', 'feedback-clip-preview']) $(id).hidden = false;
  for (const id of ['feedback-start', 'feedback-note']) $(id).readOnly = false;
  for (const id of ['editor-record', 'editor-upload', 'remove-feedback', 'done-feedback']) $(id).disabled = false;
  $('attached-clips').replaceChildren();
  $('feedback-note-display').hidden = true;
  $('published-feedback-text').hidden = true;
  return {panel, $, preview};
}

function resolveEvaluationLabels(doc, $) {
  const timeRow = $('feedback-start').closest('.feedback-timestamp');
  const timeLabel = timeRow?.querySelector('label');
  const defaultTimeLabel = timeLabel?.textContent || 'Feedback at';
  const noteLabel = $('feedback-text-editor')?.querySelector('label');
  const noteLabelTextNode = noteLabel
    ? ([...noteLabel.childNodes].find(n => n.nodeType === 3 && n.textContent.trim()) ||
      noteLabel.insertBefore(doc.createTextNode('Text feedback optional'), noteLabel.firstChild))
    : null;
  const defaultNoteLabel = noteLabelTextNode?.textContent || 'Text feedback optional';
  return {timeRow, timeLabel, defaultTimeLabel, noteLabel, noteLabelTextNode, defaultNoteLabel};
}

export function mountTeacherEvaluation(root, {
  player,
  storage,
  notify,
  getShortcuts = () => DEFAULT_KEYS,
  allowAuthoring = true
}) {
  const mounted = cloneEvaluationPanelDom(root);
  if (!mounted) return null;
  const {panel, $, preview} = mounted;
  const privateNote = $('private-note');
  const privateNoteEditor = privateNote?.closest('details');

  const status = root.ownerDocument.createElement('p');
  status.setAttribute('role', 'status');
  status.hidden = true;
  $('close-feedback').after(status);
  const report = (message, error = false) => {
    status.textContent = message;
    status.hidden = false;
    status.classList.toggle('error', error);
    notify(message, error);
  };

  const list = root.querySelector('[data-evaluation-markers]');
  const publish = root.ownerDocument.createElement('button');
  publish.type = 'button';
  publish.className = 'primary small';
  publish.textContent = 'Publish';
  publish.setAttribute('data-testid', 'publish-evaluation');
  $('done-feedback').after(publish);

  const file = root.ownerDocument.createElement('input');
  file.type = 'file';
  file.accept = 'video/*,.mov,.mkv,.avi';
  file.hidden = true;
  panel.prepend(file);

  // Quiz question fields injected inside the slide panel (hidden unless purpose === 'quizQuestion').
  const doc = root.ownerDocument;
  const {timeRow, timeLabel, defaultTimeLabel, noteLabel, noteLabelTextNode, defaultNoteLabel} = resolveEvaluationLabels(doc, $);
  const captureTimeBtn = doc.createElement('button');
  captureTimeBtn.type = 'button';
  captureTimeBtn.className = 'quiet small';
  captureTimeBtn.textContent = 'Use player time';
  captureTimeBtn.dataset.evalQuizCapture = '1';
  captureTimeBtn.hidden = true;
  timeRow?.append(captureTimeBtn);

  const quizFields = doc.createElement('div');
  quizFields.className = 'authoring-quiz-form';
  quizFields.dataset.evalQuizFields = '1';
  quizFields.hidden = true;
  quizFields.innerHTML = `
    <label>Question type
      <select data-eval-quiz-format data-testid="eval-quiz-format">
        <option value="multiple_choice">Multiple choice</option>
        <option value="written">Written response</option>
      </select>
    </label>
    <div data-eval-quiz-mc>
      <label>Choices (one per line)
        <textarea rows="3" data-eval-quiz-choices data-testid="eval-quiz-choices" placeholder="Option A&#10;Option B"></textarea>
      </label>
      <label>Correct choice
        <select data-eval-quiz-correct data-testid="eval-quiz-correct"></select>
      </label>
    </div>`;
  $('feedback-text-editor')?.after(quizFields);
  const quizFormatSelect = quizFields.querySelector('[data-eval-quiz-format]');
  const quizMcBox = quizFields.querySelector('[data-eval-quiz-mc]');
  const quizChoicesInput = quizFields.querySelector('[data-eval-quiz-choices]');
  const quizCorrectSelect = quizFields.querySelector('[data-eval-quiz-correct]');

  // Read-only / student answer-only quiz view inside the same slide panel.
  // Positioned directly under the timestamp row so in Teacher Quiz Review the
  // question + read-only student answer appear directly above the shared timed-feedback editor.
  const quizStudentView = doc.createElement('div');
  quizStudentView.className = 'authoring-quiz-form';
  quizStudentView.dataset.evalQuizStudentView = '1';
  quizStudentView.hidden = true;
  quizStudentView.innerHTML = `
    <p data-eval-quiz-student-prompt></p>
    <div class="unit-checkpoint-choices" data-eval-quiz-student-choices></div>
    <textarea rows="3" maxlength="4000" data-eval-quiz-student-text placeholder="Type your answer…" hidden></textarea>
    <p class="muted" data-eval-quiz-student-status hidden></p>
    <div class="unit-checkpoint-actions">
      <button type="button" class="primary small" data-eval-quiz-student-submit data-testid="eval-quiz-student-submit">Submit answer</button>
    </div>`;
  timeRow?.after(quizStudentView);
  const quizStudentPrompt = quizStudentView.querySelector('[data-eval-quiz-student-prompt]');
  const quizStudentChoices = quizStudentView.querySelector('[data-eval-quiz-student-choices]');
  const quizStudentText = quizStudentView.querySelector('[data-eval-quiz-student-text]');
  const quizStudentStatus = quizStudentView.querySelector('[data-eval-quiz-student-status]');
  const quizStudentSubmit = quizStudentView.querySelector('[data-eval-quiz-student-submit]');
  let submittingQuizAnswer = false;

  const evalAbort = new AbortController();
  const isQuizReview = () => Boolean(context?.isQuizReview);
  const isQuizContext = () => !isQuizReview() && (context?.purpose === 'quizQuestion' || item?.purpose === 'quizQuestion');
  let activeQuizQuestion = null;
  let manualTimestamp = false;
  let isNewDraft = false;

  function syncQuizCorrectSelect(options, selectedId) {
    quizCorrectSelect.replaceChildren();
    const noneOpt = doc.createElement('option');
    noneOpt.value = '';
    noneOpt.textContent = options.length ? 'No auto-graded key' : 'Add at least 2 choices above';
    quizCorrectSelect.append(noneOpt);
    quizCorrectSelect.disabled = !options.length || !canMutate();
    options.forEach((opt, idx) => {
      const o = doc.createElement('option');
      o.value = opt.id;
      o.textContent = `${idx + 1}. ${opt.text}`;
      quizCorrectSelect.append(o);
    });
    quizCorrectSelect.value = selectedId && options.some(o => o.id === selectedId) ? selectedId : '';
  }

  let recording = false;
  let removeClipButton = null;
  let uploadTarget = null;
  let context = null;
  let item = null;
  let busy = false;
  let original = '';
  let destroyed = false;
  let renderedEditable = null;
  const pending = new Map();
  let activeOperation = null;

  const handoff = createFeedbackHandoff({
    main: player,
    feedback: preview,
    resolveSource: id => storage.cachedPlaybackUrl(id),
    onReady: () => {
      preview.hidden = false;
      $('feedback-clip-empty').hidden = true;
    },
    onError: message => report(message, true)
  });

  const canView = () => Boolean(context?.canView());
  const canEdit = () => Boolean(allowAuthoring && canView() && context.canEdit());
  const canMutate = () => !busy && canEdit();
  const library = allowAuthoring ? mountResponseLibrary({
    $, storage, current: () => item, signal: evalAbort.signal, report,
    canEdit: () => !destroyed && canMutate() && !isQuizContext(),
    changed() {
      handoff.cancel();
      item.updatedAt = nextRecordUpdatedAt(item);
      render();
    }
  }) : null;
  const snapshot = () => JSON.stringify(item);
  const changed = () => Boolean(canEdit() && item && snapshot() !== original);
  const entries = () => [
    ...(context?.entries || []).filter(e => !pending.has(e.id)),
    ...pending.values()
  ].sort((a, b) => (a.timestampMs || 0) - (b.timestampMs || 0));

  function stage() {
    if (!changed()) return;
    const key = isQuizReview() ? (activeQuizQuestion?.id || item.questionId || item.id) : item.id;
    const exists = isQuizReview()
      ? Boolean(context.getQuestionFeedback?.(key))
      : context.entries.some(e => e.id === item.id);
    if (hasAnnotationContent(item) || exists) {
      pending.set(key, structuredClone(item));
    } else {
      pending.delete(key);
    }
  }

  function select(entry, automatic = false) {
    manualTimestamp = false;
    if (isQuizReview() && entry?.purpose === 'quizQuestion') {
      activeQuizQuestion = structuredClone(entry);
      if (entry.question?.format === 'written') {
        const existingFb = pending.get(entry.id) || context.getQuestionFeedback?.(entry.id) || null;
        item = existingFb
          ? structuredClone(existingFb)
          : {
              ...makeDraftAnnotation({
                owner: context.owner,
                authorId: context.authorId,
                purpose: 'timedFeedback',
                videoInstanceId: entry.videoInstanceId,
                timestampMs: entry.timestampMs
              }),
              questionId: entry.id
            };
        isNewDraft = !existingFb;
        original = snapshot();
      } else {
        item = null;
        isNewDraft = false;
        original = '';
      }
      render(automatic);
      return;
    }
    if (!isQuizReview()) activeQuizQuestion = null;
    isNewDraft = Boolean(entry && !context?.entries?.some(e => e.id === entry.id));
    item = structuredClone(entry);
    original = snapshot();
    render(automatic);
  }

  function selectMarker(entry) {
    if (!canView()) return;
    stage();
    playback.clearPaused();
    handoff.cancel();
    player.pause();
    const resolved = typeof context?.resolveSelectableEntry === 'function'
      ? context.resolveSelectableEntry(entry)
      : entry;
    if (!resolved) return;
    const next = isQuizReview() ? resolved : (pending.get(resolved.id) || resolved);
    if (!context.seek(convertMsToSeconds(next.timestampMs))) return;
    panel.hidden = false;
    select(next);
  }

  function timelineEntries() {
    if (isQuizReview()) {
      const all = [...(context?.entries || [])].sort((a, b) => (a.timestampMs || 0) - (b.timestampMs || 0));
      const unsaved = new Set(pending.keys());
      if (activeQuizQuestion && item && changed()) unsaved.add(activeQuizQuestion.id);
      return {all, unsaved};
    }
    const all = entries();
    const unsaved = new Set(pending.keys());
    if (item && changed()) {
      const index = all.findIndex(e => e.id === item.id);
      if (index >= 0) {
        all[index] = item;
        unsaved.add(item.id);
      } else if (hasAnnotationContent(item)) {
        all.push(item);
        unsaved.add(item.id);
      }
    }
    return {all, unsaved};
  }

  function renderTimeline() {
    if (!canView()) return;
    const {all, unsaved} = timelineEntries();
    const getQuizCorrectness = ((isQuizContext() && !canEdit()) || isQuizReview())
      ? id => context?.getQuizCorrectness?.(id) ?? null
      : null;
    const selectedId = isQuizReview() ? activeQuizQuestion?.id : item?.id;
    const markerOptions = {selectedId, unsavedIds: unsaved, getQuizCorrectness, onSelect: selectMarker};
    renderTimedMarkers(list, all, markerOptions);
    playback.syncPausedMarker();
  }

  function updateEditorControls() {
    const locked = !canMutate();
    const quizMode = isQuizContext();
    const fixedTimestamp = isQuizReview();
    if ($('feedback-start')) $('feedback-start').readOnly = locked || fixedTimestamp;
    if ($('feedback-note')) $('feedback-note').readOnly = locked;
    if (privateNote) privateNote.readOnly = locked;
    for (const id of ['editor-upload', 'editor-record', 'done-feedback', 'remove-feedback']) {
      if ($(id)) $(id).disabled = locked;
    }
    library?.update();
    captureTimeBtn.disabled = locked || fixedTimestamp;
    quizFormatSelect.disabled = locked;
    quizChoicesInput.readOnly = locked;
    quizCorrectSelect.disabled = locked || !(item?.question?.options?.length);
    publish.disabled = locked || !hasPublicAnnotationContent(item) || (quizMode && !isQuizAnnotationReady(item));
    if (removeClipButton) removeClipButton.disabled = locked;
  }

  function renderQuizMcChoices({questionEntry, existingAnswer, correctness, canAnswer}) {
    quizStudentChoices.replaceChildren();
    for (const opt of questionEntry.question.options) {
      const label = doc.createElement('label');
      label.className = 'unit-checkpoint-choice';
      const isSelected = Boolean(existingAnswer && existingAnswer.selectedOptionId === opt.id);
      if (isSelected && correctness && typeof correctness.isCorrect === 'boolean') {
        label.classList.add(correctness.isCorrect ? 'is-quiz-correct' : 'is-quiz-incorrect');
        label.dataset.quizCorrectness = correctness.isCorrect ? 'correct' : 'incorrect';
      }
      const radio = doc.createElement('input');
      radio.type = 'radio';
      radio.name = `eval-quiz-answer-${questionEntry.id}`;
      radio.value = opt.id;
      radio.checked = isSelected;
      radio.disabled = !canAnswer || submittingQuizAnswer;
      const span = doc.createElement('span');
      span.textContent = opt.text;
      label.append(radio, span);
      quizStudentChoices.append(label);
    }
  }

  function applyExistingAnswerStatus({isMc, correctness, quizSubmitted}) {
    if (isMc && correctness && typeof correctness.isCorrect === 'boolean') {
      quizStudentStatus.textContent = correctness.isCorrect ? 'Correct' : 'Incorrect';
      quizStudentStatus.dataset.quizCorrectness = correctness.isCorrect ? 'correct' : 'incorrect';
      quizStudentStatus.classList.add(
        correctness.isCorrect ? 'unit-quiz-correctness-correct' : 'unit-quiz-correctness-incorrect'
      );
    } else if (isQuizReview()) {
      quizStudentStatus.textContent = isMc ? 'Automatic evaluation: no answer key configured.' : 'Student written response (read-only).';
    } else {
      quizStudentStatus.textContent = quizSubmitted ? 'Answer submitted.' : 'Answer saved.';
    }
    quizStudentStatus.hidden = false;
  }

  function renderQuizStudentStatusLine({existingAnswer, isMc, correctness, quizSubmitted, allowAnswer, canAnswer, hasSubmitFn}) {
    quizStudentStatus.classList.remove('unit-quiz-correctness-correct', 'unit-quiz-correctness-incorrect');
    delete quizStudentStatus.dataset.quizCorrectness;
    if (existingAnswer) {
      applyExistingAnswerStatus({isMc, correctness, quizSubmitted});
      return;
    }
    if (quizSubmitted) {
      quizStudentStatus.textContent = isQuizReview() ? 'No student answer recorded.' : 'Quiz submitted.';
      quizStudentStatus.hidden = false;
      return;
    }
    if (allowAnswer && !canAnswer && hasSubmitFn) {
      quizStudentStatus.textContent = 'This assignment is not accepting answers.';
      quizStudentStatus.hidden = false;
      return;
    }
    quizStudentStatus.textContent = '';
    quizStudentStatus.hidden = true;
  }

  function resolveQuizStudentContext(questionEntry, allowAnswer) {
    const ctx = context || {};
    const existingAnswer = (ctx.getQuizAnswer && ctx.getQuizAnswer(questionEntry.id)) || null;
    const question = questionEntry.question;
    const isMc = Boolean(question && question.format === 'multiple_choice' && Array.isArray(question.options) && question.options.length > 0);
    const quizSubmitted = Boolean((ctx.isQuizSubmitted && ctx.isQuizSubmitted()) || isQuizReview());
    const correctness = isMc && quizSubmitted && ctx.getQuizCorrectness
      ? (ctx.getQuizCorrectness(questionEntry.id) ?? null)
      : null;
    const hasSubmitFn = typeof ctx.submitQuizAnswer === 'function';
    const canAnswer = allowAnswer && !existingAnswer && !quizSubmitted &&
      Boolean(ctx.canAnswerQuiz && ctx.canAnswerQuiz()) && hasSubmitFn;
    return {existingAnswer, isMc, quizSubmitted, correctness, hasSubmitFn, canAnswer};
  }

  function renderQuizStudentSection(questionEntry, {allowAnswer = false} = {}) {
    const {
      existingAnswer, isMc, quizSubmitted, correctness, hasSubmitFn, canAnswer
    } = resolveQuizStudentContext(questionEntry, allowAnswer);
    quizStudentPrompt.textContent = commentDisplayText(questionEntry) || 'Quiz question';
    quizStudentChoices.hidden = !isMc;
    if (isMc) renderQuizMcChoices({questionEntry, existingAnswer, correctness, canAnswer});
    quizStudentText.hidden = isMc;
    quizStudentText.value = !isMc ? ((existingAnswer && existingAnswer.textAnswer) || '') : '';
    quizStudentText.disabled = !canAnswer || submittingQuizAnswer;
    quizStudentSubmit.hidden = !canAnswer;
    quizStudentSubmit.disabled = submittingQuizAnswer;
    renderQuizStudentStatusLine({existingAnswer, isMc, correctness, quizSubmitted, allowAnswer, canAnswer, hasSubmitFn});
    return {isMc};
  }

  function renderFeedbackClip(targetItem, editable, automatic) {
    const clip = targetItem?.content?.videos?.[0] || null;
    const attached = $('attached-clips');
    attached.replaceChildren();
    if (clip) {
      const card = root.ownerDocument.createElement('div');
      card.className = 'attached-clip';
      const title = root.ownerDocument.createElement('div');
      title.className = 'attached-clip-title';
      title.textContent = clip.title || 'Signed feedback';
      const actions = root.ownerDocument.createElement('div');
      actions.className = 'row';
      if (editable && !targetItem.responseLibraryId) {
        const remove = root.ownerDocument.createElement('button');
        remove.type = 'button';
        remove.textContent = 'Remove clip';
        removeClipButton = remove;
        remove.disabled = busy;
        remove.onclick = () => {
          if (!canMutate() || !item) return;
          handoff.cancel();
          item.content.videos = [];
          item.updatedAt = nextRecordUpdatedAt(item);
          render();
        };
        actions.append(remove);
      }
      card.append(title, actions);
      attached.append(card);
    }

    const asset = clip?.assetId || '';
    if (preview.dataset.evaluationAsset !== asset || (!automatic && asset && !preview.getAttribute('src'))) {
      clearMediaPlayer(preview);
      preview.pause();
      preview.removeAttribute('src');
      preview.load();
      preview.dataset.evaluationAsset = asset;
      if (asset && !automatic) {
        void storage.bindPlayer(preview, asset, {userInitiated: true, onError: e => report(e.message, true)});
      }
    }
    preview.hidden = !asset;
    $('feedback-clip-empty').hidden = Boolean(asset) || !editable;
  }

  function renderTeacherText(visible) {
    const linked = Boolean(item?.responseLibraryId);
    $('feedback-text-editor').hidden = !visible || linked;
    const display = $('feedback-note-display');
    const text = visible && linked ? commentDisplayText(item) : '';
    display.textContent = text;
    display.hidden = !text;
  }

  function clearEvaluationPreview(clearClips = false) {
    if (clearClips) $('attached-clips').replaceChildren();
    clearMediaPlayer(preview);
    preview.pause();
    preview.removeAttribute('src');
    preview.load();
    preview.dataset.evaluationAsset = '';
  }

  function applyQuizReviewActionButtons(showWrittenEditor, editable) {
    const doneBtn = $('done-feedback');
    if (doneBtn) { doneBtn.hidden = !showWrittenEditor || !editable; doneBtn.textContent = 'Done'; }
    const removeBtn = $('remove-feedback');
    if (removeBtn) { removeBtn.hidden = !showWrittenEditor || !editable; removeBtn.textContent = 'Remove Feedback'; }
    publish.hidden = !showWrittenEditor || !editable || Boolean(item && item.status === 'published');
    const saveLibBtn = $('feedback-save-library');
    if (saveLibBtn) saveLibBtn.hidden = !showWrittenEditor || !editable;
  }

  function renderQuizReviewMode({automatic, editable, noteOptional, clipEditControls, clipPreview, publishedText}) {
    $('no-feedback').hidden = Boolean(activeQuizQuestion);
    $('feedback-editor').hidden = !activeQuizQuestion;
    if (!activeQuizQuestion) {
      clearEvaluationPreview();
      return;
    }
    if (timeLabel) timeLabel.textContent = 'Question at';
    if (noteLabelTextNode) noteLabelTextNode.textContent = defaultNoteLabel;
    if (noteOptional) noteOptional.hidden = false;
    $('feedback-start').value = convertMsToSeconds(activeQuizQuestion.timestampMs).toFixed(2);
    captureTimeBtn.hidden = true;
    quizFields.hidden = true;
    quizStudentView.hidden = false;
    const {isMc} = renderQuizStudentSection(activeQuizQuestion, {allowAnswer: false});
    const showWrittenEditor = !isMc && Boolean(item);
    if (clipEditControls) clipEditControls.hidden = !showWrittenEditor || !editable;
    if (clipPreview) clipPreview.hidden = !showWrittenEditor;
    renderTeacherText(showWrittenEditor && editable);
    if (publishedText) publishedText.hidden = true;
    applyQuizReviewActionButtons(showWrittenEditor, editable);
    updateEditorControls();
    if (!showWrittenEditor) {
      clearEvaluationPreview(true);
      return;
    }
    const noteEl = $('feedback-note');
    if (noteEl) noteEl.value = commentDisplayText(item);
    renderFeedbackClip(item, editable, automatic);
  }

  function renderQuizModeEditorOrStudent({automatic, editable, clipPreview, publishedText}) {
    if (!editable) {
      const {isMc} = renderQuizStudentSection(item, {allowAnswer: true});
      const pubFb = !isMc && context && context.getPublishedQuestionFeedback
        ? (context.getPublishedQuestionFeedback(item.id) || null)
        : null;
      if (!pubFb) {
        clearEvaluationPreview(true);
        return;
      }
      const fbText = commentDisplayText(pubFb);
      if (publishedText) {
        publishedText.hidden = !fbText;
        if ($('published-feedback-note')) $('published-feedback-note').value = fbText;
      }
      const videos = pubFb.content && pubFb.content.videos;
      if (clipPreview) clipPreview.hidden = !(videos && videos[0] && videos[0].assetId);
      renderFeedbackClip(pubFb, false, automatic);
      return;
    }
    clearEvaluationPreview();
    const q = normalizeQuizQuestionForSave(item.question);
    item.question = q;
    quizFormatSelect.value = q.format;
    quizMcBox.hidden = q.format !== 'multiple_choice';
    if (q.format === 'multiple_choice') {
      const lines = q.options.map(o => o.text).join('\n');
      if (quizChoicesInput.value.trim() !== lines.trim()) quizChoicesInput.value = lines;
      syncQuizCorrectSelect(q.options, q.correctOptionId);
    } else {
      quizChoicesInput.value = '';
      syncQuizCorrectSelect([], null);
    }
  }

  function applyStandardEvaluationChrome({editable, quizMode, noteOptional, clipEditControls, clipPreview, publishedText}) {
    if (clipEditControls) clipEditControls.hidden = !editable || quizMode;
    if (clipPreview) clipPreview.hidden = quizMode;
    renderTeacherText(editable);
    if (publishedText) publishedText.hidden = editable || quizMode;
    captureTimeBtn.hidden = !editable;
    quizFields.hidden = !editable || !quizMode;
    quizStudentView.hidden = editable || !quizMode;
    if (timeLabel) timeLabel.textContent = quizMode ? 'Quiz at' : defaultTimeLabel;
    if (noteLabelTextNode) noteLabelTextNode.textContent = quizMode ? 'Question prompt' : defaultNoteLabel;
    if (noteOptional) noteOptional.hidden = quizMode;
    updateEditorControls();
    $('no-feedback').hidden = Boolean(item);
    $('feedback-editor').hidden = !item;
  }

  function render(automatic = false) {
    renderTimeline();
    const editable = canEdit();
    const quizReview = isQuizReview();
    const quizMode = isQuizContext();
    renderedEditable = editable;
    const clipEditControls = $('feedback-clip-edit-controls');
    const clipPreview = $('feedback-clip-preview');
    const publishedText = $('published-feedback-text');
    const noteOptional = noteLabel ? noteLabel.querySelector('.optional') : null;
    removeClipButton = null;
    if (privateNoteEditor) privateNoteEditor.hidden = !editable || item?.purpose !== 'timedFeedback';
    if (privateNote) privateNote.value = editable ? annotationPrivateNote(item) : '';

    if (quizReview) {
      renderQuizReviewMode({automatic, editable, noteOptional, clipEditControls, clipPreview, publishedText});
      return;
    }

    applyStandardEvaluationChrome({editable, quizMode, noteOptional, clipEditControls, clipPreview, publishedText});
    if (!item) {
      clearEvaluationPreview();
      return;
    }
    const displayNote = commentDisplayText(item);
    $('feedback-start').value = convertMsToSeconds(item.timestampMs).toFixed(2);
    const noteEl = $('feedback-note');
    if (noteEl) noteEl.value = displayNote;
    const pubNoteEl = $('published-feedback-note');
    if (pubNoteEl) pubNoteEl.value = displayNote;
    const doneBtn = $('done-feedback');
    if (doneBtn) { doneBtn.hidden = !editable; doneBtn.textContent = 'Done'; }
    const removeBtn = $('remove-feedback');
    if (removeBtn) { removeBtn.hidden = !editable; removeBtn.textContent = quizMode ? 'Remove Quiz' : 'Remove Feedback'; }
    publish.hidden = !editable || item.status === 'published';
    const saveLibBtn = $('feedback-save-library');
    if (saveLibBtn) saveLibBtn.hidden = !editable || quizMode;

    if (quizMode) {
      renderQuizModeEditorOrStudent({automatic, editable, clipPreview, publishedText});
      return;
    }
    renderFeedbackClip(item, editable, automatic);
  }

  function hasPendingWork() {
    return busy || Boolean(library?.pending()) || changed() || pending.size > 0;
  }

  function create() {
    if (busy || !canEdit()) return;
    stage();
    playback.clearPaused();
    handoff.cancel();
    player.pause();
    panel.hidden = false;
    const at = Math.max(0, Math.min(Number.isFinite(player.duration) ? player.duration : Infinity, player.currentTime || 0));
    select(makeDraftAnnotation({
      owner: context.owner,
      authorId: context.authorId,
      purpose: context.purpose || 'timedFeedback',
      videoInstanceId: context.videoInstanceId,
      timestampMs: convertSecondsToMs(at)
    }));
    requestAnimationFrame(() => $('feedback-note').focus());
  }

  function hide() {
    handoff.cancel();
    playback.clearPaused();
    panel.hidden = true;
    item = null;
    activeQuizQuestion = null;
    original = '';
    clearMediaPlayer(preview);
    preview.pause();
    preview.removeAttribute('src');
    preview.load();
    preview.dataset.evaluationAsset = '';
    renderTimeline();
  }

  function close(force = false) {
    if (!context) return true;
    if (!force && hasPendingWork()) {
      if (busy || !confirm('Discard unsaved feedback?')) return false;
    }
    hide();
    context = null;
    pending.clear();
    activeOperation = null;
    busy = false;
    playback.reset(0);
    list.replaceChildren();
    list.hidden = true;
    return true;
  }

  async function resume() {
    hide();
    try {
      await playback.resume();
    } catch (error) {
      report(error.message, true);
    }
  }

  async function run(action) {
    if (!canMutate() || !item) return;
    const operation = {current: context, target: item};
    busy = true;
    activeOperation = operation;
    updateEditorControls();
    try {
      await action(operation);
    } catch (error) {
      if (!destroyed && context === operation.current) report(error.message, true);
    } finally {
      if (activeOperation === operation) {
        busy = false;
        activeOperation = null;
        if (!destroyed) {
          if (item && renderedEditable !== canEdit()) render();
          else updateEditorControls();
        }
      }
    }
  }

  function persistResultMessage(remove, nextStatus, queued) {
    if (remove) return queued ? 'Removal saved on this device.' : 'Removed.';
    if (nextStatus === 'published') return queued ? 'Saved on this device.' : 'Published.';
    return queued ? 'Saved on this device.' : 'Saved as draft.';
  }

  function validateTargetBeforePersist(target, remove) {
    if (remove) return;
    if (target && target.purpose === 'quizQuestion') {
      if (!commentDisplayText(target)) throw Error('Enter a question prompt before saving.');
      const q = normalizeQuizQuestionForSave(target.question);
      if (q.format === 'multiple_choice' && q.options.length < 2) {
        throw Error('Add at least 2 choices (one per line) for a multiple-choice question.');
      }
      target.question = q;
    }
    if (!hasAnnotationContent(target)) throw Error('Add text, a video, or a private note before saving.');
  }

  function applyPersistedSelection(entry, remove) {
    if (!item || item.id !== entry.id) {
      renderTimeline();
      return;
    }
    if (remove) {
      if (isQuizReview() && activeQuizQuestion) { select(activeQuizQuestion); return; }
      item = null;
      original = '';
      render();
      return;
    }
    if (isQuizReview() && activeQuizQuestion) {
      item = structuredClone(entry);
      isNewDraft = false;
      original = snapshot();
      render();
      return;
    }
    select(entry);
  }

  async function persist({current, target}, nextStatus, remove = false) {
    validateTargetBeforePersist(target, remove);
    const entry = {...structuredClone(target), status: nextStatus, updatedAt: nextRecordUpdatedAt(target)};
    report(remove ? 'Removing…' : 'Saving…');
    const saveResult = await current.save(entry, remove, current.entries);
    if (destroyed || context !== current || !canView()) return false;
    const savedEntries = Array.isArray(saveResult) ? saveResult : ((saveResult && saveResult.entries) || []);
    const queued = Boolean(!Array.isArray(saveResult) && saveResult && saveResult.queued);
    const selectionStayed = item === target;
    pending.delete(isQuizReview() ? (entry.questionId || entry.id) : entry.id);
    current.entries = savedEntries.sort((a, b) => (a.timestampMs || 0) - (b.timestampMs || 0));
    applyPersistedSelection(entry, remove);
    report(persistResultMessage(remove, nextStatus, queued));
    return selectionStayed;
  }

  async function attachLocalFeedbackVideo({current, target}, chosenFile) {
    if (destroyed || context !== current || !canEdit()) throw Error('The selected video changed or is locked.');
    if (typeof current.acceptVideo !== 'function') throw Error('Video acceptance is unavailable.');
    const result = await current.acceptVideo({file: chosenFile, annotation: structuredClone(target)});
    if (destroyed || context !== current) return;
    const savedAnnotation = result?.annotation;
    if (!savedAnnotation) return;
    pending.delete(isQuizReview() ? (savedAnnotation.questionId || savedAnnotation.id) : savedAnnotation.id);
    if (Array.isArray(result.entries)) {
      current.entries = result.entries.sort((a, b) => (a.timestampMs || 0) - (b.timestampMs || 0));
    }
    if (item?.id === target.id) {
      if (isQuizReview() && activeQuizQuestion) {
        item = structuredClone(savedAnnotation);
        isNewDraft = false;
        original = snapshot();
        render();
      } else {
        select(savedAnnotation);
      }
    } else {
      renderTimeline();
    }
    if (current.purpose === 'timedInstruction') {
      report(globalThis.navigator?.onLine === false
        ? 'Timed instruction video saved on this device.'
        : 'Timed instruction video saved on this device. Synchronizing…');
    } else {
      report(savedAnnotation.status === 'published'
        ? 'Feedback video saved on this device.'
        : 'Feedback video saved on this device as draft.');
    }
  }

  async function done(operation) {
    if (!canEdit()) throw Error('The selected video changed or is locked.');
    const saved = context.entries.some(e => e.id === item.id);
    if (!hasAnnotationContent(item)) {
      if (saved) throw Error('Remove this item to delete its content.');
      pending.delete(item.id);
      item = null;
      original = '';
    } else if (!saved || changed() || pending.has(item.id)) {
      const selectionStayed = await persist(operation, item.status === 'published' ? 'published' : 'draft');
      if (!selectionStayed) return;
    }
    if (!destroyed && canEdit()) await resume();
  }

  $('close-feedback').onclick = () => {
    stage();
    hide();
  };

  function buildSubmittedQuizAnswer(targetItem) {
    const q = targetItem.question;
    const isMc = Boolean(q && q.format === 'multiple_choice' && Array.isArray(q.options) && q.options.length > 0);
    let selectedOptionId = null;
    let textAnswer = null;
    if (isMc) {
      const chosen = quizStudentChoices.querySelector('input[type="radio"]:checked');
      if (!chosen || !chosen.value) {
        report('Select an answer choice to continue.', true);
        return null;
      }
      selectedOptionId = chosen.value;
    } else {
      const trimmed = quizStudentText.value.trim();
      if (!trimmed) {
        report('Enter an answer to continue.', true);
        return null;
      }
      if (trimmed.length > 4000) {
        report('Written quiz answer must be 4,000 characters or fewer.', true);
        return null;
      }
      textAnswer = trimmed;
    }
    return {
      questionId: targetItem.id,
      format: isMc ? 'multiple_choice' : 'written',
      selectedOptionId,
      textAnswer,
      answeredAt: Date.now()
    };
  }

  quizStudentSubmit.onclick = async () => {
    const ctx = context;
    if (submittingQuizAnswer || !item || !isQuizContext() || canEdit()) return;
    if (!ctx || !ctx.canAnswerQuiz || !ctx.canAnswerQuiz() || typeof ctx.submitQuizAnswer !== 'function') return;
    const quizAnswer = buildSubmittedQuizAnswer(item);
    if (!quizAnswer) return;
    submittingQuizAnswer = true;
    render();
    try {
      await ctx.submitQuizAnswer(item, quizAnswer);
      if (destroyed) return;
      report('Answer saved. You may continue watching.');
      render();
    } catch (error) {
      if (!destroyed) report((error && error.message) || 'Could not save your answer.', true);
    } finally {
      submittingQuizAnswer = false;
      if (!destroyed) render();
    }
  };

  if (allowAuthoring) {
    const syncPlayerTimeToDraft = () => {
      if (destroyed || panel.hidden || !item || !isNewDraft || manualTimestamp || !canMutate() || isQuizReview()) return;
      const at = Math.max(0, Math.min(Number.isFinite(player.duration) ? player.duration : Infinity, player.currentTime || 0));
      item.timestampMs = convertSecondsToMs(at);
      $('feedback-start').value = convertMsToSeconds(item.timestampMs).toFixed(2);
      renderTimeline();
    };
    player.addEventListener('timeupdate', syncPlayerTimeToDraft, {signal: evalAbort.signal});
    player.addEventListener('seeking', syncPlayerTimeToDraft, {signal: evalAbort.signal});
    player.addEventListener('pause', syncPlayerTimeToDraft, {signal: evalAbort.signal});

    captureTimeBtn.onclick = () => {
      if (!canMutate() || !item || isQuizReview()) return;
      const at = Math.max(0, Math.min(Number.isFinite(player.duration) ? player.duration : Infinity, player.currentTime || 0));
      manualTimestamp = false;
      item.timestampMs = convertSecondsToMs(at);
      item.updatedAt = nextRecordUpdatedAt(item);
      $('feedback-start').value = convertMsToSeconds(item.timestampMs).toFixed(2);
      renderTimeline();
    };
    quizFormatSelect.onchange = () => {
      if (!canMutate() || !item || !isQuizContext()) return;
      const nextFormat = quizFormatSelect.value === 'written' ? 'written' : 'multiple_choice';
      if (nextFormat === 'written') {
        item.question = {format: 'written'};
      } else {
        const options = parseQuizChoiceLines(quizChoicesInput.value, item.question?.options || []);
        item.question = {format: 'multiple_choice', options, correctOptionId: null};
      }
      item.updatedAt = nextRecordUpdatedAt(item);
      quizMcBox.hidden = nextFormat !== 'multiple_choice';
      syncQuizCorrectSelect(item.question.options || [], item.question.correctOptionId || null);
      updateEditorControls();
    };
    quizChoicesInput.oninput = () => {
      if (!canMutate() || !item || !isQuizContext()) return;
      const prev = item.question?.options || [];
      const options = parseQuizChoiceLines(quizChoicesInput.value, prev);
      const prevCorrect = item.question?.correctOptionId || null;
      const correctOptionId = prevCorrect && options.some(o => o.id === prevCorrect) ? prevCorrect : null;
      item.question = {format: 'multiple_choice', options, correctOptionId};
      item.updatedAt = nextRecordUpdatedAt(item);
      syncQuizCorrectSelect(options, correctOptionId);
      updateEditorControls();
    };
    quizCorrectSelect.onchange = () => {
      if (!canMutate() || !item || !isQuizContext()) return;
      const options = item.question?.options || [];
      const selectedId = quizCorrectSelect.value || null;
      item.question = {
        format: 'multiple_choice',
        options,
        correctOptionId: selectedId && options.some(o => o.id === selectedId) ? selectedId : null
      };
      item.updatedAt = nextRecordUpdatedAt(item);
      updateEditorControls();
    };
    $('feedback-start').onchange = () => {
      if (!canMutate() || !item || isQuizReview()) return;
      const value = Number($('feedback-start').value);
      if (Number.isFinite(value) && value >= 0 && (!Number.isFinite(player.duration) || value <= player.duration)) {
        manualTimestamp = true;
        item.timestampMs = convertSecondsToMs(value);
        item.updatedAt = nextRecordUpdatedAt(item);
        renderTimeline();
      } else {
        report('Choose a timestamp within the video.', true);
        $('feedback-start').value = convertMsToSeconds(item.timestampMs).toFixed(2);
      }
    };
    $('feedback-note').oninput = () => {
      if (!canMutate() || !item || item.responseLibraryId) return;
      item.content.richText = createRichTextParagraph($('feedback-note').value);
      item.updatedAt = nextRecordUpdatedAt(item);
      updateEditorControls();
      renderTimeline();
    };
    if (privateNote) privateNote.oninput = () => {
      if (!canMutate() || item?.purpose !== 'timedFeedback') return;
      delete item.private_note;
      if (privateNote.value.trim()) item.privateNote = privateNote.value;
      else delete item.privateNote;
      item.updatedAt = nextRecordUpdatedAt(item);
      updateEditorControls();
      renderTimeline();
    };
    $('done-feedback').onclick = () => void run(done);
    publish.onclick = () => void run(operation => persist(operation, 'published'));
    const handleRemoveFeedbackOperation = async operation => {
      const qId = activeQuizQuestion && activeQuizQuestion.id;
      const existsOnServer = isQuizReview()
        ? Boolean(context.getQuestionFeedback && context.getQuestionFeedback(qId))
        : context.entries.some(e => e.id === item.id);
      if (existsOnServer) {
        await persist(operation, item.status, true);
        return;
      }
      pending.delete(isQuizReview() ? (qId || item.id) : item.id);
      if (isQuizReview() && activeQuizQuestion) {
        select(activeQuizQuestion);
      } else {
        item = null;
        original = '';
        render();
      }
    };
    $('remove-feedback').onclick = () => {
      if (canMutate() && item && confirm('Remove this item?')) {
        void run(handleRemoveFeedbackOperation);
      }
    };
    $('editor-upload').onclick = () => {
      if (!canMutate() || !item) return;
      uploadTarget = item;
      file.click();
    };
    file.onchange = () => {
      const chosen = file.files[0];
      const target = uploadTarget;
      file.value = '';
      uploadTarget = null;
      if (chosen && item === target && !item?.responseLibraryId) {
        void run(async operation => {
          report('Preparing feedback video…');
          await attachLocalFeedbackVideo(operation, chosen);
        });
      }
    };
    $('editor-record').onclick = () => {
      if (item?.responseLibraryId) return;
      void run(async operation => {
        recording = true;
        let recordedLocalFile = null;
        try {
          await new Promise((resolve, reject) => {
            void recordStudentSubmission({
              submitLabel: 'Use video',
              onClose: () => resolve(undefined),
              onSubmit: async recordedFile => {
                recordedFile.recordingSource = 'camera';
                recordedLocalFile = recordedFile;
              }
            }).catch(reject);
          });
        } finally {
          recording = false;
        }
        if (recordedLocalFile) await attachLocalFeedbackVideo(operation, recordedLocalFile);
      });
    };
  }

  function isPublishedAutoPauseEntry(entry) {
    if (entry.status !== 'published') return false;
    if (entry.purpose !== 'quizQuestion' || canEdit()) return true;
    return !(typeof context?.getQuizAnswer === 'function' && context.getQuizAnswer(entry.id));
  }

  const playback = createTimedMarkerPlayback({
    player,
    markerList: list,
    getEntries: () => context?.entries || [],
    getPublishedEntries: () => (context?.entries || []).filter(isPublishedAutoPauseEntry),
    isActive: () => canView(),
    isBusy: () => busy || changed() || pending.size > 0,
    onSeekAway: () => handoff.cancel(),
    onHit: hit => {
      const targetSec = convertMsToSeconds(hit.timestampMs);
      if (!context.seek(targetSec)) return false;
      panel.hidden = false;
      select(hit, true);
      const current = context;
      const assetId = hit.content?.videos?.[0]?.assetId || '';
      if (assetId) {
        clearMediaPlayer(preview);
        void handoff.start(assetId, () =>
          context === current && canView() && item?.id === hit.id && player.paused && Math.abs(player.currentTime - targetSec) < 0.15
        );
      } else {
        handoff.cancel();
      }
      return true;
    }
  });

  function shouldIgnoreShortcut(event) {
    return Boolean(
      event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.repeat || !canView() ||
      event.target.closest('input,textarea,select,[contenteditable],dialog') ||
      root.ownerDocument.querySelector('dialog[open]')
    );
  }

  function stepMarker(direction) {
    stage();
    const all = entries();
    if (!all.length) return false;
    const index = all.findIndex(e => e.id === item?.id);
    const entry = all[index < 0 ? (direction < 0 ? all.length - 1 : 0) : (index + direction + all.length) % all.length];
    selectMarker(entry);
    return true;
  }

  function shortcut(event) {
    if (shouldIgnoreShortcut(event)) return;
    const key = event.key.toLowerCase();
    const keys = {...DEFAULT_KEYS, ...getShortcuts()};
    if (canMutate() && key === keys.feedback) {
      event.preventDefault();
      create();
    } else if (canMutate() && !panel.hidden && item && key === keys.record) {
      event.preventDefault();
      $('editor-record').click();
    } else if (key === keys.previous || key === keys.next) {
      if (stepMarker(key === keys.previous ? -1 : 1)) event.preventDefault();
    }
  }

  root.ownerDocument.addEventListener('keydown', shortcut, true);

  if (!allowAuthoring) {
    $('feedback-clip-edit-controls').remove();
    $('feedback-text-editor').remove();
    privateNoteEditor?.remove();
    $('done-feedback').parentElement.remove();
    quizFields.remove();
    captureTimeBtn.remove();
    file.remove();
  }

  function refreshContext(next) {
    if (!canEdit() && pending.size) {
      pending.clear();
      report('Editing is no longer available.', true);
    }
    const selectedWasSaved = item && context.entries.some(entry => entry.id === item.id);
    Object.assign(context, next);
    if (item && (selectedWasSaved || !canEdit())) {
      const latest = context.entries.find(e => e.id === item.id);
      if (!latest) hide();
      else if (JSON.stringify(latest) !== snapshot()) {
        handoff.cancel();
        select(latest);
      } else if (renderedEditable !== canEdit()) render();
    }
  }

  function activateContext(next) {
    if (context?.key === next.key) {
      if (!canEdit() || (!changed() && !pending.size)) refreshContext(next);
      return true;
    }
    if (!close()) return false;
    context = next;
    playback.syncTime(player.currentTime || 0);
    return true;
  }

  function showEvaluationEntry({createNew, entryId}) {
    stage();
    panel.hidden = false;
    status.textContent = '';
    status.hidden = true;
    if (createNew) {
      if (!canEdit()) return false;
      create();
      return true;
    }
    const all = entries();
    if (all.length) select(all.find(e => e.id === entryId) || all[0]);
    else {
      item = null;
      original = '';
      render();
    }
    return true;
  }

  return {
    panel,
    open(next, {createNew = false, entryId = null, show = true} = {}) {
      if (destroyed || busy || (createNew && (!allowAuthoring || !next.canEdit()))) return false;
      if (!activateContext(next)) return false;
      if (show) return showEvaluationEntry({createNew, entryId});
      renderTimeline();
      return true;
    },
    close,
    showEntry(entryId) {
      if (destroyed || !context || !canView()) return false;
      const target = entries().find(e => e.id === entryId);
      if (!target) return false;
      panel.hidden = false;
      if (item?.id !== target.id) select(target, true);
      else render(true);
      return true;
    },
    hasPendingWork,
    isRecording() { return recording; },
    renderTimeline,
    destroy() {
      destroyed = true;
      evalAbort.abort();
      close(true);
      handoff.destroy();
      playback.destroy();
      root.ownerDocument.removeEventListener('keydown', shortcut, true);
      panel.remove();
    }
  };
}
