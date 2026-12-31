import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {
  isStudioInstruction,
  showStudioCommentAuthor,
  studioStageAuthor,
  studioParticipationStart,
  studioParticipationEnd,
  studioParticipationMessage,
  studioResponseButtonLabel,
  studioParticipationNextChange,
  partitionStudioDiscussion,
  orderDiscussionThreads,
  studentTimedCommentVideo
} from '../web/studio-discussion-order.js';

test('teacher instruction group precedes chronological public discussion, not all teacher comments', () => {
  const items = [
    {id: 'student', authorRole: 'student', purpose: 'discussion', createdAt: 30},
    {id: 'teacher-comment', authorRole: 'teacher', purpose: 'discussion', createdAt: 20},
    {id: 'instruction', authorRole: 'teacher', purpose: 'instruction', createdAt: 40},
    {id: 'study', authorRole: 'teacher', purpose: 'instruction', createdAt: 10}
  ];
  const {instructions, discussion} = partitionStudioDiscussion(items);
  assert.deepEqual(instructions.map(x => x.id), ['study', 'instruction']);
  assert.deepEqual(orderDiscussionThreads(discussion).map(x => x.id), ['teacher-comment', 'student']);
});

test('assignment instructions stay separate from teacher and student discussion', () => {
  const {instructions, discussion} = partitionStudioDiscussion([
    {id: 'inst', authorRole: 'teacher', purpose: 'instruction'},
    {id: 'independent', authorRole: 'teacher', purpose: 'discussion'},
    {id: 'reply', authorRole: 'teacher', purpose: 'discussion', parentId: 'student'},
    {id: 'student', authorRole: 'student', purpose: 'videoSubmission'}
  ]);
  assert.deepEqual(instructions.map(x => x.id), ['inst']);
  assert.deepEqual(discussion.map(x => x.id), ['independent', 'reply', 'student']);
});

test('replies stay below their root in creation order, with one level and no discarded orphans', () => {
  const items = [
    {id: 'root', createdAt: 1},
    {id: 'other', createdAt: 2},
    {id: 'reply', parentId: 'root', createdAt: 3},
    {id: 'nested', parentId: 'reply', createdAt: 4},
    {id: 'orphan', parentId: 'missing', createdAt: 5}
  ];
  assert.deepEqual(orderDiscussionThreads(items).map(x => x.id), ['root', 'reply', 'nested', 'other', 'orphan']);
});

test('malformed cyclic links do not hide comments', () => {
  const items = [{id: 'a', parentId: 'b'}, {id: 'b', parentId: 'a'}];
  assert.deepEqual(orderDiscussionThreads(items).map(x => x.id), ['a', 'b']);
});

test('assignment discussion uses a fixed accessible instructions header and a separate submissions heading', () => {
  const src = readFileSync(new URL('../web/unit-discussion.js', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../web/unit-lesson-view.css', import.meta.url), 'utf8');
  const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8').replace(/>\s+</g, '><');
  assert.match(html, /<header class="unit-comments-header">.*?data-refresh[^>]*>↻ Refresh<\/button>.*?data-panel-side-toggle.*?data-instructions-toggle aria-expanded="false" aria-controls="unit-assignment-instructions".*?<\/header>/);
  assert.match(src, /\[data-discussion-heading\]/);
  assert.match(src, /'Student Submissions'/);
  assert.match(src, /'Your responses'/);
  assert.match(html, /<div class="unit-instructions-actions" data-assignment-instructions-heading hidden><h2>.*?<\/h2>[\s\S]*?data-fixed-add-instruction[^>]*>\+ Add instruction<\/button>/);
  assert.match(css, /\.assignment-instructions-header \.unit-instructions-actions\{[^}]*display:flex;[^}]*flex-wrap:wrap;[^}]*align-items:center;[^}]*max-width:100%/);
  assert.match(css, /\.unit-instructions-actions\[hidden\]\{display:none!important\}/);
  assert.match(css, /\.unit-fixed-add-instruction\[hidden\]\{display:none!important\}/);
  assert.match(css, /header\.assignment-instructions-header\{flex:0 0 auto/);
});

test('teacher discussion exposes a working position selector beside Refresh', () => {
  const src = readFileSync(new URL('../web/unit-discussion.js', import.meta.url), 'utf8');
  const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8').replace(/>\s+</g, '><');
  assert.match(html, /data-refresh[^>]*>↻ Refresh<\/button><div[^>]*data-panel-side-toggle[^>]*role="group"/);
  assert.match(html, /data-studio-panel-side="left" aria-pressed="false"/);
  assert.match(html, /data-studio-panel-side="right" aria-pressed="true"/);
  assert.match(src, /syncStudioPositionButtons\(/);
});

test('instruction classification is shared by the card and the selected text stage', () => {
  const items = [
    {id: 'explicit', authorRole: 'teacher', purpose: 'instruction'},
    {id: 'reply', authorRole: 'teacher', purpose: 'discussion', parentId: 'student'},
    {id: 'independent', authorRole: 'teacher', purpose: 'discussion'},
    {id: 'student', authorRole: 'student', purpose: 'discussion'}
  ];
  const {instructions} = partitionStudioDiscussion(items);
  assert.deepEqual(items.filter(item => isStudioInstruction(item)).map(item => item.id).sort(), instructions.map(item => item.id).sort());
  assert.equal(isStudioInstruction(items[0]), true);
  assert.equal(isStudioInstruction(items[1]), false);
  assert.equal(isStudioInstruction(items[2]), false);
  assert.equal(isStudioInstruction(null), false);
  const src = readFileSync(new URL('../web/unit-discussion.js', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../web/unit-lesson-view.css', import.meta.url), 'utf8');
  assert.match(src, /studioStageAuthor\(/);
  assert.doesNotMatch(src, /unit-instruction-badge/);
  assert.match(css, /\.unit-comment\.is-instruction\{[^}]*--instruction-surface/);
  assert.match(css, /\.unit-comment\.is-discussion-comment\{[^}]*--discussion-surface/);
});

test('private student responses omit redundant names without hiding public or teacher identities', () => {
  const own = {authorId: 's1', authorRole: 'student', purpose: 'discussion'};
  const other = {authorId: 's2', authorRole: 'student', purpose: 'discussion'};
  const teacher = {authorId: 't1', authorRole: 'teacher', purpose: 'discussion'};
  for (const privacy of [{isAssignment: true}, {commentsPrivate: true}]) {
    const student = {...privacy, viewerId: 's1'};
    assert.equal(showStudioCommentAuthor(own, student), false);
    assert.equal(showStudioCommentAuthor(other, student), true);
    assert.equal(showStudioCommentAuthor(teacher, student), true);
    assert.equal(showStudioCommentAuthor(own, {...privacy, isTeacher: true, grouped: true}), false);
    assert.equal(showStudioCommentAuthor(own, {...privacy, isTeacher: true}), true);
  }
  assert.equal(showStudioCommentAuthor(own, {viewerId: 's1'}), true);
  assert.equal(showStudioCommentAuthor(other, {isTeacher: true}), true);
  assert.equal(showStudioCommentAuthor({...teacher, purpose: 'instruction'}, {viewerId: 's1'}), false);
  const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  assert.match(html, /data-stage-author hidden/);
});

test('stage corner uses a role for teachers and a name for students for text and video', () => {
  assert.equal(studioStageAuthor(null), 'Teacher');
  assert.equal(studioStageAuthor({authorRole: 'teacher', authorName: 'Teacher Name'}), 'Teacher');
  assert.equal(studioStageAuthor({authorRole: 'student', authorName: 'Alex', content: {videos: [{assetId: 'video'}]}}), 'Alex');
  assert.equal(studioStageAuthor({authorRole: 'student', authorName: 'Alex'}), 'Alex');
  assert.equal(studioStageAuthor(null, false), '');
});

test('future participation tooltip uses effective start rather than leaf start', () => {
  const now = Date.UTC(2027, 0, 1);
  const start = Date.UTC(2027, 0, 15, 17);
  const lesson = {starts_at: now, effective_starts_at: start, schedule_timezone: 'America/New_York'};
  const assignment = {starts_at: now, release_at: start, schedule_timezone: 'America/New_York'};
  for (const item of [lesson, assignment]) {
    assert.equal(studioParticipationStart(item, {now}), start);
    assert.match(studioParticipationMessage(item, {now}), /^Class participation starts on .*America\/New_York/);
    assert.equal(studioParticipationStart(item, {now: start}), null);
    assert.equal(studioParticipationMessage(item, {now, isTeacher: true}), '');
  }
  assert.equal(studioParticipationStart({starts_at: null}, {now}), null);
  const src = readFileSync(new URL('../web/unit-discussion.js', import.meta.url), 'utf8');
  assert.match(src, /clearTimeout\(participationTimer\)/);
});

test('student assignment response button uses the effective start and actual cutoff in class timezone', () => {
  const start = Date.UTC(2027, 0, 2, 2);
  const due = Date.UTC(2027, 0, 3, 2);
  const end = Date.UTC(2027, 0, 5, 2);
  const assignment = {is_assignment: true, starts_at: start - 86400000, release_at: start, ends_at: due, closes_at: end, schedule_timezone: 'America/New_York'};
  const date = t => new Intl.DateTimeFormat(undefined, {dateStyle: 'medium', timeZone: assignment.schedule_timezone}).format(t);
  assert.equal(studioResponseButtonLabel(assignment, {now: start - 1}), 'Starts on ' + new Intl.DateTimeFormat(undefined, {dateStyle: 'medium', timeStyle: 'short', timeZone: assignment.schedule_timezone}).format(start));
  assert.match(studioParticipationMessage(assignment, {now: start - 1}), /You can add a response once the assignment opens/);
  assert.equal(studioParticipationNextChange(assignment, {now: start - 1}), start);
  assert.equal(studioResponseButtonLabel(assignment, {now: start}), '+ Submit assignment');
  assert.equal(studioResponseButtonLabel(assignment, {now: due}), '+ Submit assignment');
  assert.equal(studioParticipationNextChange(assignment, {now: due}), end);
  assert.equal(studioParticipationEnd(assignment, {now: end}), end);
  assert.equal(studioResponseButtonLabel(assignment, {now: end}), 'Ended on ' + date(end));
  assert.match(studioParticipationMessage(assignment, {now: end}), /New responses are no longer accepted/);
  assert.equal(studioParticipationNextChange(assignment, {now: end}), null);
  assert.equal(studioResponseButtonLabel({...assignment, closes_at: null}, {now: end}), '+ Submit assignment');
  assert.equal(studioResponseButtonLabel(assignment, {now: end, isTeacher: true}), '+ Add comment');
  assert.equal(studioParticipationEnd(assignment, {now: end, isTeacher: true}), null);
  assert.equal(studioResponseButtonLabel({...assignment, is_assignment: false}, {now: end}), '+ Add comment');
  const src = readFileSync(new URL('../web/unit-discussion.js', import.meta.url), 'utf8');
  assert.match(src, /studioResponseButtonLabel\(/);
  assert.match(src, /studioParticipationNextChange\(/);
});

test('teacher and student Studio share one permanent toolbar with ordered controls', () => {
  const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8').replace(/>\s+</g, '><');
  const app = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../web/teacher-studio-navigation.css', import.meta.url), 'utf8');
  assert.match(html, /id="video-list-panel"[^>]*><div id="studio-panel-toolbar"[^>]*><button id="studio-panel-refresh"[^>]*>Refresh<\/button><div id="studio-content-tabs"[^>]*><button id="studio-lessons-tab"[^>]*>Lesson<\/button><button id="studio-assignments-tab"[^>]*>Assignment<\/button><\/div><div[^>]*><button[^>]*data-studio-panel-side="left"[^>]*>Left<\/button><button[^>]*data-studio-panel-side="right"[^>]*>Right<\/button>/);
  assert.match(app, /\$\('studio-panel-toolbar'\)\.hidden=!teacher/);
  assert.match(app, /bindClick\('studio-panel-refresh',/);
  assert.match(css, /\.studio-panel-toolbar\{[^}]*flex:0 0 auto/);
  assert.match(css, /\.studio-panel-toolbar #studio-content-tabs\{[^}]*flex-wrap:nowrap/);
  assert.doesNotMatch(css, /\.workspace\.teacher-content-expanded #studio-content-tabs\s*,/);
  assert.match(css, /#unit-comments-panel :is\(\[data-refresh\],\[data-panel-side-toggle\]\)\{display:none!important\}/);
});

test('scheduled midnight end label uses inclusive day but manual closure shows actual day', () => {
  const cutoff = Date.UTC(2027, 0, 11, 5);
  const item = {is_assignment: true, closes_at: cutoff, schedule_timezone: 'America/New_York', close_origin: 'scheduled'};
  const label = day => new Intl.DateTimeFormat(undefined, {dateStyle: 'medium', timeZone: 'UTC'}).format(new Date(Date.UTC(2027, 0, day, 12)));
  assert.equal(studioResponseButtonLabel(item, {now: cutoff}), 'Ended on ' + label(10));
  assert.equal(studioResponseButtonLabel({...item, close_origin: 'manual_close'}, {now: cutoff}), 'Ended on ' + label(11));
});

test('selected Lesson and Assignment tabs use a high-contrast filled state', () => {
  const css = readFileSync(new URL('../web/style.css', import.meta.url), 'utf8');
  const selected = css.match(/\.studio-content-tabs button\[aria-selected="true"\]\{([^}]+)\}/)?.[1];
  const hover = css.match(/\.studio-content-tabs button\[aria-selected="true"\]:hover:not\(:disabled\)\{([^}]+)\}/)?.[1];
  assert.ok(selected);
  assert.match(selected, /background:var\(--mint\)/);
  assert.match(selected, /color:var\(--mint-ink\)/);
  assert.match(selected, /font-weight:700/);
  assert.ok(hover);
  assert.match(hover, /background:var\(--ui-primary-hover\)/);
  assert.match(hover, /color:var\(--mint-ink\)/);
});

test('student timestamped comments stay disabled during assignment lock loading and after participation locks', () => {
  const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  assert.match(html, /data-feedback aria-controls="unit-stage-composer" disabled/);
});

test('student timed links resolve the annotated video instead of the currently selected video', () => {
  const instruction = {id: 'instruction', content: {videos: [{instanceId: 'inst-v1', assetId: 'instruction-video'}]}};
  const submission = {id: 'submission', content: {videos: [{instanceId: 'sub-v1', assetId: 'student-video'}]}};
  const comments = [instruction, submission];
  assert.equal(studentTimedCommentVideo({timestampMs: 0, videoInstanceId: 'inst-v1'}, comments), instruction);
  assert.equal(studentTimedCommentVideo({timestampMs: 12000, videoInstanceId: 'sub-v1'}, comments), submission);
  assert.equal(studentTimedCommentVideo({timestampMs: 0}, comments), undefined);
  assert.equal(studentTimedCommentVideo({timestampMs: 12000, videoInstanceId: 'missing'}, comments), undefined);
});
