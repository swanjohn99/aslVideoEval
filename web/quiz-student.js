// Canonical Student Quiz participation controller (video and non-video quizzes).
// Uses ONE question lookup (listQuizQuestions), ONE answer store (studentResponseStore),
// and ONE attempt flow (startQuizAttempt). Preserves the approved Studio quiz UI.
import {attachPlaybackSpeedControls} from './playback-speed.js';
import {clearMediaPlayer} from './media-session.js';
import {createTimedMarkerPlayback} from './studio-timed-markers.js';
import {
  clampQuizSeekMs,
  isNonVideoQuizAssignment,
  listQuizQuestions,
  nextUnansweredCheckpoint,
  resolveQuizVideoPlacement
} from '../shared/classes-data/quiz.js';
import {commentDisplayText} from '../shared/classes-data/studio-records.js';
import {createQuizEl as el, formatMsClock} from './studio-question-controls.js';

function collectAnsweredMap(record) {
  const map = new Map();
  const serverAnswers = record?.server?.submitted_data?.quiz?.answers || [];
  for (const ans of serverAnswers) {
    if (ans?.questionId) map.set(ans.questionId, ans);
  }
  const pendingPatches = Array.isArray(record?.pending_patches) ? record.pending_patches : [];
  for (const entry of pendingPatches) {
    const qa = entry?.patch?.quizAnswer;
    if (qa?.questionId && !map.has(qa.questionId)) {
      map.set(qa.questionId, {
        questionId: qa.questionId,
        format: qa.format,
        selectedOptionId: qa.selectedOptionId ?? null,
        textAnswer: qa.textAnswer ?? null,
        locked: true,
        pending: true
      });
    }
  }
  return map;
}

export async function mountStudentQuiz(root, assignment, storage) {
  if (!root) return;
  const doc = root.ownerDocument || document;
  delete root.dataset.quizUnsaved;
  delete root.dataset.quizSubmitting;
  clearMediaPlayer(root.querySelector('video'));

  if (!assignment || assignment.assessment?.type !== 'quiz') {
    root.replaceChildren(el(doc, 'p', 'muted', 'This quiz is unavailable.'));
    return;
  }

  const accountId = storage?.user?.id || null;
  const responseStore = storage?.studentResponseStore || null;
  const assignmentVersion = String(assignment.definition_revision || assignment.content_revision_id || assignment.version || 'v1');
  const questions = listQuizQuestions(assignment, {publishedOnly: true});
  const nonVideo = isNonVideoQuizAssignment(assignment);
  const videoPlacement = nonVideo ? null : resolveQuizVideoPlacement(assignment);

  if (!questions.length) {
    root.replaceChildren(el(doc, 'p', 'muted', 'This quiz does not have any published questions yet.'));
    return;
  }
  if (!nonVideo && !videoPlacement?.placement?.assetId) {
    root.replaceChildren(el(doc, 'p', 'muted', 'This video quiz is missing its instructional video.'));
    return;
  }

  root.replaceChildren(el(doc, 'p', 'muted', 'Loading quiz…'));

  let record = null;
  if (responseStore) {
    try {
      record = await responseStore.getResponse(assignment.id, {refresh: true});
    } catch {
      record = await responseStore.getResponse(assignment.id, {refresh: false}).catch(() => null);
    }
  }
  if (!root.isConnected || (accountId && storage?.user?.id !== accountId)) return;

  const answeredMap = collectAnsweredMap(record);
  const serverQuiz = record?.server?.submitted_data?.quiz || null;
  let activeAttemptId = serverQuiz?.attemptId || null;
  const expiresAt = serverQuiz?.expiresAt ?? null;
  const timeLimitSeconds = assignment.assessment?.time_limit_seconds ?? null;
  const maxAttempts = assignment.assessment?.max_attempts ?? null;
  const timeExpired = expiresAt !== null && Date.now() > expiresAt;
  const quizLocked = Boolean(record?.server?.locked) ||
    timeExpired ||
    assignment.can_submit === false ||
    Boolean(assignment.scheduled) ||
    Boolean(assignment.closed);

  // Timed quizzes must be started online before answering.
  if (timeLimitSeconds && !activeAttemptId && !quizLocked) {
    const startWrap = el(doc, 'div', 'student-quiz-panel');
    startWrap.append(
      el(doc, 'div', 'question-heading', nonVideo ? 'TIMED QUIZ' : 'TIMED VIDEO QUIZ'),
      el(doc, 'h2', '', assignment.title || 'Quiz'),
      el(doc, 'p', '', `Time limit: ${formatMsClock(timeLimitSeconds * 1000)}. Starting requires an internet connection.`)
    );
    const startBtn = el(doc, 'button', 'primary', 'Start timed quiz');
    startBtn.type = 'button';
    startBtn.dataset.quizStartAttempt = '1';
    const startStatus = el(doc, 'p', 'student-quiz-status');
    startStatus.setAttribute('role', 'status');
    startStatus.setAttribute('aria-live', 'polite');
    startBtn.onclick = async () => {
      if (!responseStore) return;
      startBtn.disabled = true;
      startStatus.textContent = 'Starting attempt…';
      try {
        await responseStore.startQuizAttempt({
          assignment_id: assignment.id,
          class_id: assignment.class_id,
          assignment_version: assignmentVersion
        });
        await mountStudentQuiz(root, assignment, storage);
      } catch (error) {
        startStatus.textContent = error?.message || 'Could not start timed quiz.';
        startBtn.disabled = false;
      }
    };
    startWrap.append(startBtn, startStatus);
    root.replaceChildren(startWrap);
    return;
  }

  // Shared question rendering + submission helper for both video and non-video quizzes.
  const renderQuestionForm = (container, question, {onSubmitted, statusEl}) => {
    container.replaceChildren();
    if (!question) {
      const done = el(doc, 'p', '', 'All quiz questions have been answered.');
      container.append(done);
      if (record?.server?.published_at && serverQuiz?.score) {
        const s = serverQuiz.score;
        container.append(el(
          doc,
          'p',
          'student-quiz-status',
          `Published score: ${s.earnedPoints} / ${s.possiblePoints} (${s.correctCount} correct · ${s.wrongCount} wrong${s.pendingReviewCount ? ` · ${s.pendingReviewCount} pending review` : ''})`
        ));
      }
      if (maxAttempts === null || (serverQuiz?.attemptNumber || 1) < maxAttempts) {
        if (!quizLocked && responseStore && answeredMap.size >= questions.length) {
          const retryBtn = el(doc, 'button', 'secondary', 'Start new attempt');
          retryBtn.type = 'button';
          retryBtn.dataset.quizRetryAttempt = '1';
          retryBtn.onclick = async () => {
            retryBtn.disabled = true;
            try {
              await responseStore.startQuizAttempt({
                assignment_id: assignment.id,
                class_id: assignment.class_id,
                assignment_version: assignmentVersion
              });
              await mountStudentQuiz(root, assignment, storage);
            } catch (error) {
              if (statusEl) statusEl.textContent = error?.message || 'Could not start a new attempt.';
              retryBtn.disabled = false;
            }
          };
          container.append(retryBtn);
        }
      }
      return;
    }

    const promptText = commentDisplayText(question) || 'Question';
    container.append(el(doc, 'p', '', promptText));
    const existing = answeredMap.get(question.id);
    if (existing) {
      const badge = el(doc, 'p', 'student-quiz-status', existing.pending ? 'Answer saved offline (pending sync).' : 'Answer submitted and locked.');
      container.append(badge);
      return;
    }

    const form = el(doc, 'form');
    let getValue = () => null;
    if (question.question.format === 'multiple_choice') {
      const fieldset = el(doc, 'fieldset', 'student-quiz-fieldset');
      const legend = el(doc, 'legend', 'sr-only', promptText);
      fieldset.append(legend);
      const radioName = `quiz-q-${question.id}`;
      for (const opt of question.question.options || []) {
        const label = el(doc, 'label', 'student-quiz-choice');
        const input = el(doc, 'input');
        input.type = 'radio';
        input.name = radioName;
        input.value = opt.id;
        input.disabled = quizLocked;
        input.onchange = () => { root.dataset.quizUnsaved = '1'; };
        label.append(input, el(doc, 'span', '', opt.text));
        fieldset.append(label);
      }
      form.append(fieldset);
      getValue = () => {
        const checked = form.querySelector(`input[name="${radioName}"]:checked`);
        return checked ? {selectedOptionId: checked.value, textAnswer: null} : null;
      };
    } else {
      const inputId = `quiz-text-${question.id}`;
      const label = el(doc, 'label', 'sr-only', promptText);
      label.htmlFor = inputId;
      const textarea = el(doc, 'textarea');
      textarea.id = inputId;
      textarea.placeholder = 'Write your answer…';
      textarea.disabled = quizLocked;
      textarea.oninput = () => { root.dataset.quizUnsaved = '1'; };
      form.append(label, textarea);
      getValue = () => {
        const text = textarea.value.trim();
        return text ? {selectedOptionId: null, textAnswer: text} : null;
      };
    }

    const submitBtn = el(doc, 'button', 'primary', 'Submit answer');
    submitBtn.type = 'submit';
    submitBtn.disabled = quizLocked;
    form.append(submitBtn);

    form.onsubmit = async event => {
      event.preventDefault();
      if (quizLocked || !responseStore) return;
      const val = getValue();
      if (!val) {
        if (statusEl) statusEl.textContent = 'Select or enter an answer before submitting.';
        return;
      }
      submitBtn.disabled = true;
      root.dataset.quizSubmitting = '1';
      if (statusEl) statusEl.textContent = 'Saving answer…';
      try {
        const result = await responseStore.submitQuizAnswer({
          assignment_id: assignment.id,
          class_id: assignment.class_id,
          assignment_version: assignmentVersion,
          attemptId: activeAttemptId,
          questionId: question.id,
          format: question.question.format,
          selectedOptionId: val.selectedOptionId,
          textAnswer: val.textAnswer
        });
        if (result?.server?.submitted_data?.quiz?.attemptId) {
          activeAttemptId = result.server.submitted_data.quiz.attemptId;
        }
        const isQueued = Boolean(result?.queued);
        answeredMap.set(question.id, {
          questionId: question.id,
          format: question.question.format,
          selectedOptionId: val.selectedOptionId,
          textAnswer: val.textAnswer,
          locked: true,
          pending: isQueued
        });
        delete root.dataset.quizUnsaved;
        if (statusEl) {
          statusEl.textContent = isQueued
            ? 'Answer saved offline. It will sync when you reconnect.'
            : 'Answer saved and locked.';
        }
        onSubmitted?.(question);
      } catch (error) {
        if (statusEl) statusEl.textContent = error?.message || 'Could not save your answer.';
        submitBtn.disabled = false;
      } finally {
        delete root.dataset.quizSubmitting;
      }
    };
    container.append(form);
  };

  // NON-VIDEO QUIZ: participate directly in the center panel with no video required.
  if (nonVideo) {
    const panel = el(doc, 'section', 'student-quiz-panel');
    panel.setAttribute('aria-label', 'Quiz');
    const heading = el(doc, 'div', 'question-heading', 'QUIZ');
    const title = el(doc, 'h2', '', assignment.title || 'Quiz');
    const statusEl = el(doc, 'p', 'student-quiz-status');
    statusEl.setAttribute('role', 'status');
    statusEl.setAttribute('aria-live', 'polite');
    const questionRoot = el(doc, 'div');
    const listRoot = el(doc, 'div', 'student-quiz-list');

    const renderNonVideo = () => {
      const next = nextUnansweredCheckpoint(questions, new Set(answeredMap.keys()));
      renderQuestionForm(questionRoot, next, {
        statusEl,
        onSubmitted: () => renderNonVideo()
      });
      listRoot.replaceChildren();
      questions.forEach((q, idx) => {
        const done = answeredMap.has(q.id);
        const row = el(doc, 'div', done ? 'complete' : '', `${idx + 1}. ${commentDisplayText(q) || 'Question'}${done ? ' ✓' : ''}`);
        listRoot.append(row);
      });
    };

    panel.append(heading, title, statusEl, questionRoot, listRoot);
    root.replaceChildren(panel);
    renderNonVideo();
    return;
  }

  // VIDEO QUIZ: reuse approved video player, seeker, markers, and checkpoint panel.
  root.innerHTML = `
    <div class="student-quiz-layout">
      <section class="student-quiz-player" aria-label="Video quiz">
        <video class="student-quiz-video" playsinline preload="metadata" aria-label="Lesson video"></video>
        <div class="student-quiz-bar">
          <div class="student-quiz-time"><span data-time>00:00</span><span data-duration>00:00</span></div>
          <input class="student-quiz-slider" type="range" min="0" max="1" step=".05" value="0" aria-label="Video progress, limited to the next question">
          <div class="student-quiz-markers" aria-label="Video question checkpoints"></div>
          <div class="student-quiz-actions"><button type="button" data-play>▶ Play</button><span data-speed></span><span class="student-quiz-status" data-status role="status" aria-live="polite">Answer each checkpoint to continue.</span></div>
        </div>
      </section>
      <aside class="student-quiz-panel" aria-label="Video quiz questions">
        <div class="question-heading">VIDEO QUIZ</div><h2>Questions</h2><div data-question></div><div class="student-quiz-list" data-list></div>
      </aside>
    </div>`;

  const player = root.querySelector('video');
  const seek = root.querySelector('input[type=range]');
  const playBtn = root.querySelector('[data-play]');
  const timeEl = root.querySelector('[data-time]');
  const durationEl = root.querySelector('[data-duration]');
  const markersEl = root.querySelector('.student-quiz-markers');
  const statusEl = root.querySelector('[data-status]');
  const questionRoot = root.querySelector('[data-question]');
  const listRoot = root.querySelector('[data-list]');

  attachPlaybackSpeedControls(player, {
    container: root.querySelector('[data-speed]'),
    fullscreenTarget: root.querySelector('.student-quiz-layout'),
    onFullscreenError: error => { if (statusEl) statusEl.textContent = error?.message || 'Fullscreen unavailable.'; }
  });

  if (typeof storage?.attachMedia === 'function') {
    await storage.attachMedia(player, videoPlacement.placement.assetId).catch(() => {});
  }

  let activeCheckpoint = null;

  const getNextCheckpoint = () => nextUnansweredCheckpoint(questions, new Set(answeredMap.keys()));

  const renderMarkersAndList = () => {
    const durMs = Math.max(1000, Math.round((player.duration || 0) * 1000));
    markersEl.replaceChildren();
    listRoot.replaceChildren();
    questions.forEach((q, idx) => {
      const done = answeredMap.has(q.id);
      const marker = el(doc, 'button', `student-quiz-marker${done ? ' answered' : ''}`);
      marker.type = 'button';
      marker.style.left = `${Math.min(100, Math.max(0, (q.timestampMs / durMs) * 100))}%`;
      marker.title = `${formatMsClock(q.timestampMs)} · ${commentDisplayText(q) || 'Question'}`;
      marker.onclick = () => {
        const clampedMs = clampQuizSeekMs(q.timestampMs, getNextCheckpoint(), durMs);
        player.currentTime = clampedMs / 1000;
        if (q.id === activeCheckpoint?.id || done) {
          renderQuestionForm(questionRoot, q, {statusEl, onSubmitted: onAnswerSaved});
        }
      };
      markersEl.append(marker);

      const row = el(doc, 'div', done ? 'complete' : '', `${idx + 1}. ${formatMsClock(q.timestampMs)} — ${commentDisplayText(q) || 'Question'}${done ? ' ✓' : ''}`);
      listRoot.append(row);
    });
  };

  const onAnswerSaved = () => {
    activeCheckpoint = null;
    renderMarkersAndList();
    const next = getNextCheckpoint();
    if (!next) {
      renderQuestionForm(questionRoot, null, {statusEl});
      statusEl.textContent = 'All checkpoints answered.';
    } else {
      questionRoot.replaceChildren(el(doc, 'p', 'muted', `Next checkpoint at ${formatMsClock(next.timestampMs)}.`));
      void player.play?.().catch(() => {});
    }
  };

  const enforceGate = () => {
    const durMs = Number.isFinite(player.duration) && player.duration > 0 ? Math.round(player.duration * 1000) : 0;
    const next = getNextCheckpoint();
    const currentMs = Math.round((player.currentTime || 0) * 1000);
    if (next && currentMs >= next.timestampMs) {
      const clampedMs = clampQuizSeekMs(currentMs, next, durMs);
      if (Math.abs(currentMs - clampedMs) > 50) {
        player.currentTime = clampedMs / 1000;
      }
      if (!player.paused) player.pause();
      if (activeCheckpoint?.id !== next.id) {
        activeCheckpoint = next;
        statusEl.textContent = `Answer checkpoint at ${formatMsClock(next.timestampMs)} to continue.`;
        renderQuestionForm(questionRoot, next, {statusEl, onSubmitted: onAnswerSaved});
      }
    }
    timeEl.textContent = formatMsClock(Math.round((player.currentTime || 0) * 1000));
    seek.value = String(player.currentTime || 0);
  };

  player.addEventListener('loadedmetadata', () => {
    const dur = Number.isFinite(player.duration) ? player.duration : 0;
    seek.max = String(dur || 1);
    durationEl.textContent = formatMsClock(Math.round(dur * 1000));
    // Resume from earliest unanswered checkpoint when re-entering Studio.
    const next = getNextCheckpoint();
    if (answeredMap.size > 0 && next && next.timestampMs > 0) {
      player.currentTime = Math.min(dur, next.timestampMs / 1000);
    }
    renderMarkersAndList();
  });

  player.addEventListener('timeupdate', enforceGate);
  player.addEventListener('seeking', enforceGate);
  player.addEventListener('play', () => {
    playBtn.textContent = '⏸ Pause';
    enforceGate();
  });
  player.addEventListener('pause', () => { playBtn.textContent = '▶ Play'; });

  seek.addEventListener('input', () => {
    const durMs = Math.round((player.duration || 0) * 1000);
    const requestedMs = Math.round(Number(seek.value) * 1000);
    const clampedMs = clampQuizSeekMs(requestedMs, getNextCheckpoint(), durMs);
    player.currentTime = clampedMs / 1000;
    enforceGate();
  });

  playBtn.onclick = () => {
    if (activeCheckpoint && !answeredMap.has(activeCheckpoint.id)) {
      statusEl.textContent = 'Submit your answer to unlock playback.';
      return;
    }
    if (player.paused) void player.play?.().catch(() => {});
    else player.pause();
  };

  // Re-use shared marker playback helper if needed by host.
  void createTimedMarkerPlayback;
  renderMarkersAndList();
  const initialNext = getNextCheckpoint();
  if (!initialNext) {
    renderQuestionForm(questionRoot, null, {statusEl});
  } else {
    questionRoot.replaceChildren(el(doc, 'p', 'muted', `Next checkpoint at ${formatMsClock(initialNext.timestampMs)}.`));
  }
}
