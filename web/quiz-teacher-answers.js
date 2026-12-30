// Canonical Teacher Quiz Evaluation & Answer Sheet.
// Uses listQuizQuestions + scoreQuizAttempt + canonical /api/classes-data/teacher/responses endpoints.
import {uid} from './core.js';
import {listQuizQuestions, scoreQuizAttempt} from '../shared/classes-data/quiz.js';
import {commentDisplayText} from '../shared/classes-data/studio-records.js';
import {createQuizEl as el, formatMsClock} from './studio-question-controls.js';

async function fetchJson(path, options = {}) {
  const res = await fetch(path, {
    credentials: 'same-origin',
    cache: 'no-store',
    ...options,
    headers: {'Content-Type': 'application/json', ...(options.headers || {})}
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(body?.error?.message || body?.error || 'Request failed.');
  }
  return body;
}

export async function mountTeacherQuizAnswers(root, assignment) {
  if (!root) return;
  const doc = root.ownerDocument || document;
  root.replaceChildren(el(doc, 'h2', '', 'Quiz answer sheet'), el(doc, 'p', 'muted', 'Loading student answers…'));
  if (!assignment?.id || !assignment?.class_id) {
    root.replaceChildren(el(doc, 'h2', '', 'Quiz answer sheet'), el(doc, 'p', 'muted', 'Quiz metadata unavailable.'));
    return;
  }

  const questions = listQuizQuestions(assignment, {publishedOnly: true});
  try {
    const listData = await fetchJson(
      `/api/classes-data/teacher/responses/${encodeURIComponent(assignment.id)}?class_id=${encodeURIComponent(assignment.class_id)}`
    );
    if (!root.isConnected) return;
    const summaries = Array.isArray(listData?.responses) ? listData.responses : [];
    root.replaceChildren(el(doc, 'h2', '', 'Quiz answer sheet'), el(doc, 'p', 'muted', assignment.title || 'Quiz'));

    if (!summaries.length) {
      root.append(el(doc, 'p', 'muted', 'No student answers have been submitted yet.'));
      return;
    }

    const details = await Promise.all(
      summaries.map(async summary => {
        try {
          const detail = await fetchJson(
            `/api/classes-data/teacher/responses/${encodeURIComponent(assignment.id)}/${encodeURIComponent(summary.student_id)}`
          );
          return {summary, response: detail?.response || null};
        } catch {
          return {summary, response: null};
        }
      })
    );
    if (!root.isConnected) return;

    for (const {summary, response} of details) {
      const section = el(doc, 'section', 'teacher-quiz-student');
      const quizData = response?.submitted_data?.quiz || null;
      const answers = Array.isArray(quizData?.answers) ? quizData.answers : [];
      const teacherGrades = structuredClone(response?.teacher_feedback_data?.quizGrades || {});
      const score = scoreQuizAttempt(questions, answers, {teacherGrades});
      const answerByQ = new Map(answers.map(a => [a.questionId, a]));

      const heading = el(doc, 'div', 'teacher-quiz-student-heading');
      heading.append(el(doc, 'h3', '', summary.student_name || 'Student'));
      heading.append(el(
        doc,
        'strong',
        'teacher-quiz-score',
        `${score.earnedPoints} / ${score.possiblePoints} pts · ${score.correctCount} correct · ${score.wrongCount} wrong`
      ));
      section.append(heading);

      if (score.pendingReviewCount > 0) {
        section.append(el(doc, 'p', 'muted', `${score.pendingReviewCount} open-ended answer(s) awaiting teacher review`));
      }

      const gradeInputs = new Map();
      questions.forEach((question, index) => {
        const row = el(doc, 'article', 'teacher-quiz-answer');
        const timeLabel = question.timestampMs != null ? `[${formatMsClock(question.timestampMs)}] ` : '';
        row.append(el(doc, 'strong', '', `${index + 1}. ${timeLabel}${commentDisplayText(question) || 'Question'}`));
        const ans = answerByQ.get(question.id);
        if (!ans) {
          row.append(el(doc, 'p', 'muted', 'Not answered'));
          section.append(row);
          return;
        }
        if (question.question.format === 'multiple_choice') {
          const opts = Array.isArray(question.question.options) ? question.question.options : [];
          const chosenOpt = opts.find(o => o.id === ans.selectedOptionId);
          const correctOpt = opts.find(o => o.id === question.question.correctOptionId);
          const qScore = score.byQuestion[question.id];
          row.append(el(doc, 'p', '', `Student answer: ${chosenOpt ? chosenOpt.text : 'Unknown option'}`));
          row.append(el(doc, 'strong', 'teacher-quiz-result', qScore?.status === 'correct' ? 'Correct' : 'Wrong'));
          row.append(el(doc, 'p', 'muted', `Correct answer: ${correctOpt ? correctOpt.text : 'Not set'}`));
        } else {
          row.append(el(doc, 'p', '', `Student answer: ${ans.textAnswer || ''}`));
          const gradeLabel = el(doc, 'label', '', `Points (max ${question.question.points || 1}): `);
          const ptsInput = el(doc, 'input');
          ptsInput.type = 'number';
          ptsInput.min = '0';
          ptsInput.max = String(question.question.points || 1);
          ptsInput.step = '1';
          if (teacherGrades[question.id]?.earnedPoints != null) {
            ptsInput.value = String(teacherGrades[question.id].earnedPoints);
          }
          gradeInputs.set(question.id, ptsInput);
          gradeLabel.append(ptsInput);
          row.append(gradeLabel);
        }
        section.append(row);
      });

      const statusEl = el(
        doc,
        'p',
        'muted',
        response?.published_at ? 'Results published to student.' : 'Results not published yet.'
      );
      statusEl.setAttribute('role', 'status');
      const publishBtn = el(doc, 'button', 'primary small', response?.published_at ? 'Update published results' : 'Publish results');
      publishBtn.type = 'button';
      publishBtn.onclick = async () => {
        publishBtn.disabled = true;
        statusEl.textContent = 'Publishing results…';
        try {
          const nextGrades = {...teacherGrades};
          for (const [qId, input] of gradeInputs.entries()) {
            if (input.value !== '') {
              nextGrades[qId] = {earnedPoints: Number(input.value)};
            }
          }
          await fetchJson(
            `/api/classes-data/teacher/responses/${encodeURIComponent(assignment.id)}/${encodeURIComponent(summary.student_id)}/feedback`,
            {
              method: 'POST',
              body: JSON.stringify({
                expected_teacher_revision: response?.teacher_revision ?? 0,
                client_request_id: uid(),
                teacher_feedback: {
                  comments: response?.teacher_feedback_data?.comments || [],
                  annotations: response?.teacher_feedback_data?.annotations || [],
                  quizGrades: nextGrades
                },
                publish: true,
                publish_all: true
              })
            }
          );
          statusEl.textContent = 'Results published.';
          await mountTeacherQuizAnswers(root, assignment);
        } catch (error) {
          statusEl.textContent = error?.message || 'Could not publish results.';
          publishBtn.disabled = false;
        }
      };

      section.append(publishBtn, statusEl);
      root.append(section);
    }
  } catch (error) {
    if (root.isConnected) {
      root.replaceChildren(el(doc, 'h2', '', 'Quiz answer sheet'), el(doc, 'p', '', error?.message || 'Could not load quiz answers.'));
    }
  }
}
