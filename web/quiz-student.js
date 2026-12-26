import {attachPlaybackSpeedControls} from './playback-speed.js';
import {clearMediaPlayer} from './media-session.js';
import {nextUnansweredQuestion, clampQuizSeek} from './quiz-core.js';
import {mountStudentAssignmentReview} from './student-assignment-review.js';
import {RELEASE_ID} from './release-id.js';

const clock = seconds => {
  const total = Math.floor(Math.max(0, Number(seconds) || 0));
  return String(Math.floor(total / 60)).padStart(2,'0') + ':' + String(total % 60).padStart(2,'0');
};
async function quizRequest(path, options = {}) {
  const response = await fetch(path, {credentials:'same-origin', ...options,
    headers:{'Content-Type':'application/json', ...(options.headers || {})}});
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error?.message || result.error || 'Could not save your answer.');
  return result;
}

// This mounts inside the existing Student studio's assignment details. The
// native video controls and original seek bar are intentionally not exposed.
export async function mountStudentQuiz(root, assignment, storage) {
  delete root.dataset.quizUnsaved;
  delete root.dataset.quizSubmitting;
  const accountId=storage.user.id;
  clearMediaPlayer(root.querySelector('video'));
  root.textContent = 'Loading video quiz…';
  const blobMode=Boolean(assignment?.class_blobs&&assignment?.assessment?.type==='quiz'&&storage?.studentResponseStore);
  const assignmentVersion=String(assignment?.definition_revision||assignment?.content_revision_id||assignment?.version||'v1');
  const endpoint = '/api/assignments/' + encodeURIComponent(assignment.id) + '/quiz';
  let payload;
  let questions=[];
  const answered=new Set();
  let videoAssetId=null;
  let quizLocked=false;
  let initialServer=null;

  if(blobMode){
    questions=(Array.isArray(assignment.assessment.questions)?assignment.assessment.questions:[])
      .map((q,index)=>({
        id:q.id,
        at_seconds:(Number(q.timestamp_ms)||0)/1000,
        question_type:q.type==='multiple_choice'?'multiple_choice':'open_ended',
        prompt:q.question||'',
        options:Array.isArray(q.choices)?q.choices:[],
        position:index
      }))
      .sort((a,b)=>a.at_seconds-b.at_seconds||a.position-b.position);
    videoAssetId=assignment.video_asset_id||null;
    let record=null;
    try{record=await storage.studentResponseStore.getResponse(assignment.id,{refresh:true});}
    catch{record=await storage.studentResponseStore.getResponse(assignment.id,{refresh:false}).catch(()=>null);}
    if(!root.isConnected||storage.user?.id!==accountId)return;
    initialServer=record?.server||null;
    for(const item of initialServer?.submitted_data?.quiz?.answers||[])answered.add(item.question_id);
    if(record?.pending_quiz&&(record.pending_quiz.paused||record.pending_quiz.assignment_version!==assignmentVersion)){
      await storage.studentResponseStore.pauseForReview(assignment.id,record.pending_quiz.client_request_id);
      root.textContent='Your earlier answers are saved on this device. Contact your teacher, then open Saved work to review them. Reopen the quiz to start again.';
      return;
    }
    for(const item of record?.pending_quiz?.answers||[])answered.add(item.question_id);
    quizLocked=Boolean(initialServer?.locked)||assignment.can_submit===false||Boolean(assignment.scheduled)||Boolean(assignment.closed);
    payload={video_asset_id:videoAssetId,content_revision_id:assignmentVersion,questions,answered_question_ids:[...answered]};
  }else{
    try {payload = await quizRequest(endpoint);}
    catch (error) {if (root.isConnected) root.textContent = error.message;return;}
    if (!root.isConnected||storage.user?.id!==accountId) return;
    if(payload.read_only){await mountStudentAssignmentReview(root,assignment,storage,payload.review);return;}
    questions = payload.questions;
    for(const id of payload.answered_question_ids||[])answered.add(id);
    videoAssetId = payload.video_asset_id;
  }
  if (!questions.length || !videoAssetId) {
    root.textContent = 'This video quiz is not ready yet. Please check again later.';
    return;
  }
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
        <div class="question-heading">VIDEO QUIZ</div><h2>Questions</h2><div data-question></div><div class="student-quiz-list" data-list></div><div data-quiz-feedback hidden></div>
      </aside>
    </div>`;
  const player = root.querySelector('video');
  attachPlaybackSpeedControls(player,{container:root.querySelector('[data-speed]'),fullscreenTarget:root.querySelector('.student-quiz-layout'),onFullscreenError:error=>message(error.message,true)});
  const seek = root.querySelector('input[type=range]');
  const play = root.querySelector('[data-play]');
  const time = root.querySelector('[data-time]');
  const durationLabel = root.querySelector('[data-duration]');
  const note = root.querySelector('[data-status]');
  const questionRoot = root.querySelector('[data-question]');
  const listRoot = root.querySelector('[data-list]');
  const feedbackRoot = root.querySelector('[data-quiz-feedback]');
  const markers = root.querySelector('.student-quiz-markers');
  let duration = 0, showing = '', answering = false, editing = null, lastFeedbackText = '';
  function renderBlobFeedback(server) {
    if (!feedbackRoot) return;
    const pub = server?.published_feedback_data;
    const text = typeof pub === 'string' ? pub : (pub?.written || pub?.text || pub?.feedback || '');
    if (text === lastFeedbackText && feedbackRoot.hidden === !text) return;
    lastFeedbackText = text;
    feedbackRoot.hidden = !text;
    if (text) {
      feedbackRoot.replaceChildren();
      const heading = document.createElement('h3');
      heading.textContent = 'Teacher feedback';
      const body = document.createElement('p');
      body.textContent = text;
      feedbackRoot.append(heading, body);
    } else {
      feedbackRoot.replaceChildren();
    }
  }
  if (blobMode) renderBlobFeedback(initialServer);

  function next() {return editing||nextUnansweredQuestion(questions, answered);}
  function displayList() {
    listRoot.replaceChildren();
    for (const q of questions) {
      const line = document.createElement('div');
      line.className = answered.has(q.id) ? 'complete' : '';
      line.textContent = (answered.has(q.id) ? '✓ ' : '● ') + clock(q.at_seconds) + ' · ' + q.prompt;
      if(!blobMode&&payload.bundle_id&&!nextUnansweredQuestion(questions,answered)&&assignment.response_policy?.can_respond!==false){
        const edit=document.createElement('button');edit.type='button';edit.textContent='Edit answer';
        edit.onclick=()=>{editing=q;showing='';player.currentTime=q.at_seconds;player.pause();renderPanel(true);};line.append(edit);
      }
      listRoot.append(line);
    }
    markers.replaceChildren();
    for (const q of questions) {
      const marker = document.createElement('span');
      marker.className = 'student-quiz-marker' + (answered.has(q.id) ? ' answered' : '');
      marker.style.left = (100 * q.at_seconds / (duration || 1)) + '%';
      marker.title = clock(q.at_seconds) + ' · ' + q.prompt;
      markers.append(marker);
    }
  }
  function message(value, error = false) {
    note.textContent = value;
    note.classList.toggle('student-quiz-notice',error);
  }
  function renderPanel(force = false) {
    const pending = next();
    const atCheckpoint = pending && player.currentTime >= pending.at_seconds - 0.06;
    const key = atCheckpoint ? pending.id : pending ? 'upcoming:' + pending.id : 'finished';
    if (!force && key === showing) return;
    showing = key;
    delete root.dataset.quizUnsaved;
    questionRoot.replaceChildren();
    if (!pending) {
      const complete = document.createElement('p');
      complete.textContent = 'All questions answered. You can watch the rest of the video or replay any earlier section.';
      questionRoot.append(complete); return;
    }
    if (!atCheckpoint) {
      const upcoming = document.createElement('p');
      upcoming.textContent = 'Next question at ' + clock(pending.at_seconds) + '. Watch the video to unlock it.';
      questionRoot.append(upcoming);return;
    }
    player.pause();
    const label = document.createElement('p'); label.className = 'question-heading';
    label.textContent = 'QUESTION AT ' + clock(pending.at_seconds);
    const prompt = document.createElement('p');prompt.textContent = pending.prompt;
    const form = document.createElement('form');
    form.setAttribute('aria-label','Answer quiz question');
    let field;
    if (pending.question_type === 'multiple_choice') {
      field = document.createElement('fieldset');
      field.className = 'student-quiz-fieldset';
      const legend = document.createElement('legend');
      legend.className = 'sr-only';
      legend.textContent = pending.prompt || 'Choose an answer';
      field.append(legend);
      pending.options.forEach((option, index) => {
        const row = document.createElement('label');row.className='student-quiz-choice';
        const radio = document.createElement('input');
        radio.type='radio';radio.name='quiz-answer';radio.value=String(index);radio.required=true;
        const text = document.createElement('span');text.textContent=option;
        row.append(radio,text);field.append(row);
      });
    } else {
      const answerId = 'quiz-written-answer-' + String(pending.id || 'current').replace(/[^a-zA-Z0-9_-]/g, '_');
      const answerLabel = document.createElement('label');
      answerLabel.className = 'sr-only';
      answerLabel.htmlFor = answerId;
      answerLabel.textContent = pending.prompt ? 'Answer: ' + pending.prompt : 'Write your answer';
      form.append(answerLabel);
      field = document.createElement('textarea');
      field.id = answerId;
      field.required=true;field.maxLength=3000;field.placeholder='Write your answer…';
    }
    const button = document.createElement('button');button.type='submit';button.textContent=editing?'Resubmit answer':'Submit answer';
    button.className='primary';form.append(field,button);if(quizLocked||assignment.response_policy?.can_respond===false){for(const control of form.querySelectorAll('input,textarea,button'))control.disabled=true;}
    form.addEventListener('input',()=>{root.dataset.quizUnsaved='1';});
    form.addEventListener('change',()=>{root.dataset.quizUnsaved='1';});
    form.addEventListener('submit',async event => {
      event.preventDefault();if(answering||quizLocked||storage.user?.id!==accountId)return;
      const answer = pending.question_type==='multiple_choice'
        ? form.querySelector('input:checked')?.value : field.value.trim();
      if (answer === undefined || answer === '') {message('Please answer the question.',true);return;}
      button.disabled=true;answering=true;root.dataset.quizSubmitting='1';
      try {
        if(blobMode){
          const nextAnsweredCount=answered.size+(answered.has(pending.id)?0:1);
          const completed=nextAnsweredCount>=questions.length;
          const result=await storage.studentResponseStore.submitQuizCheckpoint({
            assignment_id:assignment.id,
            class_id:assignment.class_id,
            assignment_version:assignmentVersion,
            question_id:pending.id,
            answer,
            completed
          });
          if(!root.isConnected||storage.user?.id!==accountId)return;
          answered.add(pending.id);editing=null;delete root.dataset.quizUnsaved;displayList();showing='';
          message(result.offline
            ?'Answer saved offline and will sync when you reconnect. Continue playing when you are ready.'
            :'Answer saved. Continue playing when you are ready.');
          renderPanel(true);
        }else{
          const requestKey=JSON.stringify(['quiz-answer',accountId,assignment.id,payload.content_revision_id,pending.id]);
          let request;
          try{request=JSON.parse(localStorage.getItem(requestKey)||'null');}catch{}
          if(RELEASE_ID&&request&&request.release_id!==RELEASE_ID){
            localStorage.removeItem(requestKey);
            request=null;
          }
          if(request&&request.answer!==answer)throw new Error('Retry your previously selected answer to confirm whether it was accepted.');
          request??={client_request_id:crypto.randomUUID(),question_id:pending.id,answer,content_revision_id:payload.content_revision_id,...(editing?{resubmit:true,expected_bundle_id:payload.bundle_id}:{}),...(RELEASE_ID?{release_id:RELEASE_ID}:{})};
          // Persist before sending so a lost response retries the exact operation.
          localStorage.setItem(requestKey,JSON.stringify(request));
          const {release_id:_releaseId,...requestBody}=request;
          const receipt=await quizRequest(endpoint + '/answers', {method:'POST',body:JSON.stringify(requestBody)});
          if(receipt.bundle_id)payload.bundle_id=receipt.bundle_id;
          localStorage.removeItem(requestKey);
          if(!root.isConnected||storage.user?.id!==accountId)return;
          answered.add(pending.id);editing=null;delete root.dataset.quizUnsaved;displayList();showing='';
          message('Answer saved. Continue playing when you are ready.');
          renderPanel(true);
        }
      } catch(error) {message(error.message,true);button.disabled=false;}
      finally {answering=false;delete root.dataset.quizSubmitting;}
    });
    questionRoot.append(label,prompt,form);
  }
  function enforceCheckpoint() {
    if (!root.isConnected) {player.pause();return;}
    const pending = next();
    const limit = clampQuizSeek(player.currentTime,pending,duration);
    if (pending && player.currentTime >= pending.at_seconds - 0.04) {
      if (Math.abs(player.currentTime - limit) > 0.02) player.currentTime=limit;
      player.pause();
      message('Answer the question to unlock the next section.');
    } else if (player.currentTime > limit + 0.02) {
      player.currentTime=limit;player.pause();
    }
    time.textContent=clock(player.currentTime);
    seek.value=String(Math.min(duration,player.currentTime));
    play.textContent=player.paused ? '▶ Play' : 'Ⅱ Pause';
    renderPanel();
  }
  player.addEventListener('loadedmetadata',() => {
    duration=Number.isFinite(player.duration) ? player.duration : 0;
    seek.max=String(duration || 1);durationLabel.textContent=clock(duration);
    displayList();enforceCheckpoint();
  });
  player.addEventListener('timeupdate',enforceCheckpoint);
  player.addEventListener('seeking',enforceCheckpoint);
  player.addEventListener('play',enforceCheckpoint);
  player.addEventListener('pause',() => {play.textContent='▶ Play';});
  play.onclick=() => {
    if(!player.paused) {player.pause();return;}
    if(blobMode&&!quizLocked)void storage.studentResponseStore.markStarted({
      assignment_id:assignment.id,class_id:assignment.class_id,assignment_version:assignmentVersion
    }).catch(error=>message(error.message,true));
    const pending=next();
    if(pending && player.currentTime>=pending.at_seconds-0.04) {
      enforceCheckpoint();return;
    }
    player.play().catch(error=>message(error.message,true));
  };
  seek.oninput=() => {
    const requested=Number(seek.value);
    const target=clampQuizSeek(requested,next(),duration);
    player.currentTime=target;
    if(target<requested) message('Answer the next question before skipping ahead.');
    enforceCheckpoint();
  };
  if (blobMode && typeof storage.studentResponseStore?.subscribe === 'function') {
    let unsubscribeQuiz = null;
    unsubscribeQuiz = storage.studentResponseStore.subscribe(event => {
      if (!root.isConnected || storage.user?.id !== accountId) {
        unsubscribeQuiz?.();
        unsubscribeQuiz = null;
        return;
      }
      if (event?.assignmentIds && !event.assignmentIds.includes(assignment.id)) return;
      if (answering && event?.reason === 'mutation') return;
      void (async () => {
        const latest = await storage.studentResponseStore.getResponse(assignment.id, {refresh: false}).catch(() => null);
        if (!root.isConnected || storage.user?.id !== accountId || !latest) return;
        const beforeCount = answered.size;
        for (const item of latest.server?.submitted_data?.quiz?.answers || []) answered.add(item.question_id);
        if(latest.pending_quiz?.paused){
          message('Your answers are saved. Contact your teacher before continuing.',true);
          quizLocked=true;
          return;
        }
        for (const item of latest.pending_quiz?.answers || []) answered.add(item.question_id);
        const prevLocked = quizLocked;
        quizLocked = Boolean(latest.server?.locked) || assignment.can_submit === false || Boolean(assignment.scheduled) || Boolean(assignment.closed);
        renderBlobFeedback(latest.server);
        const countChanged = answered.size !== beforeCount;
        const lockChanged = quizLocked !== prevLocked;
        if (!countChanged && !lockChanged) return;
        displayList();
        if (lockChanged) {
          for (const control of questionRoot.querySelectorAll('input,textarea,button')) control.disabled = quizLocked;
          if (quizLocked) message('Your teacher has locked this assignment for evaluation.', true);
        }
        if (countChanged && answered.has(showing)) {
          showing = '';
          renderPanel(true);
          message('Quiz progress synchronized.');
        }
      })();
    });
  }
  try {
    if (storage.bindPlayer) {
      await storage.bindPlayer(player, payload.video_asset_id, {onError:error => message(error.message,true)});
    } else {
      const localUrl = await storage.cachedPlaybackUrl(payload.video_asset_id);
      if (!root.isConnected) return;
      player.src = localUrl;
    }
  } catch (error) {
    if (root.isConnected) message('Video could not be loaded into browser storage: ' + error.message, true);
  }
  displayList();renderPanel(true);
}
