import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {isStudioInstruction,showStudioCommentAuthor,studioStageAuthor,studioParticipationStart,studioParticipationEnd,studioParticipationMessage,studioResponseButtonLabel,studioParticipationNextChange,partitionStudioDiscussion,orderDiscussionThreads,studentTimedCommentVideo} from '../web/studio-discussion-order.js';
test('teacher instruction group precedes chronological public discussion, not all teacher comments',()=>{
  const items=[{id:'student',created_at:30},{id:'teacher-comment',is_teacher:true,created_at:20},
    {id:'instruction',is_teacher:true,instruction:true,created_at:40},{id:'prompt',is_prompt:true,is_teacher:true,created_at:99},
    {id:'study',is_teacher:true,is_study_material:true,created_at:10}];
  const {instructions,discussion}=partitionStudioDiscussion(items);
  assert.deepEqual(instructions.map(x=>x.id),['prompt','study','instruction']);
  assert.deepEqual(orderDiscussionThreads(discussion).map(x=>x.id),['teacher-comment','student']);
});
test('assignment legacy teacher notes remain instructions; new discussion remains independent',()=>{
  const {instructions,discussion}=partitionStudioDiscussion([
    {id:'legacy',is_teacher:true},{id:'independent',is_teacher:true,instruction:false},
    {id:'reply',is_teacher:true,parent_comment_id:'student'},{id:'student'}],{isAssignment:true});
  assert.deepEqual(instructions.map(x=>x.id),['legacy']);
  assert.deepEqual(discussion.map(x=>x.id),['independent','reply','student']);
});
test('replies stay below their root in creation order, with one level and no discarded orphans',()=>{
  const items=[{id:'root',created_at:1},{id:'other',created_at:2},{id:'reply',parent_comment_id:'root',created_at:3},
    {id:'nested',parent_comment_id:'reply',created_at:4},{id:'orphan',parent_comment_id:'missing',created_at:5}];
  assert.deepEqual(orderDiscussionThreads(items).map(x=>x.id),['root','reply','nested','other','orphan']);
});
test('malformed cyclic links do not hide comments',()=>{
  const items=[{id:'a',parent_comment_id:'b'},{id:'b',parent_comment_id:'a'}];
  assert.deepEqual(orderDiscussionThreads(items).map(x=>x.id),['a','b']);
});

test('assignment discussion uses a fixed accessible instructions header and a separate submissions heading',()=>{
  const src=readFileSync(new URL('../web/unit-discussion.js',import.meta.url),'utf8');
  const css=readFileSync(new URL('../web/unit-lesson-view.css',import.meta.url),'utf8');
  const html=readFileSync(new URL('../web/index.html',import.meta.url),'utf8').replace(/>\s+</g,'><');
  assert.match(html,/<header class="unit-comments-header">.*?data-refresh[^>]*>↻ Refresh<\/button>.*?data-panel-side-toggle.*?data-instructions-toggle aria-expanded="false" aria-controls="unit-assignment-instructions".*?<\/header>/);
  assert.match(src,/\$\('\[data-discussion-heading\]'\)\.hidden = assignmentDiscussion/);
  assert.match(src,/submissionsHeading\.textContent = isTeacher \? 'Student Submissions' : 'Your responses'/);
  assert.match(src,/list\.insertBefore\(submissionsHeading, quickBar\)/);
  assert.match(src,/instructionGroup\.hidden = !open/);
  assert.match(html,/<div class="unit-instructions-actions" data-assignment-instructions-heading hidden><h2>.*?<\/h2><button[^>]*data-fixed-add-instruction[^>]*>\+ Add instruction<\/button><\/div><\/div><\/header>/);
  assert.match(css,/\.assignment-instructions-header \.unit-instructions-actions\{[^}]*display:flex;[^}]*flex-wrap:wrap;[^}]*align-items:center;[^}]*max-width:100%/);
  assert.match(css,/\.unit-instructions-actions\[hidden\]\{display:none!important\}/);
  assert.match(css,/\.unit-fixed-add-instruction\[hidden\]\{display:none!important\}/);
  assert.match(src,/const fixedAddInstruction = \$\('\[data-fixed-add-instruction\]'\);\s*fixedAddInstruction\.hidden = true;/);
  assert.match(src,/const setOpen = open => \{\s*instructionsOpen = open;\s*instructionGroup\.hidden = !open;\s*fixedAddInstruction\.hidden = !\(open && canAddInstruction\);/);
  assert.match(src,/setOpen\(instructionsOpen\);\s*toggle\.onclick = \(\) => \{\s*setOpen\(!instructionsOpen\);/);
  assert.match(src,/\$\('\[data-fixed-add-instruction\]'\)\.onclick = \(\) => openComposer\(\{standalone:true,instruction:true\}\)/);
  assert.doesNotMatch(src,/instructionGroup\.append\(addInstruction\(\)\)/);
  assert.match(css,/header\.assignment-instructions-header\{flex:0 0 auto/);
});

test('teacher discussion exposes a working position selector beside Refresh',()=>{
  const src=readFileSync(new URL('../web/unit-discussion.js',import.meta.url),'utf8');
  const html=readFileSync(new URL('../web/index.html',import.meta.url),'utf8').replace(/>\s+</g,'><');
  assert.match(html,/data-refresh[^>]*>↻ Refresh<\/button><div[^>]*data-panel-side-toggle[^>]*role="group"/);
  assert.match(html,/data-studio-panel-side="left" aria-pressed="false"/);
  assert.match(html,/data-studio-panel-side="right" aria-pressed="true"/);
  assert.match(src,/syncStudioPositionButtons\(root, root\.closest\('\.workspace'\)\?\.dataset\.studioPanelSide \|\| 'right'\)/);
});

test('instruction classification is shared by the card and the selected text stage',()=>{
  const items=[
    {id:'prompt',is_prompt:true},
    {id:'study',is_teacher:true,is_study_material:true},
    {id:'explicit',is_teacher:true,instruction:true},
    {id:'legacy',is_teacher:true},
    {id:'reply',is_teacher:true,parent_comment_id:'student'},
    {id:'independent',is_teacher:true,instruction:false},
    {id:'student',is_teacher:false}
  ];
  for(const isAssignment of [false,true]){
    const opts={isAssignment};
    const {instructions}=partitionStudioDiscussion(items,opts);
    assert.deepEqual(items.filter(item=>isStudioInstruction(item,opts)).map(item=>item.id).sort(),instructions.map(item=>item.id).sort());
    assert.equal(isStudioInstruction(items[3],opts),isAssignment);
    assert.equal(isStudioInstruction(items[4],opts),false);
    assert.equal(isStudioInstruction(items[5],opts),false);
    assert.equal(isStudioInstruction(null,opts),false);
  }
  const src=readFileSync(new URL('../web/unit-discussion.js',import.meta.url),'utf8');
  const css=readFileSync(new URL('../web/unit-lesson-view.css',import.meta.url),'utf8');
  assert.match(src,/author\.textContent=studioStageAuthor\(focusedComment,Boolean\(selected\)\)/);
  assert.match(src,/const instruction = instructionIds\.has\(item\.id\)/);
  assert.match(src,/if \(showCommentAuthor\(item, grouped\)\) \{\s*const author/);
  assert.match(src,/if \(!heading\.childElementCount\) heading\.remove\(\)/);
  assert.doesNotMatch(src,/unit-instruction-badge/);
  assert.match(css,/\.unit-comment\.is-instruction\{[^}]*--instruction-surface/);
  assert.match(css,/\.unit-comment\.is-discussion-comment\{[^}]*--discussion-surface/);
});

test('private student responses omit redundant names without hiding public or teacher identities',()=>{
  const own={author_id:'s1',is_teacher:false};
  const other={author_id:'s2',is_teacher:false};
  const teacher={author_id:'t1',is_teacher:true,instruction:false};
  for(const privacy of [{isAssignment:true},{commentsPrivate:true}]){
    const student={...privacy,viewerId:'s1'};
    assert.equal(showStudioCommentAuthor(own,student),false);
    assert.equal(showStudioCommentAuthor(other,student),true);
    assert.equal(showStudioCommentAuthor(teacher,student),true);
    assert.equal(showStudioCommentAuthor(own,{...privacy,isTeacher:true,grouped:true}),false);
    assert.equal(showStudioCommentAuthor(own,{...privacy,isTeacher:true}),true);
  }
  assert.equal(showStudioCommentAuthor(own,{viewerId:'s1'}),true);
  assert.equal(showStudioCommentAuthor(other,{isTeacher:true}),true);
  assert.equal(showStudioCommentAuthor({...teacher,instruction:true},{viewerId:'s1'}),false);
  const src=readFileSync(new URL('../web/unit-discussion.js',import.meta.url),'utf8');
  const html=readFileSync(new URL('../web/index.html',import.meta.url),'utf8');
  assert.match(html,/data-stage-author hidden/);
  assert.match(src,/\.textContent\s*=\s*group\.student_name/);
});

test('stage corner uses a role for teachers and a name for students for text and video',()=>{
  assert.equal(studioStageAuthor(null),'Teacher');
  assert.equal(studioStageAuthor({is_teacher:true,author_name:'Teacher Name'}),'Teacher');
  assert.equal(studioStageAuthor({author_name:'Alex',asset_id:'video'}),'Alex');
  assert.equal(studioStageAuthor({author_name:'Alex'}),'Alex');
  assert.equal(studioStageAuthor(null,false),'');
});
test('future participation tooltip uses effective start rather than leaf start',()=>{
  const now=Date.UTC(2027,0,1),start=Date.UTC(2027,0,15,17);
  const lesson={starts_at:now,effective_starts_at:start,schedule_timezone:'America/New_York'};
  const assignment={starts_at:now,release_at:start,schedule_timezone:'America/New_York'};
  for(const item of [lesson,assignment]){
    assert.equal(studioParticipationStart(item,{now}),start);
    assert.match(studioParticipationMessage(item,{now}),/^Class participation starts on .*America\/New_York/);
    assert.equal(studioParticipationStart(item,{now:start}),null);
    assert.equal(studioParticipationMessage(item,{now,isTeacher:true}),'');
  }
  assert.equal(studioParticipationStart({starts_at:null},{now}),null);
  const src=readFileSync(new URL('../web/unit-discussion.js',import.meta.url),'utf8');
  assert.match(src,/openBtn\.disabled=stageBtn\.disabled=blocked/);
  assert.match(src,/quickBar\.tabIndex=0/);
  assert.match(src,/if \(!commentVideoId\(selected\) \|\| participationBlocked\(\)\) return/);
  assert.match(src,/clearTimeout\(participationTimer\)/);
});

test('student assignment response button uses the effective start and actual cutoff in class timezone',()=>{
  const start=Date.UTC(2027,0,2,2),due=Date.UTC(2027,0,3,2),end=Date.UTC(2027,0,5,2);
  const assignment={is_assignment:true,starts_at:start-86400000,release_at:start,ends_at:due,closes_at:end,schedule_timezone:'America/New_York'};
  const date=t=>new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeZone:assignment.schedule_timezone}).format(t);
  assert.equal(studioResponseButtonLabel(assignment,{now:start-1}),'Starts on '+date(start));
  assert.match(studioParticipationMessage(assignment,{now:start-1}),/You can add a response once the assignment opens/);
  assert.equal(studioParticipationNextChange(assignment,{now:start-1}),start);
  assert.equal(studioResponseButtonLabel(assignment,{now:start}),'+ Add response');
  assert.equal(studioResponseButtonLabel(assignment,{now:due}),'+ Add response');
  assert.equal(studioParticipationNextChange(assignment,{now:due}),end);
  assert.equal(studioParticipationEnd(assignment,{now:end}),end);
  assert.equal(studioResponseButtonLabel(assignment,{now:end}),'Ended on '+date(end));
  assert.match(studioParticipationMessage(assignment,{now:end}),/New responses are no longer accepted/);
  assert.equal(studioParticipationNextChange(assignment,{now:end}),null);
  assert.equal(studioResponseButtonLabel({...assignment,closes_at:null},{now:end}),'+ Add response');
  assert.equal(studioResponseButtonLabel(assignment,{now:end,isTeacher:true}),'+ Add comment');
  assert.equal(studioParticipationEnd(assignment,{now:end,isTeacher:true}),null);
  assert.equal(studioResponseButtonLabel({...assignment,is_assignment:false},{now:end}),'+ Add comment');
  const src=readFileSync(new URL('../web/unit-discussion.js',import.meta.url),'utf8');
  assert.match(src,/openBtn\.textContent=studioResponseButtonLabel\(selected,options\)/);
  assert.match(src,/studioParticipationNextChange\(selected,\{isTeacher\}\)/);
  assert.match(src,/item\.starts_at,item\.ends_at,item\.closes_at/);
});


test('teacher and student Studio share one permanent toolbar with ordered controls',()=>{
  const html=readFileSync(new URL('../web/index.html',import.meta.url),'utf8').replace(/>\s+</g,'><');
  const app=readFileSync(new URL('../web/app.js',import.meta.url),'utf8');
  const css=readFileSync(new URL('../web/teacher-studio-navigation.css',import.meta.url),'utf8');
  const src=readFileSync(new URL('../web/unit-discussion.js',import.meta.url),'utf8');
  assert.match(html, /id="video-list-panel"[^>]*><div id="studio-panel-toolbar"[^>]*><button id="studio-panel-refresh"[^>]*>Refresh<\/button><div id="studio-content-tabs"[^>]*><button id="studio-lessons-tab"[^>]*>Lesson<\/button><button id="studio-assignments-tab"[^>]*>Assignment<\/button><\/div><div[^>]*><button[^>]*data-studio-panel-side="left"[^>]*>Left<\/button><button[^>]*data-studio-panel-side="right"[^>]*>Right<\/button>/);
  assert.match(app, /\$\('studio-panel-toolbar'\)\.hidden=!teacher/);
  assert.match(app, /bindClick\('studio-panel-refresh',[\s\S]*?await refreshCloudWorkspace\(\);[\s\S]*?unitDiscussion\?\.refresh\?\.\(\)/);
  assert.match(src,/refresh:refreshDiscussion/);
  assert.match(css,/\.studio-panel-toolbar\{[^}]*flex:0 0 auto/);
  assert.match(css,/\.studio-panel-toolbar #studio-content-tabs\{[^}]*flex-wrap:nowrap/);
  assert.doesNotMatch(css,/\.workspace\.teacher-content-expanded #studio-content-tabs\s*,/);
  assert.match(css,/#unit-comments-panel :is\(\[data-refresh\],\[data-panel-side-toggle\]\)\{display:none!important\}/);
});

test('scheduled midnight end label uses inclusive day but manual closure shows actual day',()=>{
  const cutoff=Date.UTC(2027,0,11,5),item={is_assignment:true,closes_at:cutoff,schedule_timezone:'America/New_York',close_origin:'scheduled'};
  const label=day=>new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeZone:'UTC'}).format(new Date(Date.UTC(2027,0,day,12)));
  assert.equal(studioResponseButtonLabel(item,{now:cutoff}),'Ended on '+label(10));
  assert.equal(studioResponseButtonLabel({...item,close_origin:'manual_close'},{now:cutoff}),'Ended on '+label(11));
});


test('selected Lesson and Assignment tabs use a high-contrast filled state',()=>{
  const css=readFileSync(new URL('../web/style.css',import.meta.url),'utf8');
  const selected=css.match(/\.studio-content-tabs button\[aria-selected="true"\]\{([^}]+)\}/)?.[1];
  const hover=css.match(/\.studio-content-tabs button\[aria-selected="true"\]:hover:not\(:disabled\)\{([^}]+)\}/)?.[1];
  assert.ok(selected);
  assert.match(selected,/background:var\(--mint\)/);
  assert.match(selected,/color:var\(--mint-ink\)/);
  assert.match(selected,/font-weight:700/);
  assert.ok(hover);
  assert.match(hover,/background:var\(--ui-primary-hover\)/);
  assert.match(hover,/color:var\(--mint-ink\)/);
});


test('student timestamped comments stay disabled during assignment lock loading and after participation locks',()=>{
  const src=readFileSync(new URL('../web/unit-discussion.js',import.meta.url),'utf8');
  const html=readFileSync(new URL('../web/index.html',import.meta.url),'utf8');
  assert.match(html,/data-feedback aria-controls="unit-stage-composer" disabled/);
  assert.ok(src.includes('const checkingAssignmentLock=!isTeacher&&selected?.is_assignment&&isBlobLesson(selected)&&!blobState;'));
  assert.ok(src.includes("const stageMessage=message||(checkingAssignmentLock?'Checking assignment lock…':'')"));
  assert.ok(src.includes('stageBtn.disabled=Boolean(stageMessage)'));
  assert.ok(src.includes('const stageLocked=!isTeacher&&(evaluationLocked()||studioParticipationEnd(selected)!==null||instructionFeedbackLocked());'));
  assert.ok(src.includes("(stageLocked?'🔒 ':'')+labels.stageButton;"));
  assert.ok(src.includes('if(event.currentTarget.disabled)return;'));
});

test('student timed links resolve the annotated video instead of the currently selected video',()=>{
  const prompt={id:'__prompt__',asset_id:'legacy',is_prompt:true};
  const instruction={id:'instruction',asset_id:'instruction-video'};
  const submission={id:'submission',asset_id:'student-video',author_id:'student',teacher_replies:[{id:'reply',asset_id:'reply-video'}]};
  const comments=[prompt,instruction,submission];
  const selected={asset_id:'legacy'};
  assert.equal(studentTimedCommentVideo({timestamp:0,parent_comment_id:'instruction'},comments,selected),instruction);
  assert.equal(studentTimedCommentVideo({timestamp:12,parent_comment_id:'submission'},comments,selected),submission);
  assert.deepEqual(studentTimedCommentVideo({timestamp:3,parent_comment_id:'reply'},comments,selected),{id:'reply',asset_id:'reply-video',is_teacher:true,author_name:'Teacher',replyStudentId:'student'});
  assert.equal(studentTimedCommentVideo({timestamp:0},comments,selected),null);
  assert.equal(studentTimedCommentVideo({timestamp:0,parent_comment_id:'__prompt__'},comments,selected),null);
  assert.equal(studentTimedCommentVideo({timestamp:12,parent_comment_id:'deleted'},comments,selected),undefined);
  assert.equal(studentTimedCommentVideo({timestamp:12},comments,{}),undefined);
});
test('student timestamp link visibility is independent of stage video and teacher evaluation remains separate',()=>{
  const src=readFileSync(new URL('../web/unit-discussion.js',import.meta.url),'utf8');
  assert.ok(src.includes('if (item.timestamp != null && (!item.is_teacher || hasStageVideo()))'));
  assert.ok(src.includes('if (item.is_teacher) seek(item.timestamp); else jumpToStudentComment(item);'));
  assert.ok(src.includes('void focusCommentOnStage(target, Number(item.timestamp));'));
  assert.ok(src.includes("player.addEventListener('loadedmetadata'"));
  assert.ok(src.includes('pendingStudentSeek = studentTimestamp;'));
  assert.ok(src.includes('seek(timestamp);'));
});


test('student timed instruction comments are blocked per video with a feedback array',()=>{
  const src=readFileSync(new URL('../web/unit-discussion.js',import.meta.url),'utf8');
  const expression=src.match(/const instructionFeedbackLocked=(.*);/)[1];
  const selected={comments:[{id:'timed',asset_id:'v',feedback:[{}]},{id:'empty',asset_id:'v2',feedback:[]},{id:'plain',asset_id:'v3'},{id:'text',feedback:[]}]};
  const lock=(isTeacher,id)=>Function('isTeacher','selected','focusedComment','return ('+expression+')()')(isTeacher,selected,{id});
  assert.equal(lock(false,'timed'),true);
  assert.equal(lock(false,'empty'),true);
  assert.equal(lock(false,'plain'),false);
  assert.equal(lock(false,'text'),false);
  assert.equal(lock(false,'other'),false);
  assert.equal(lock(true,'timed'),false);
  assert.ok(src.includes("instructionFeedbackLocked()?instructionFeedbackMessage:''"));
  assert.ok(src.includes('if(!standalone&&instructionFeedbackLocked(selected,parentId||focusedComment?.id))return;'));
  assert.ok(src.includes('record.timestamp!=null&&record.parentCommentId&&instructionFeedbackLocked(target,record.parentCommentId)'));
  assert.ok(src.includes('||composerTimedLocked())return;'));
});
