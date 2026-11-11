// Teacher-only answer sheet. Grading is computed by the server from saved MCQ choices.
const clock = value => {
  const n = Math.floor(Math.max(0, Number(value) || 0));
  return String(Math.floor(n / 60)).padStart(2,'0') + ':' + String(n % 60).padStart(2,'0');
};
const node = (tag, className, value) => {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (value !== undefined) el.textContent = value;
  return el;
};
export async function mountTeacherQuizAnswers(root, assignment) {
  root.replaceChildren(node('h2','','Quiz answer sheet'), node('p','','Loading student answers…'));
  try {
    const response = await fetch('/api/assignments/' + encodeURIComponent(assignment.id) + '/quiz/answers', {credentials:'same-origin'});
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Could not load quiz answers.');
    if (!root.isConnected) return;
    root.replaceChildren(node('h2','','Quiz answer sheet'),node('p','muted',assignment.title || 'Quiz'));
    if (!data.students.length) {
      root.append(node('p','muted','No student answers have been submitted yet.'));
      return;
    }
    for (const student of data.students) {
      const section = node('section','teacher-quiz-student');
      const heading = node('div','teacher-quiz-student-heading');
      heading.append(node('h3','',student.name));
      const totals = node('strong','teacher-quiz-score',student.correct + ' correct · ' + student.wrong + ' wrong');
      totals.style.color = '#d97706';
      heading.append(totals);
      section.append(heading);
      if (student.ungraded) section.append(node('p','muted',student.ungraded + ' open-ended answer(s) awaiting teacher review'));
      const answers = new Map(student.answers.map(a => [a.question_id,a]));
      for (const [index,question] of data.questions.entries()) {
        const row = node('article','teacher-quiz-answer');
        row.style.cssText='padding:12px 0;border-top:1px solid #8884';
        row.append(node('strong','',(index+1) + '. ' + question.prompt));
        const answer = answers.get(question.id);
        if (!answer) {row.append(node('p','muted','Not answered'));section.append(row);continue;}
        const options = Array.isArray(question.options) ? question.options : [];
        const chosen = question.question_type === 'multiple_choice' ? options[Number(answer.answer)] ?? 'Invalid choice' : answer.answer;
        row.append(node('p','', 'Student answer: ' + chosen));
        if (question.question_type === 'multiple_choice') {
          const result = node('strong','teacher-quiz-result', answer.correct ? 'Correct' : 'Wrong');
          result.style.color = '#d97706';
          row.append(result,node('p','muted','Correct answer: ' + (options[Number(question.correct_option)] ?? 'Unavailable')));
        } else row.append(node('p','muted','Open-ended · not automatically graded'));
        section.append(row);
      }
      root.append(section);
    }
  } catch(error) {
    if(root.isConnected) root.replaceChildren(node('p','',error.message));
  }
}
