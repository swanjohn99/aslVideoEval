import {getAccountStatus} from './submission-settings.js';
import {mountAccountMenu} from './account-menu.js';
import {attachPlaybackSpeedControls} from './playback-speed.js';
import {runGuardedLifecycleApp} from './lifecycle-app-gate.js';
import {CloudflareStorage} from './cloudflare-storage.js';

const $ = id => document.getElementById(id);
const accountMenu = mountAccountMenu($('account-menu-host'));
const assetStorage = new CloudflareStorage();
const assignmentId = new URLSearchParams(location.search).get('assignment');
const video = $('quiz-video');
attachPlaybackSpeedControls(video,{container:$('quiz-speed'),fullscreenTarget:document.querySelector('.quiz-stage'),onFullscreenError:error=>status(error.message,true)});
let assignment = null, questions = [], editing = null, duration = 0, pendingVideoId = null, pendingVideoJobId = null;

async function api(path, options = {}) {
  const response = await fetch(path, {credentials: 'same-origin', ...options,
    headers: {'Content-Type': 'application/json', ...(options.headers || {})}});
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Request failed.');
  return data;
}
function status(message, error = false) {
  $('save-status').textContent = message;
  $('save-status').classList.toggle('notice', error);
}
const clock = time => {
  const total = Math.floor(Math.max(0, Number(time) || 0));
  return String(Math.floor(total / 60)).padStart(2, '0') + ':' + String(total % 60).padStart(2, '0');
};
function updateTime() {
  $('quiz-time').textContent = clock(video.currentTime);
  $('quiz-duration').textContent = clock(duration);
  $('quiz-seek').max = duration || 1;
  $('quiz-seek').value = Math.min(duration, video.currentTime || 0);
  $('quiz-play').textContent = video.paused ? '▶ Play' : 'Ⅱ Pause';
}
function drawMarkers() {
  const root = $('quiz-markers');
  root.replaceChildren();
  for (const question of questions) {
    const marker = document.createElement('button');
    marker.type = 'button'; marker.className = 'quiz-marker';
    marker.style.left = (100 * question.at_seconds / (duration || 1)) + '%';
    marker.title = clock(question.at_seconds) + ' · ' + question.prompt;
    marker.setAttribute('aria-label', marker.title);
    marker.onclick = () => {video.pause();video.currentTime = question.at_seconds; openQuestion(question);};
    root.append(marker);
  }
}
function choiceInputs() {
  return [...$('question-options').querySelectorAll('input')].map(input => input.value);
}
function syncCorrectChoices() {
  const select = $('correct-option');
  const previous = Number(select.value);
  select.replaceChildren();
  choiceInputs().forEach((value, index) => {
    const option = document.createElement('option');
    option.value = String(index);
    option.textContent = (index + 1) + '. ' + (value.trim() || 'Option ' + (index + 1));
    select.append(option);
  });
  select.value = String(previous >= 0 && previous < select.options.length ? previous : 0);
}
function setOptions(values) {
  $('question-options').replaceChildren();
  for (const value of values) {
    const line = document.createElement('div'); line.className = 'quiz-option';
    const input = document.createElement('input');
    input.type = 'text'; input.maxLength = 300; input.required = true; input.value = value;
    input.placeholder = 'Answer option';
    input.addEventListener('input', syncCorrectChoices);
    const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = '×';
    remove.title = 'Remove this option';
    remove.disabled = values.length <= 2;
    remove.onclick = () => {
      const next = choiceInputs(); next.splice([...$('question-options').children].indexOf(line), 1);
      setOptions(next);
    };
    line.append(input, remove); $('question-options').append(line);
  }
  syncCorrectChoices();
  $('add-option').disabled = values.length >= 12;
}
function toggleType() {
  const multiple = $('question-type').value === 'multiple_choice';
  $('multiple-choice-fields').hidden = !multiple;
  for (const input of $('question-options').querySelectorAll('input')) input.required = multiple;
}
function openQuestion(question = null) {
  editing = question?.id || null;
  $('question-form').hidden = false;
  $('editor-heading').textContent = question ? 'Edit question' : 'Add quiz at current time';
  $('question-time').value = String(question?.at_seconds ?? Math.round((video.currentTime || 0) * 100) / 100);
  $('question-time').max = String(duration || 86400);
  $('question-prompt').value = question?.prompt || '';
  $('question-type').value = question?.question_type || 'multiple_choice';
  setOptions(question?.options?.length ? question.options : ['', '']);
  $('correct-option').value = String(question?.correct_option ?? 0);
  toggleType();
  const immutable = !!question?.answer_count;
  for (const control of $('question-form').querySelectorAll('input,textarea,select,button')) {
    control.disabled = immutable && control.id !== 'cancel-question';
  }
  $('delete-question').hidden = !question || immutable;
  $('question-form').querySelector('[type=submit]').hidden = immutable;
  if (immutable) status('This question already has student answers and cannot be edited.');
  $('question-form').scrollIntoView({block:'nearest',behavior:'smooth'});
}
function drawQuestions() {
  const root = $('question-list');
  root.replaceChildren();
  if (!questions.length) {
    const note = document.createElement('p');
    note.textContent = 'No questions yet. Pause the video, then select Add quiz.';
    root.append(note); return;
  }
  for (const q of questions) {
    const item = document.createElement('button'); item.className = 'question-card';
    const time = document.createElement('span'); time.textContent = '● ' + clock(q.at_seconds);
    const title = document.createElement('strong'); title.textContent = q.prompt;
    const hint = document.createElement('small');
    hint.textContent = q.question_type === 'multiple_choice' ? 'Multiple choice' : 'Open-ended response';
    if (q.answer_count) hint.textContent += ' · ' + q.answer_count + ' student answer(s)';
    item.append(time,title,hint);
    item.onclick = () => {video.pause();video.currentTime=q.at_seconds;openQuestion(q);};
    item.setAttribute('aria-selected', String(q.id === editing));
    root.append(item);
  }
  drawMarkers();
}
async function refreshQuestions() {
  const result = await api('/api/assignments/' + encodeURIComponent(assignmentId) + '/quiz');
  questions = result.questions;
  drawQuestions();
}
async function boot() {
  if (!assignmentId) throw new Error('Choose an assignment from Classes.');
  const auth = await getAccountStatus();
  if (!auth.user) {location.replace('/login?next=' + encodeURIComponent(location.pathname + location.search));return;}
  accountMenu.setUser(auth.user);
  assetStorage.setUser(auth.user);
  const dashboard = await api('/api/lms/dashboard');
  let course, unit;
  for (const candidate of dashboard.classes_teaching) {
    for (const section of candidate.units) {
      const found = section.assignments.find(a => a.id === assignmentId);
      if (found) {assignment = found;course = candidate;unit = section;break;}
    }
    if (assignment) break;
  }
  if (!assignment) throw new Error('This assignment is not in one of your teaching classes.');
  accountMenu.setUser(auth.user,{teacher:true});
  $('quiz-context').textContent = course.name + ' / ' + unit.title;
  $('quiz-title').textContent = assignment.title;
  $('quiz-description').textContent = assignment.instructions || '';
  $('quiz-empty').hidden = !!assignment.video_asset_id;
  $('add-quiz').disabled = !assignment.video_asset_id;
  if (assignment.video_asset_id) {
    await assetStorage.bindPlayer(video, assignment.video_asset_id, {onError:error => status(error.message,true)});
  }
  await refreshQuestions();
  status('Questions save directly to the assignment.');
}
video.addEventListener('loadedmetadata', () => {duration = Number.isFinite(video.duration) ? video.duration : 0;updateTime();drawMarkers();});
video.addEventListener('timeupdate', updateTime);
video.addEventListener('play', updateTime);video.addEventListener('pause', updateTime);
video.addEventListener('click', () => {if (video.paused) void video.play(); else video.pause();});
$('quiz-seek').addEventListener('input', e => {video.currentTime = Number(e.target.value);});
$('quiz-play').onclick = () => {if (video.paused) void video.play().catch(e=>status(e.message,true));else video.pause();};
$('add-quiz').onclick = () => {video.pause();openQuestion();};
$('cancel-question').onclick = () => {$('question-form').hidden = true;editing = null;};
$('question-type').onchange = toggleType;
$('add-option').onclick = () => {if(choiceInputs().length < 12)setOptions([...choiceInputs(), '']);};
$('question-form').onsubmit = async event => {
  event.preventDefault();
  const body = {at_seconds:Number($('question-time').value),prompt:$('question-prompt').value,
    question_type:$('question-type').value,options:choiceInputs(),correct_option:Number($('correct-option').value)};
  const suffix = editing ? '/questions/' + encodeURIComponent(editing) : '/questions';
  try {
    await api('/api/assignments/' + encodeURIComponent(assignmentId) + '/quiz' + suffix, {
      method: editing ? 'PATCH' : 'POST',body:JSON.stringify(body)});
    $('question-form').hidden=true;editing=null;await refreshQuestions();status('Question saved.');
  } catch(error) {status(error.message,true);}
};
$('delete-question').onclick = async () => {
  if (!editing || !confirm('Permanently delete this quiz question?')) return;
  try {
    await api('/api/assignments/' + encodeURIComponent(assignmentId) + '/quiz/questions/' + encodeURIComponent(editing), {method:'DELETE'});
    editing=null;$('question-form').hidden=true;await refreshQuestions();status('Question deleted.');
  } catch(error) {status(error.message,true);}
};
$('quiz-upload').onchange = async event => {
  const file = event.target.files?.[0];
  if (!file || !assignment) return;
  video.pause();status('Saving video locally…');
  try {
    const saved = await assetStorage.saveVideo(file,{kind:'assignment',assignment_id:assignment.id,filename:file.name || 'quiz-video.webm'});
    pendingVideoId = saved.id;
    pendingVideoJobId = saved.job_id;
    video.src = await assetStorage.cachedPlaybackUrl(saved.id);
    video.load();$('quiz-empty').hidden=true;$('add-quiz').disabled=true;
    status('Video saved. You can preview it now.');
  } catch(error) {status(error.message,true);}
  event.target.value='';
};
async function enableQuestionsForSavedVideo(expectedAssetId = null) {
  if (!pendingVideoId) return;
  try {
    const dash = await api('/api/lms/dashboard');
    const current = dash.classes_teaching.flatMap(c=>c.units.flatMap(u=>u.assignments)).find(a=>a.id===assignmentId);
    if (!current?.video_asset_id || expectedAssetId && current.video_asset_id !== expectedAssetId) return;
    assignment = current;
    pendingVideoId = null;
    pendingVideoJobId = null;
    $('add-quiz').disabled = false;
    status('Video ready. Add questions at any timestamp.');
  } catch (error) {status(error.message,true);}
}
window.addEventListener('still-video-saved', async event => {
  if (event.detail?.localId !== pendingVideoId || event.detail.details?.assignment_id !== assignmentId) return;
  await enableQuestionsForSavedVideo(event.detail.assetId);
});
window.addEventListener('still-media-synced',()=>{void (async()=>{
  if (!pendingVideoJobId) return;
  const job=await assetStorage.mediaSession.store.getJob(pendingVideoJobId,assetStorage.user.id);
  if (job?.status !== 'synced') return;
  const expected=job.outcome?.asset_id || job.outcome?.asset?.id || job.outcome?.receipt?.asset_id;
  if (expected) await enableQuestionsForSavedVideo(expected);
})().catch(error=>console.warn('Quiz video recovery:',error.message));});
void runGuardedLifecycleApp({initialize:boot,pathname:location.pathname})
  .catch(error=>status(error.message,true));
