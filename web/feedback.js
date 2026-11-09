import {CloudflareStorage} from './cloudflare-storage.js';
import {recordStudentSubmission} from './student-recorder.js';

const $ = id => document.getElementById(id);
const player = $('feedback-video'), storage = new CloudflareStorage();
let dashboard, courses = [], selectedUnit = null, selectedVideo = null, videos = [], comments = [];
let unitRequest = 0, commentRequest = 0, loadingComments = false, posting = false, uploading = false;
const drafts = new Map();
const time = seconds => {
  const value = Math.max(0, Math.floor(Number(seconds) || 0));
  return [Math.floor(value / 60), value % 60].map(part => String(part).padStart(2, '0')).join(':');
};
function message(text, error = false) {
  $('feedback-status').textContent = text;
  $('feedback-status').classList.toggle('error', error);
}
async function request(path, options = {}) {
  const response = await fetch(path, {credentials: 'same-origin', ...options, headers: {'Content-Type': 'application/json', ...options.headers}});
  const result = await response.json();
  if (!response.ok) { const error = new Error(result.error || 'The request could not be completed.'); error.status = response.status; throw error; }
  return result;
}
function button(text, handler, className = '') {
  const node = document.createElement('button'); node.type = 'button'; node.textContent = text; node.className = className; node.onclick = handler; return node;
}
function draft() {
  if (!selectedVideo) return null;
  if (!drafts.has(selectedVideo.id)) drafts.set(selectedVideo.id, {body: '', timestamp: 0, captured: false, resume: false});
  return drafts.get(selectedVideo.id);
}
function updateUrl() {
  const query = new URLSearchParams();
  if (selectedUnit) {query.set('class', selectedUnit.course.id); if (selectedUnit.unit) query.set('unit', selectedUnit.unit.id);}
  if (selectedVideo) query.set('video', selectedVideo.id);
  history.replaceState(null, '', '/feedback' + (query.size ? '?' + query : ''));
}
function picker(name, options, value, onChange) {
  const label = document.createElement('label'), caption = document.createElement('span'), select = document.createElement('select');
  caption.className = 'sr-only'; caption.textContent = name; select.setAttribute('aria-label', name);
  for (const option of options) select.add(new Option(option.title || option.name, option.id));
  select.value = value; select.onchange = () => onChange(select.value); label.append(caption, select); return label;
}
function renderBreadcrumb() {
  const root = $('feedback-breadcrumb'); root.replaceChildren();
  if (!courses.length) return;
  const course = selectedUnit?.course || courses[0];
  root.append(picker('Class', courses, course.id, id => {
    const next = courses.find(item => item.id === id);
    void chooseUnit(next, next.units[0]).catch(error => message(error.message, true));
  }));
  const divider = document.createElement('span'); divider.textContent = '›'; divider.setAttribute('aria-hidden', 'true'); root.append(divider);
  if (course.units.length) root.append(picker('Unit', course.units, selectedUnit?.unit?.id || course.units[0].id, id => {
    void chooseUnit(course, course.units.find(unit => unit.id === id)).catch(error => message(error.message, true));
  }));
  else {const empty = document.createElement('span'); empty.textContent = 'No units yet'; root.append(empty);}
}
function renderVideos() {
  $('video-count').textContent = videos.length;
  const root = $('feedback-video-list'); root.replaceChildren();
  for (const video of videos) {
    const node = button('', () => chooseVideo(video), 'video-card' + (selectedVideo?.id === video.id ? ' selected' : ''));
    node.setAttribute('aria-pressed', String(selectedVideo?.id === video.id));
    const icon = document.createElement('span'); icon.className = 'video-icon'; icon.textContent = '▷'; icon.setAttribute('aria-hidden', 'true');
    const detail = document.createElement('span'), title = document.createElement('strong'), meta = document.createElement('small');
    title.textContent = video.title; meta.textContent = `${time(video.duration)} · ${video.comment_count} comment${video.comment_count === 1 ? '' : 's'}`;
    detail.append(title, meta); node.append(icon, detail); root.append(node);
  }
  if (!videos.length) {const empty = document.createElement('p'); empty.className = 'comments-empty'; empty.textContent = 'No videos posted in this unit yet.'; root.append(empty);}
}
function updateComposer() {
  const entry = draft();
  $('comment-body').disabled = !selectedVideo || loadingComments || posting;
  $('post-comment').disabled = !selectedVideo || loadingComments || posting || !entry?.body.trim();
  $('capture-time').disabled = !selectedVideo || posting;
  $('refresh-comments').disabled = !selectedVideo || loadingComments;
  $('comment-time').textContent = time(entry?.captured ? entry.timestamp : player.currentTime);
}
function updatePlayback() {
  const duration = Number.isFinite(player.duration) ? player.duration : selectedVideo?.duration || 0;
  $('current-time').textContent = time(player.currentTime); $('video-duration').textContent = time(duration);
  $('feedback-seek').max = duration || 1; $('feedback-seek').value = player.currentTime || 0;
  $('feedback-seek').setAttribute('aria-valuetext', `${time(player.currentTime)} of ${time(duration)}`);
  updateComposer();
  for (const node of document.querySelectorAll('[data-timestamp]')) node.classList.toggle('active', Math.abs(Number(node.dataset.timestamp) - player.currentTime) < 2);
}
function seek(timestamp) { player.currentTime = timestamp; updatePlayback(); }
function renderComments() {
  const root = $('feedback-comments'), markers = $('comment-markers'); root.replaceChildren(); markers.replaceChildren();
  $('comment-count').textContent = comments.length;
  const filter = $('comment-filter').value;
  const visible = comments.filter(comment => filter === 'all' || (filter === 'mine' ? comment.author_id === dashboard.user.id : comment.is_teacher));
  if (!visible.length) {
    const empty = document.createElement('p'); empty.className = 'comments-empty';
    empty.textContent = loadingComments ? 'Loading discussion…' : selectedVideo ? (filter === 'all' ? 'Start the discussion. Add the first comment at a moment in this video.' : 'No comments match this filter.') : 'Choose a video to see its discussion.';
    root.append(empty);
  }
  for (const comment of visible) {
    const article = document.createElement('article'); article.className = 'comment'; article.dataset.timestamp = comment.timestamp;
    const heading = document.createElement('div'); heading.className = 'comment-heading';
    const name = document.createElement('strong'); name.className = 'comment-author'; name.textContent = comment.author_name; heading.append(name);
    if (comment.is_teacher) {const badge = document.createElement('span'); badge.className = 'teacher-badge'; badge.textContent = 'Teacher'; heading.append(badge);}
    const jump = button(time(comment.timestamp), () => seek(comment.timestamp), 'comment-timestamp'); jump.setAttribute('aria-label', `Jump to ${time(comment.timestamp)}`); heading.append(jump);
    const body = document.createElement('p'); body.className = 'comment-body'; body.textContent = comment.body;
    const footer = document.createElement('div'); footer.className = 'comment-footer';
    const date = document.createElement('time'); date.dateTime = new Date(comment.created_at).toISOString(); date.textContent = new Date(comment.created_at).toLocaleString(); footer.append(date);
    if (comment.can_delete) footer.append(button('Delete', async () => {
      const id = selectedVideo.id;
      try {await request(`/api/feedback/videos/${id}/comments/${comment.id}`, {method: 'DELETE'}); if (selectedVideo?.id === id) await loadComments();}
      catch (error) {message(error.message, true);}
    }, 'text-button'));
    article.append(heading, body, footer); root.append(article);
    const marker = button('●', () => seek(comment.timestamp), 'timeline-marker');
    marker.title = `${time(comment.timestamp)} · ${comment.author_name}: ${comment.body}`; marker.setAttribute('aria-label', marker.title);
    marker.style.left = `${Math.min(100, comment.timestamp / (selectedVideo?.duration || 1) * 100)}%`; marker.dataset.timestamp = comment.timestamp; markers.append(marker);
  }
  updatePlayback();
}
async function loadComments() {
  const id = selectedVideo?.id, sequence = ++commentRequest;
  if (!id) return;
  loadingComments = true; updateComposer();
  try {
    const result = await request(`/api/feedback/videos/${id}/comments`);
    if (sequence !== commentRequest || selectedVideo?.id !== id) return;
    comments = result.comments; selectedVideo.comment_count = comments.length; renderVideos();
  } finally {
    if (sequence === commentRequest) {loadingComments = false; renderComments();}
  }
}
function chooseVideo(video) {
  if (selectedVideo?.id === video?.id) return;
  ++commentRequest; selectedVideo = video || null; comments = []; loadingComments = false;
  player.pause(); player.removeAttribute('src');
  if (video) player.src = `/media/${encodeURIComponent(video.asset_id)}`;
  player.load(); player.playbackRate = Number($('playback-speed').value);
  player.hidden = !video; $('feedback-empty').hidden = !!video; $('timeline-controls').hidden = !video;
  $('feedback-video-title').textContent = video?.title || 'Choose a video';
  $('remove-video').hidden = !video || !selectedUnit?.course.is_teacher;
  $('comment-body').value = draft()?.body || '';
  renderVideos(); renderComments(); updateUrl();
  if (video) void loadComments().catch(error => message(error.message, true));
}
async function chooseUnit(course, unit, videoId = null) {
  const sequence = ++unitRequest;
  chooseVideo(null); selectedUnit = {course, unit}; videos = [];
  $('teacher-actions').hidden = !course.is_teacher || !unit;
  $('unit-label').textContent = unit?.title || course.name;
  renderBreadcrumb(); renderVideos(); renderComments(); updateUrl();
  if (!unit) { message('This class has no units yet. Add a unit in Classes.'); return; }
  message('Loading unit videos…');
  const result = await request(`/api/units/${unit.id}/feedback`);
  if (sequence !== unitRequest) return;
  videos = result.videos; chooseVideo(videos.find(video => video.id === videoId) || videos[0]); renderVideos();
  message(course.is_teacher ? 'Post videos for this unit. Everyone in the class can join the discussion.' : 'Watch a unit video and add comments at specific moments.');
}
function captureTime() {
  const entry = draft(); if (!entry) return;
  if (!entry.captured) entry.resume = !player.paused;
  entry.timestamp = Math.min(player.currentTime || 0, selectedVideo.duration); entry.captured = true; player.pause(); updateComposer();
}
$('comment-body').onfocus = () => {if (!draft()?.captured) captureTime();};
$('comment-body').oninput = event => {if (draft()) {draft().body = event.target.value; updateComposer();}};
$('capture-time').onclick = captureTime;
$('comment-body').onkeydown = event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {event.preventDefault(); if (!$('post-comment').disabled) $('comment-form').requestSubmit();}
};
$('comment-form').onsubmit = async event => {
  event.preventDefault(); const video = selectedVideo, entry = draft();
  if (!video || !entry?.body.trim() || posting) return;
  if (!entry.captured) captureTime();
  posting = true; updateComposer();
  try {
    await request(`/api/feedback/videos/${video.id}/comments`, {method: 'POST', body: JSON.stringify({timestamp: entry.timestamp, body: entry.body})});
    const resume = entry.resume; drafts.delete(video.id);
    if (selectedVideo?.id === video.id) {
      $('comment-body').value = ''; await loadComments();
      if (resume) await player.play().catch(() => {});
    }
    message('Comment posted.');
  } catch (error) {message(error.message, true);}
  finally {posting = false; updateComposer();}
};
$('comment-filter').onchange = renderComments;
$('refresh-comments').onclick = () => void loadComments().catch(error => message(error.message, true));
$('feedback-seek').oninput = event => seek(Number(event.target.value));
$('playback-speed').onchange = event => {player.playbackRate = Number(event.target.value);};
for (const event of ['timeupdate', 'loadedmetadata', 'durationchange', 'emptied']) player.addEventListener(event, updatePlayback);
player.addEventListener('error', () => {if (selectedVideo) message('This video could not be played. Refresh the page or ask your teacher to check the file.', true);});
$('add-videos').onclick = () => {
  $('post-videos-form').reset(); $('upload-status').textContent = 'Videos up to 2 GB each.';
  $('post-videos-dialog').showModal();
};
$('cancel-post-videos').onclick = () => $('post-videos-dialog').close();
$('post-videos-dialog').addEventListener('cancel', event => {if (uploading) event.preventDefault();});
async function postVideo(file, unitId, title, onProgress) {
  return storage.uploadVideo(file, {kind: 'unit_feedback', unit_id: unitId, title: title.slice(0, 200), filename: file.name || 'unit-video.webm'}, {onProgress});
}
$('post-videos-form').onsubmit = async event => {
  event.preventDefault(); if (uploading || !selectedUnit?.unit) return;
  const files = [...$('unit-video-files').files], target = selectedUnit, form = event.currentTarget;
  if (!files.length) return;
  uploading = true;
  for (const element of form.elements) element.disabled = true;
  let lastId;
  try {
    for (const [index, file] of files.entries()) {
      const title = (files.length === 1 && $('unit-video-title').value.trim()) || file.name.replace(/\.[^.]+$/, '');
      const result = await postVideo(file, target.unit.id, title || 'Unit video', progress => {
        $('upload-status').textContent = `Posting ${index + 1} of ${files.length}: ${Math.round(progress * 100)}%`;
      });
      lastId = result.upload_id;
      // A partial batch can be retried without posting successful files again.
      const remaining = new DataTransfer(); for (const pending of files.slice(index + 1)) remaining.items.add(pending);
      $('unit-video-files').files = remaining.files;
    }
    $('post-videos-dialog').close(); message('Unit videos posted.');
  } catch (error) {$('upload-status').textContent = `${error.message} Any videos already posted are saved; retry the remaining files.`;}
  finally {
    uploading = false; for (const element of form.elements) element.disabled = false;
    if (selectedUnit === target) await chooseUnit(target.course, target.unit, lastId).catch(error => message(error.message, true));
  }
};
$('record-video').onclick = () => {
  const target = selectedUnit;
  void recordStudentSubmission({title: 'Record unit video', onSubmit: async file => {
    message('Posting your recording…');
    const result = await postVideo(file, target.unit.id, 'Unit recording', progress => message(`Posting recording: ${Math.round(progress * 100)}%`));
    if (selectedUnit === target) await chooseUnit(target.course, target.unit, result.upload_id);
    message('Recording posted.');
  }, onError: error => message(error.message, true)});
};
$('remove-video').onclick = async () => {
  const video = selectedVideo;
  if (!video || !confirm(`Remove “${video.title}” and its class comments?`)) return;
  try {
    await request(`/api/feedback/videos/${video.id}`, {method: 'DELETE'});
    if (selectedVideo?.id === video.id) await chooseUnit(selectedUnit.course, selectedUnit.unit);
    message('Video removed.');
  } catch (error) {message(error.message, true);}
};
async function boot() {
  try {dashboard = await request('/api/lms/dashboard');}
  catch (error) {if (error.status === 401) {location.replace('/login'); return;} throw error;}
  storage.setUser(dashboard.user);
  courses = [...dashboard.classes_teaching.map(course => ({...course, is_teacher: true})),
    ...dashboard.classes_participating.filter(course => !dashboard.classes_teaching.some(owned => owned.id === course.id))];
  $('feedback-workspace').hidden = false;
  if (!courses.length) {message('No classes yet. Open Classes to create a class or ask your teacher to add you.'); renderComments(); return;}
  const query = new URLSearchParams(location.search);
  const course = courses.find(course => course.id === query.get('class') || course.units.some(unit => unit.id === query.get('unit'))) || courses[0];
  await chooseUnit(course, course.units.find(unit => unit.id === query.get('unit')) || course.units[0], query.get('video'));
}
boot().catch(error => message(error.message, true));
