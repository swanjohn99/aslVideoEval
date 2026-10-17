import {uid, clone, clock, makeFeedback, searchClips, isFinished, visibleInSelectedFolder, pathUnderVideo, DEFAULT_PAD, DEFAULT_KEYS} from './core.js';
import {GamepadInput} from './gamepad.js';

const $ = id => document.getElementById(id);
const video = $('student-video');
const dialogs = [...document.querySelectorAll('dialog')];
let state, revision = 0, assets = new Map(), capabilities = {}, history = [];
let selectedAsset = null, markedIn = null, markedOut = null, looping = false;
let editCount = 0, savedCount = 0, saveTimer, saving = null, busy = false;
let libraryFilter = 'recent', previewEntry = null, editEntryId = null, newEntryAsset = null;
let editAssignmentId = null, referenceReplace = null, lastAcceptedAsset = null, lastAcceptedLibraryId = null;
let toastTimer, lastPositionSave = 0, bindCapture = null, detectedPad = null, testPadKey = '';
let padFocused = false;
let previewSubmissionId = null;
let folderPaths = {source: '', output: ''}, browsedFolder = null;
let trackingAsset = null, trackingTimer = null, trackingError = '', trackingLog = '', trackingStatus = null, pointsViewPending = null;
const trackingWait = new Set();
let rec = {phase: 'idle', stream: null, media: null, blob: null, url: null, interval: null, timeout: null, elapsed: 0, asset: null};

const currentAssignment = () => state?.assignments.find(item => item.id === state.session.assignment_id);
const visibleSubmission = item => item.demo || currentAssignment()?.demo || videoInSelectedFolder(assets.get(item.asset_id), state.session.source_folder || '');
const submissions = () => state?.submissions.filter(item => item.assignment_id === state.session.assignment_id && visibleSubmission(item)) || [];
const submission = () => submissions().find(item => item.id === state.session.submission_id);
const feedback = () => submission()?.feedback.find(item => item.id === state.session.feedback_id);
const currentDialog = () => dialogs.filter(dialog => dialog.open).at(-1);
const activeDuration = () => Number.isFinite(video.duration) ? video.duration : assets.get(submission()?.asset_id)?.duration || 0;
const now = () => Date.now() / 1000;
const padNames = {confirm: 'Play / select', back: 'Back / cancel', feedback: 'Feedback actions', library: 'Clip shelf', markIn: 'Mark start', markOut: 'Mark end', rewind: 'Seek backward', forward: 'Seek forward', menu: 'Review menu'};

function element(tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value !== undefined) node.textContent = value;
  return node;
}
function button(label, handler, className = 'small') {
  const node = element('button', className, label); node.type = 'button';
  node.addEventListener('click', handler); return node;
}
function notify(message, error = false) {
  $('toast').textContent = message; $('toast').classList.toggle('error', error); $('toast').hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => {$('toast').hidden = true;}, error ? 9000 : 4000);
}
async function api(path, options = {}) {
  const result = await fetch(path, options);
  const data = await result.json();
  if (!result.ok) throw new Error(data.error || 'The operation failed.');
  return data;
}
const post = (path, data) => api(path, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(data)});
function remember() {history.push(clone(state)); if (history.length > 30) history.shift();}
function touch(item = submission()) {
  if (item && ['Unreviewed', 'Ready', 'Exported'].includes(item.status)) item.status = 'In progress';
}
function dirty() {
  editCount++; $('save-state').textContent = 'Saving…'; $('save-state').classList.remove('failed');
  clearTimeout(saveTimer); saveTimer = setTimeout(() => saveNow().catch(error => notify(error.message, true)), 650);
}
async function saveNow() {
  clearTimeout(saveTimer);
  if (saving) {await saving; if (savedCount < editCount) return saveNow(); return;}
  if (savedCount === editCount) return;
  const count = editCount, snapshot = clone(state);
  saving = post('/api/state', {state: snapshot, revision}).then(result => {
    revision = result.revision; savedCount = count;
    $('save-state').textContent = savedCount === editCount ? 'Saved locally' : 'Saving…';
    $('save-state').classList.remove('failed');
  }).catch(error => {$('save-state').textContent = 'Save failed · retry in Menu'; $('save-state').classList.add('failed'); throw error;}).finally(() => {saving = null;});
  await saving;
  if (savedCount < editCount) return saveNow();
}
async function work(label, operation) {
  if (busy) return;
  busy = true; $('busy-label').textContent = label; $('busy').hidden = false; video.pause();
  document.querySelector('.workspace').inert = true;
  document.querySelector('.topbar').inert = true;
  const modal = currentDialog();
  if (modal) {modal.append($('busy')); modal.inert = true;}
  try {return await operation();} catch (error) {notify(error.message, true);}
  finally {busy = false; $('busy').hidden = true; document.body.append($('busy')); if (modal) modal.inert = false; document.querySelector('.workspace').inert = false; document.querySelector('.topbar').inert = false;}
}
function openDialog(id, focus = null) {
  video.pause(); const dialog = $(id);
  if (!dialog.open) dialog.showModal();
  const target = focus ? $(focus) : dialog.querySelector('button:not([disabled]), input, select');
  requestAnimationFrame(() => target?.focus()); updateHint();
}
function closeDialog(dialog = currentDialog()) {
  if (!dialog) return;
  if (dialog === $('student-view-dialog')) capturePreviewLayout();
  dialog.querySelectorAll('video').forEach(player => player.pause());
  dialog.close(); updateHint();
  if (!currentDialog()) requestAnimationFrame(() => {$('play').focus(); padFocused = false;});
}
function shortcutLetter(name) {
  return (state?.session.shortcuts?.[name] || DEFAULT_KEYS[name] || '').toUpperCase();
}
function applyShortcutLabels() {
  const letter = shortcutLetter('browseVideos');
  for (const id of ['video-folders', 'menu-video-folders']) {
    const node = $(id);
    node.replaceChildren(document.createTextNode('Browse for video '), element('kbd', '', letter));
    node.title = `Browse for video (${letter})`;
    node.setAttribute('aria-keyshortcuts', letter);
  }
}
function updateHint() {
  const modal = currentDialog();
  const labels = state?.session.pad_labels || 'positions';
  const select = labels === 'xbox' ? 'A' : labels === 'playstation' ? 'Cross' : 'Lower button';
  const browse = shortcutLetter('browseVideos');
  $('context-hint').textContent = modal ? detectedPad ? `${select} Select · Right button Back · Direction pad Move · ${modal === $('recorder-dialog') ? 'Put the controller down while signing' : 'Your review position is preserved'}` : 'Tab / arrows Navigate · Enter Select · Escape Back · Your review position is preserved' : detectedPad ? `${select} Play/pause · Left button Feedback · Upper button Library · Shoulders Mark · Menu Controls` : `Space Play/pause · [ / ] Previous / next video · I/O Mark · R Record · F Library · ${browse} Browse · V Menu`;
  applyShortcutLabels();
}
function setOptions(node, values, includeAll = false) {
  node.replaceChildren(); if (includeAll) {const option = element('option', '', 'All categories'); option.value = ''; node.append(option);}
  for (const value of values) {const option = element('option', '', value); option.value = value; node.append(option);}
}
function applyPreferences() {
  document.body.classList.toggle('sofa', state.session.sofa);
  document.documentElement.style.setProperty('--scale', state.session.scale || 1);
  $('mode').textContent = state.session.sofa ? 'Desk view' : 'Sofa view';
  requestAnimationFrame(fitSofa);
}
function fitSofa() {
  const shell = $('video-shell');
  if (!state?.session.sofa || innerWidth < 800 || document.fullscreenElement) {shell.style.maxHeight = ''; return;}
  const outerHeight = node => {const css = getComputedStyle(node); return node.getBoundingClientRect().height + parseFloat(css.marginTop || 0) + parseFloat(css.marginBottom || 0);};
  const stageCss = getComputedStyle(document.querySelector('.review-stage'));
  const chrome = ['.topbar', '.bottom-bar', '.stage-heading', '.transport', '.review-bottom', '.feedback-strip'].reduce((sum, selector) => sum + outerHeight(document.querySelector(selector)), 0);
  shell.style.maxHeight = `${Math.max(190, innerHeight - chrome - parseFloat(stageCss.paddingTop) - parseFloat(stageCss.paddingBottom) - 12)}px`;
}
function renderAssignments() {
  $('assignment').replaceChildren();
  for (const assignment of state.assignments) {const option = element('option', '', assignment.title); option.value = assignment.id; $('assignment').append(option);}
  $('assignment').value = state.session.assignment_id || '';
  if (!state.assignments.length) {const option = element('option', '', 'Create an assignment'); $('assignment').append(option);}
  $('assignment-instructions').textContent = currentAssignment()?.instructions || 'Create an assignment and import your submissions.';
}
function renderQueue() {
  const list = $('submission-list'); list.replaceChildren();
  for (const item of submissions()) {
    const card = button('', () => selectSubmission(item.id), `submission-card${submission()?.id === item.id ? ' selected' : ''}`);
    card.setAttribute('aria-pressed', String(submission()?.id === item.id));
    const asset = assets.get(item.asset_id);
    const thumbnail = element('img'); thumbnail.alt = ''; thumbnail.src = `/media/${item.asset_id}/thumb`; thumbnail.loading = 'lazy';
    thumbnail.onerror = () => {thumbnail.removeAttribute('src'); thumbnail.style.visibility = 'hidden';};
    const detail = element('span'); detail.append(element('span', 'submission-name', item.name), element('span', 'submission-meta', `${clock(asset?.duration)} · ${item.status}`));
    card.append(thumbnail, detail); list.append(card);
  }
  if (!submissions().length) list.append(element('p', 'muted', state.session.source_folder && !currentAssignment()?.demo ? 'No videos from the selected folder are loaded for this assignment.' : 'Your imported videos will appear here.'));
  const complete = submissions().filter(item => ['Ready', 'Exported'].includes(item.status)).length;
  $('review-progress').textContent = submissions().length ? `${complete} of ${submissions().length} reviews ready · your pace` : 'Manual review · your pace';
}
function renderPlayer() {
  const item = submission(), asset = assets.get(item?.asset_id);
  $('student-title').textContent = item?.name || 'Your review studio';
  $('student-status').textContent = item?.status || 'Ready when you are';
  $('student-status').classList.toggle('ready', ['Ready', 'Exported'].includes(item?.status));
  $('review-kicker').textContent = currentAssignment()?.title || 'SETTLE IN. TAKE YOUR TIME.';
  const fullPath = asset?.source_path || asset?.source_folder || folderPaths.source || '';
  const pathLabel = pathUnderVideo(fullPath);
  $('video-path').textContent = pathLabel;
  $('video-path').title = fullPath;
  $('empty-stage').hidden = !!item;
  $('source-note').replaceChildren();
  if (asset?.attribution?.source_url) {
    const link = element('a', '', 'Public demo · ' + (asset.attribution.creator || 'source attribution'));
    link.href = asset.attribution.source_url; link.target = '_blank'; link.rel = 'noopener'; $('source-note').append(link);
  }
  const enabled = !!item;
  for (const id of ['play', 'mark-in', 'mark-out', 'add-feedback', 'record', 'library', 'ready', 'student-preview', 'export', 'feedback-toggle', 'rename-student']) $(id).disabled = !enabled;
  $('export').disabled = !enabled;
  if (selectedAsset !== item?.asset_id) {
    video.pause(); markedIn = markedOut = null; looping = false;
    selectedAsset = item?.asset_id || null;
    if (selectedAsset) {video.src = `/media/${selectedAsset}`; video.load();} else {video.removeAttribute('src'); video.load();}
  }
  updateTransport();
  syncTracking();
}
function syncTracking() {
  const assetId = submission()?.asset_id || null;
  if (assetId === trackingAsset) return;
  trackingAsset = assetId;
  clearTimeout(trackingTimer);
  trackingError = '';
  refreshTracking();
}
async function refreshTracking() {
  const assetId = trackingAsset;
  const start = $('track-motion'), view = $('view-tracking'), points = $('view-points');
  if (!assetId) {
    start.disabled = true; view.disabled = true; points.disabled = true; points.textContent = 'View points only';
    start.textContent = 'Track fingers & mouth';
    return;
  }
  try {
    const data = await api('/api/tracking/' + assetId);
    if (assetId !== trackingAsset) return;
    trackingStatus = data;
    logTracking(assetId, data);
    view.disabled = !data.ready;
    points.dataset.ready = data.points_ready ? '1' : '';
    points.textContent = pointsViewPending === assetId && !data.points_ready ? 'Preparing points…' : 'View points only';
    points.disabled = data.status === 'running' || (!data.ready && !data.points_ready);
    if (data.points_ready && pointsViewPending === assetId) {
      pointsViewPending = null;
      viewTracking(true);
    }
    if (data.status === 'running') {
      start.disabled = true;
      const percent = Math.round((data.progress || 0) * 100);
      start.textContent = percent > 0 ? `Tracking… ${percent}%` : 'Tracking…';
      clearTimeout(trackingTimer);
      trackingTimer = setTimeout(refreshTracking, 1000);
    } else if (data.status === 'error') {
      if (pointsViewPending === assetId) {pointsViewPending = null; points.textContent = 'View points only';}
      start.disabled = false; start.textContent = 'Retry tracking';
      if (trackingError !== data.error) {trackingError = data.error || 'Tracking failed.'; notify(trackingError, true);}
      trackingWait.delete(assetId);
    } else if (data.ready) {
      start.disabled = false; start.textContent = 'Track again';
      if (trackingWait.has(assetId)) {trackingWait.delete(assetId); notify('Tracking videos are ready.');}
    } else {
      start.disabled = false; start.textContent = 'Track fingers & mouth';
    }
  } catch (error) {
    if (assetId !== trackingAsset) return;
    start.disabled = false; view.disabled = true; points.disabled = true; points.textContent = 'View points only';
    start.textContent = 'Track fingers & mouth';
  }
}
function logTracking(assetId, data) {
  const percent = Math.round((data.progress || 0) * 100);
  const line = `Tracking ${assetId.slice(0, 8)}: ${data.status}${data.status === 'running' ? ' ' + percent + '%' : ''}${data.error ? ' - ' + data.error : ''}`;
  if (line === trackingLog) return;
  trackingLog = line;
  console.log(line);
}
function trackingFailure(error) {
  if (/unknown endpoint/i.test(error.message) || capabilities.tracking === undefined) return 'Close the start.cmd window and open it again, then click Track fingers & mouth.';
  return error.message;
}
async function startTracking() {
  const assetId = submission()?.asset_id;
  if (!assetId || $('track-motion').disabled) return;
  if (capabilities.tracking === undefined) {notify(trackingFailure(new Error('Unknown endpoint')), true); console.error('Tracking route is missing. Restart start.cmd so this server loads the tracking endpoint.'); return;}
  $('track-motion').disabled = true; $('track-motion').textContent = 'Starting tracking…';
  console.log('Tracking ' + assetId.slice(0, 8) + ': requested');
  try {
    await post('/api/tracking', {asset_id: assetId});
    trackingWait.add(assetId); trackingError = '';
    notify('Tracking started. You can keep reviewing.');
    refreshTracking();
  } catch (error) {if (pointsViewPending === assetId) pointsViewPending = null; console.error(error); notify(trackingFailure(error), true); refreshTracking();}
}
function viewTracking(points) {
  const assetId = submission()?.asset_id;
  if (!assetId) return;
  const button = $(points ? 'view-points' : 'view-tracking');
  if (points && button.dataset.ready !== '1') {
    if (button.disabled) return;
    if (!trackingStatus || !Object.prototype.hasOwnProperty.call(trackingStatus, 'points_ready')) {
      notify('Close the start.cmd window and open it again, then click View points only.', true);
      return;
    }
    pointsViewPending = assetId;
    button.textContent = 'Preparing points…';
    if (!$('track-motion').disabled) startTracking();
    return;
  }
  if (button.disabled) return;
  const player = $('tracking-video');
  $('tracking-title').textContent = points ? 'Points only' : 'Tracking video';
  $('tracking-note').textContent = points
    ? 'Fingertips and mouth on an empty background. Amber dots are fingertips. Pink dots are the mouth.'
    : 'Amber dots are fingertips. Pink dots are the mouth. This is a guide for review, not a score.';
  player.setAttribute('aria-label', points ? 'Finger and mouth points' : 'Finger and mouth tracking video');
  player.src = `/media/${assetId}/${points ? 'tracking-points' : 'tracking'}?t=${Date.now()}`;
  openDialog('tracking-dialog');
  player.play().catch(() => {});
}
function renderSections() {
  $('timeline-markers').replaceChildren(); $('feedback-strip').replaceChildren();
  for (const item of [...(submission()?.feedback || [])].sort((a, b) => a.start - b.start)) {
    const label = `${clock(item.start)}${item.end > item.start ? '–' + clock(item.end) : ''}`;
    $('timeline-markers').append(button(label, () => selectFeedback(item.id)));
    const chip = button(`${label} · ${item.label || item.category}${item.purpose === 'Strength' ? ' · Strength' : ''}`, () => selectFeedback(item.id), `feedback-chip${feedback()?.id === item.id ? ' selected' : ''}`);
    chip.setAttribute('aria-pressed', String(feedback()?.id === item.id)); $('feedback-strip').append(chip);
  }
  requestAnimationFrame(fitSofa);
}
function renderEditor() {
  const item = feedback(); $('no-feedback').hidden = !!item; $('feedback-editor').hidden = !item;
  if (!item) return;
  $('feedback-start').value = item.start.toFixed(2); $('feedback-end').value = item.end.toFixed(2);
  $('purpose').value = item.purpose; $('category').value = item.category;
  $('feedback-label').value = item.label; $('feedback-note').value = item.note; $('private-note').value = item.private_note || '';
  $('attached-clips').replaceChildren();
  for (const [index, clip] of item.clips.entries()) {
    const card = element('div', 'attached-clip'); card.append(element('div', 'attached-clip-title', clip.title || 'Signed correction'));
    const actions = element('div', 'row');
    actions.append(button('Preview', () => previewAsset(clip.asset_id, clip.title)), button('Save to shelf', () => editLibrary(null, clip.asset_id)), button('↑', () => moveClip(index, -1)), button('↓', () => moveClip(index, 1)), button('Remove', () => {remember(); item.clips.splice(index, 1); touch(); dirty(); render();}));
    actions.children[2].disabled = index === 0; actions.children[3].disabled = index === item.clips.length - 1;
    card.append(actions); $('attached-clips').append(card);
  }
  if (!item.clips.length) $('attached-clips').append(element('p', 'muted', 'Add a signed demonstration, a saved clip, or a written note.'));
}
function alignSubmissionToFolder() {
  if (!state) return;
  if (submissions().some(item => item.id === state.session.submission_id)) return;
  const next = submissions()[0]?.id || null;
  if (state.session.submission_id === next) return;
  const previous = state.submissions.find(item => item.id === state.session.submission_id);
  if (previous && selectedAsset === previous.asset_id && video.readyState >= 1) previous.position = Math.max(0, video.currentTime || 0);
  state.session.submission_id = next;
  state.session.feedback_id = submissions()[0]?.feedback?.[0]?.id || null;
  selectedAsset = null; markedIn = markedOut = null; looping = false;
  dirty();
}
function render() {alignSubmissionToFolder(); applyPreferences(); renderAssignments(); renderQueue(); renderPlayer(); renderSections(); renderEditor(); updateHint();}
function showFeedback() {$('feedback-panel').hidden = false; document.querySelector('.workspace').classList.add('with-feedback'); renderEditor(); requestAnimationFrame(fitSofa);}
function hideFeedback() {$('feedback-panel').hidden = true; document.querySelector('.workspace').classList.remove('with-feedback'); requestAnimationFrame(fitSofa);}
function position() {return Math.max(0, video.readyState >= 1 ? video.currentTime : submission()?.position || 0);}
function seek(seconds) {video.currentTime = Math.max(0, Math.min(activeDuration(), seconds)); if (submission()) {submission().position = video.currentTime; dirty();} updateTransport();}
function stepVideo(delta) {
  if (!submission() || video.readyState < 1) return;
  video.pause();
  const target = Math.max(0, Math.min(activeDuration(), position() + delta));
  if (looping && feedback() && (target < feedback().start || target >= feedback().end)) looping = false;
  seek(target);
}
function updateTransport() {
  $('time').textContent = clock(video.currentTime); $('duration').textContent = clock(activeDuration());
  $('seek').max = activeDuration() || 1; $('seek').value = video.currentTime || 0;
  $('play').textContent = video.paused ? '▶' : 'Ⅱ'; $('play').setAttribute('aria-label', video.paused ? 'Play video' : 'Pause video');
  $('loop').setAttribute('aria-pressed', String(looping));
  $('range-label').textContent = markedIn !== null ? `Start ${clock(markedIn, true)}${markedOut !== null ? ' · End ' + clock(markedOut, true) : ' · mark an end or add a point'}` : feedback() ? `Selected ${clock(feedback().start, true)}–${clock(feedback().end, true)}` : 'Choose a moment worth revisiting';
}
function playPause() {if (!submission()) return; if (video.paused) video.play().catch(error => notify('Video could not play: ' + error.message, true)); else video.pause();}
function selectSubmission(id) {
  video.pause();
  if (submission()) submission().position = position();
  const item = state.submissions.find(row => row.id === id); if (!item) return;
  state.session.submission_id = id; state.session.assignment_id = item.assignment_id; state.session.feedback_id = item.feedback[0]?.id || null;
  state.session.marked_in = state.session.marked_out = null;
  $('break-overlay').hidden = true; selectedAsset = null; render(); dirty();
}
function nextStudent(direction) {const list = submissions(); if (!list.length) return; const index = list.findIndex(item => item.id === submission()?.id); selectSubmission(list[(index + direction + list.length) % list.length].id);}
function selectFeedback(id) {state.session.feedback_id = id; if (feedback()) {seek(feedback().start); showFeedback(); renderSections(); renderEditor(); dirty();}}
function nextFeedback(direction) {const list = [...(submission()?.feedback || [])].sort((a, b) => a.start - b.start); if (!list.length) return; const index = list.findIndex(item => item.id === feedback()?.id); selectFeedback(list[(index + direction + list.length) % list.length].id);}
function mark(which) {
  if (!submission()) return;
  if (which === 'in') {markedIn = position(); markedOut = null;} else {markedOut = position(); if (markedIn === null) markedIn = markedOut;}
  state.session.marked_in = markedIn; state.session.marked_out = markedOut; dirty(); updateTransport();
  notify(which === 'in' ? 'Section start marked' : 'Section end marked');
}
function addFeedback() {
  if (!submission()) return null;
  if (markedIn !== null && markedOut !== null && markedOut < markedIn) {notify('Mark an end after the start of the section.', true); return null;}
  remember(); const start = markedIn ?? position(), end = markedOut ?? start;
  const item = makeFeedback(start, end); submission().feedback.push(item); state.session.feedback_id = item.id;
  markedIn = markedOut = null; state.session.marked_in = state.session.marked_out = null;
  touch(); dirty(); render(); showFeedback(); return item;
}
function ensureFeedback() {return markedIn !== null ? addFeedback() : feedback() || addFeedback();}
function hasResponseRange() {
  if (!submission()) return false;
  const start = markedIn !== null ? markedIn : feedback()?.start;
  const end = markedIn !== null ? markedOut : feedback()?.end;
  if (start === undefined || end === undefined || end === null || end <= start) {
    notify('Mark a start and an end on the original video before adding a teacher response.', true);
    return false;
  }
  return true;
}
function moveClip(index, direction) {const item = feedback(), target = index + direction; if (!item || target < 0 || target >= item.clips.length) return; remember(); [item.clips[index], item.clips[target]] = [item.clips[target], item.clips[index]]; touch(); dirty(); renderEditor();}
function undo() {if (!history.length) return notify('No earlier edit to undo.'); state = history.pop(); selectedAsset = null; dirty(); render(); notify('Last edit undone.');}
function newAssignment(edit = false) {
  editAssignmentId = edit ? currentAssignment()?.id : null; const item = edit ? currentAssignment() : null;
  $('assignment-dialog-title').textContent = edit ? 'Assignment details' : 'New assignment';
  $('assignment-title').value = item?.title || ''; $('instructions').value = item?.instructions || ''; $('target').value = item?.target || '';
  openDialog('assignment-dialog', 'assignment-title');
}
function updateFolderPaths(data) {
  folderPaths.source = data.source_folder ?? state.session.source_folder ?? '';
  if (data.output_folder !== undefined) folderPaths.output = data.output_folder || '';
}
function folderStatus(message, error = false) {
  $('folder-status').textContent = message;
  $('folder-status').classList.toggle('folder-error', error);
}
function renderFolderSettings() {
  $('saved-source-folder').textContent = folderPaths.source || 'No source folder selected';
  $('saved-output-folder').textContent = folderPaths.output || 'Default output folder';
  const pending = $('source-folder-path').value.trim() !== folderPaths.source;
  $('save-source-folder').disabled = !!browsedFolder && $('source-folder-path').value.trim() === browsedFolder.path && !browsedFolder.output_folder;
  $('load-source-folder').disabled = !folderPaths.source || pending;
  $('load-source-folder').title = pending ? 'Save this folder before loading its videos.' : !folderPaths.source ? 'Choose and save a source folder first.' : '';
}
function acceptFolderWorkspace(data) {
  state = data.state; revision = data.revision;
  assets = new Map(data.assets.map(asset => [asset.id, asset]));
  history = []; savedCount = editCount; clearTimeout(saveTimer);
  updateFolderPaths(data); selectedAsset = null;
  $('save-state').textContent = 'Saved locally'; $('save-state').classList.remove('failed');
  render(); renderFolderSettings();
}
async function browseSourceFolder(path) {
  await work('Opening video folders…', async () => {
    try {
      const data = await post('/api/folders', {path});
      browsedFolder = data;
      $('source-folder-path').value = data.path;
      $('folder-current-path').textContent = data.path || 'Computer folders';
      $('folder-up').disabled = data.parent === null;
      $('folder-root').disabled = !data.root || data.path === data.root;
      $('folder-drives').replaceChildren();
      for (const drive of data.drives || []) $('folder-drives').append(button(drive.name, () => browseSourceFolder(drive.path)));
      $('folder-list').replaceChildren();
      for (const item of data.folders) {
        const entry = button(item.name, () => browseSourceFolder(item.path), 'folder-entry');
        entry.setAttribute('aria-label', `Open folder ${item.name}`);
        $('folder-list').append(entry);
      }
      const videos = data.videos || [];
      const videoCount = data.video_count ?? videos.length;
      if (videoCount) {
        $('folder-list').append(element('p', 'muted', `${videoCount} video${videoCount === 1 ? '' : 's'} in this folder`));
        for (const item of videos) $('folder-list').append(element('p', 'folder-file', item.name));
        if (videoCount > videos.length) $('folder-list').append(element('p', 'muted', `Showing ${videos.length} of ${videoCount}.`));
      } else if (!data.folders.length) $('folder-list').append(element('p', 'muted', 'No subfolders or videos in this folder.'));
      $('folder-candidate-output').textContent = data.output_folder ? `Output for this folder: ${data.output_folder}` : '';
      const videoNote = videoCount ? `${videoCount} video${videoCount === 1 ? '' : 's'} here. ` : '';
      folderStatus(data.path === folderPaths.source ? videoNote + 'This is your saved source folder.' : data.output_folder ? videoNote + 'Save this folder to select it.' : 'Choose a source folder inside this root folder.');
      renderFolderSettings();
      const dialog = $('video-folders-dialog');
      const delta = $('folder-list').getBoundingClientRect().top - dialog.getBoundingClientRect().top;
      if (delta > dialog.clientHeight * .55) dialog.scrollTop += delta - 8;
    } catch (error) {folderStatus(error.message, true); throw error;}
  });
}
function openVideoFolders() {
  $('source-folder-path').value = folderPaths.source;
  renderFolderSettings(); folderStatus('');
  openDialog('video-folders-dialog', 'source-folder-path');
  browseSourceFolder('');
}
async function saveSourceFolder(event) {
  event.preventDefault();
  await work('Saving your video folder…', async () => {
    try {
      await saveNow();
      const data = await post('/api/source-folder', {path: $('source-folder-path').value.trim(), revision});
      acceptFolderWorkspace(data); $('source-folder-path').value = folderPaths.source; renderFolderSettings();
      if ($('source-folder-path').value !== browsedFolder?.path) $('folder-candidate-output').textContent = '';
      folderStatus(folderPaths.source ? 'Folder saved. Load its videos into the current assignment when you are ready.' : 'Source folder cleared. New uploads use the default output folder.');
      notify('Video folder setting saved.');
    } catch (error) {folderStatus(error.message, true); throw error;}
  });
}
async function importSourceFolder() {
  if (!currentAssignment()) {folderStatus('Create an assignment before loading videos from this folder.', true); notify('Create an assignment before loading videos from this folder.', true); return;}
  if (!folderPaths.source || $('source-folder-path').value.trim() !== folderPaths.source) {folderStatus('Save a source folder before loading its videos.', true); return;}
  await work('Loading videos from your folder…', async () => {
    try {
      await saveNow();
      const data = await post('/api/import-source', {assignment_id: currentAssignment().id, revision});
      acceptFolderWorkspace(data);
      if (!submission() || submission().assignment_id !== state.session.assignment_id) {
        const first = submissions()[0];
        if (first) {selectSubmission(first.id); await saveNow();}
      }
      const errors = data.errors || [];
      const message = `${data.imported} video${data.imported === 1 ? '' : 's'} loaded${data.skipped ? ` · ${data.skipped} already loaded` : ''}${errors.length ? '. ' + errors.join(' · ') : '.'}`;
      folderStatus(message, !!errors.length); notify(message, !!errors.length);
    } catch (error) {folderStatus(error.message, true); throw error;}
  });
}
async function upload(file, kind) {
  const result = await api('/api/assets', {method: 'POST', headers: {'X-Filename': encodeURIComponent(file.name || `correction.${file.type.includes('mp4') ? 'mp4' : 'webm'}`), 'X-Kind': kind}, body: file});
  assets.set(result.asset.id, result.asset); if (result.asset.warning) notify(result.asset.warning, true); return result.asset;
}
async function importSubmissions(files) {
  await work('Importing your videos…', async () => {
    if (!currentAssignment()) {remember(); const id = uid(); state.assignments.push({id, title: 'My ASL class', instructions: '', target: ''}); state.session.assignment_id = id; dirty();}
    const assignmentId = state.session.assignment_id; let firstId = null, count = 0; const failures = [];
    for (const [index, file] of [...files].entries()) {
      $('busy-label').textContent = `Importing ${index + 1} of ${files.length} · ${file.name}`;
      try {
        const asset = await upload(file, 'submission'); const id = uid();
        remember(); state.submissions.push({id, assignment_id: assignmentId, asset_id: asset.id, name: file.name.replace(/\.[^.]+$/, ''), status: 'Unreviewed', position: 0, feedback: []});
        firstId ||= id; count++; dirty(); await saveNow();
      } catch (error) {failures.push(file.name + ': ' + error.message);}
    }
    if (firstId) selectSubmission(firstId); else render();
    notify(`${count} video${count === 1 ? '' : 's'} imported${failures.length ? '. ' + failures.join(' · ') : ''}`, !!failures.length);
  });
}
function openLibrary(search = true) {
  if (submission() && !hasResponseRange()) return;
  if (!submission() && !$('library-dialog').open) notify('You can organize the shelf before selecting a student.');
  renderLibrary(); openDialog('library-dialog', search ? 'library-search' : null);
  if (!search) requestAnimationFrame(() => $('library-tabs').querySelector('button')?.focus());
}
function renderLibrary() {
  const entries = searchClips(state.library, $('library-search').value, libraryFilter, $('library-category').value);
  document.querySelectorAll('[data-filter]').forEach(node => node.setAttribute('aria-pressed', String(node.dataset.filter === libraryFilter)));
  const list = $('library-results'); list.replaceChildren();
  for (const entry of entries) {
    const card = element('article', 'library-card'); const image = element('img'); image.src = `/media/${entry.asset_id}/thumb`; image.alt = ''; image.loading = 'lazy'; image.onerror = () => {image.style.visibility = 'hidden';};
    const content = element('div', 'library-card-content');
    content.append(element('h3', 'library-card-title', entry.title || 'Waiting for a title'), element('p', 'library-card-description', entry.description || `${entry.category} · ${clock(assets.get(entry.asset_id)?.duration)} · v${entry.version || 1}`));
    const tags = element('div', 'tag-row'); (entry.tags || []).slice(0, 5).forEach(tag => tags.append(element('span', 'tag', tag))); content.append(tags);
    const actions = element('div', 'row'); actions.append(button('Preview', () => previewLibrary(entry.id)), button('Edit', () => editLibrary(entry.id)), button(entry.favorite ? '★' : '☆', () => {remember(); entry.favorite = !entry.favorite; dirty(); renderLibrary();}));
    actions.children[2].setAttribute('aria-label', entry.favorite ? 'Remove favorite' : 'Favorite clip');
    if (submission() && !entry.inbox && !entry.archived) actions.append(button('Add to this section', () => {
      if (attachAsset(entry.asset_id, entry.title, entry.id)) closeDialog($('library-dialog'));
    }, 'small primary'));
    content.append(actions); card.append(image, content); list.append(card);
  }
  if (!entries.length) {
    const empty = element('div', 'library-empty'); empty.append(element('h3', '', libraryFilter === 'inbox' ? 'A place for explanations to organize later.' : 'Your next good explanation belongs here.'), element('p', '', $('library-search').value ? 'No matching clips. Try fewer words, another tag, or record a new explanation.' : 'Import a prerecorded clip, or save a correction after recording it.'));
    empty.append(button('Import a clip', () => {referenceReplace = null; $('reference-import').click();})); list.append(empty);
  }
}
function previewLibrary(id) {const entry = state.library.find(item => item.id === id); if (!entry) return; previewEntry = id; previewAsset(entry.asset_id, entry.title, entry.description, entry.tags); $('clip-edit').hidden = false; $('clip-attach').disabled = !submission() || entry.inbox || entry.archived;}
function previewAsset(assetId, title, description = '', tags = []) {
  previewEntry = state.library.find(item => item.asset_id === assetId)?.id || null;
  $('clip-title').textContent = title || 'Signed feedback'; $('clip-video').src = `/media/${assetId}`; $('clip-video').dataset.asset = assetId;
  $('clip-description').textContent = description; $('clip-tags').replaceChildren(); tags.forEach(tag => $('clip-tags').append(element('span', 'tag', tag)));
  $('clip-edit').hidden = !previewEntry; $('clip-attach').disabled = !submission(); openDialog('clip-dialog', 'clip-attach');
}
function attachAsset(assetId, title, libraryId = null) {
  if (!hasResponseRange()) return false;
  const item = ensureFeedback(); if (!item) return;
  remember(); item.clips.push({id: uid(), asset_id: assetId, title: (title || 'Signed correction').slice(0, 200), library_id: libraryId});
  if (libraryId) {const entry = state.library.find(row => row.id === libraryId); if (entry) entry.used_at = now();}
  touch(); dirty(); render(); showFeedback(); notify('Correction clip attached to this section.');
  return true;
}
function editLibrary(id = null, assetId = null) {
  editEntryId = id; newEntryAsset = assetId; const entry = state.library.find(item => item.id === id);
  $('library-title').value = entry?.title || ''; $('library-tags').value = entry?.tags?.join(', ') || '';
  $('library-description').value = entry?.description || ''; $('library-aliases').value = entry?.aliases?.join(', ') || '';
  $('library-edit-category').value = entry?.category || feedback()?.category || 'General feedback'; $('library-favorite').checked = !!entry?.favorite;
  $('replace-library-video').hidden = !entry; $('archive-library').hidden = !entry; $('archive-library').textContent = entry?.archived ? 'Restore clip' : 'Archive clip';
  $('library-save-add').hidden = !!entry || !assetId || !submission();
  openDialog('library-edit-dialog', 'library-title');
}
async function importReference(file) {
  let asset;
  await work(referenceReplace ? 'Saving a new clip version…' : 'Importing your reference clip…', async () => {
    asset = await upload(file, 'reference');
    if (referenceReplace) {remember(); const entry = state.library.find(item => item.id === referenceReplace); if (entry) {entry.asset_id = asset.id; entry.version = (entry.version || 1) + 1;} dirty(); await saveNow(); notify('New version saved. Previously attached feedback keeps its original video.');}
  });
  if (asset && !referenceReplace) editLibrary(null, asset.id);
  referenceReplace = null; renderLibrary();
}
function stopCamera() {rec.stream?.getTracks().forEach(track => track.stop()); rec.stream = null; $('camera-video').srcObject = null;}
function resetRecording() {
  clearInterval(rec.interval); clearTimeout(rec.timeout);
  if (rec.url) URL.revokeObjectURL(rec.url);
  rec.blob = rec.url = rec.asset = null; rec.elapsed = 0; rec.previewed = false;
  $('recorded-video').pause(); $('recorded-video').removeAttribute('src');
}
async function prepareCamera() {
  stopCamera(); $('record-start').disabled = true; rec.phase = 'camera'; setRecorderView();
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Camera access requires this app to be opened at localhost in a supported browser.');
    rec.stream = await navigator.mediaDevices.getUserMedia({video: {width: {ideal: 1280}, height: {ideal: 720}}, audio: $('microphone').checked});
    if (!$('recorder-dialog').open) {stopCamera(); return;}
    $('camera-video').srcObject = rec.stream; $('record-start').disabled = false; $('record-start').focus();
    $('recorder-message').textContent = 'Check that your face, hands, and signing space are visible. The countdown gives you time to put the controller down.';
    rec.stream.getVideoTracks()[0].addEventListener('ended', () => {if (rec.phase === 'recording') stopRecording(); notify('Camera disconnected. Your review is preserved.', true);});
  } catch (error) {$('recorder-message').textContent = 'Camera unavailable. Check browser permission or use an existing clip; your review is preserved.'; notify(error.message, true);}
}
async function openRecorder() {
  if (!hasResponseRange() || !ensureFeedback()) return;
  $('record-title').value = ''; $('record-tags').value = '';
  resetRecording(); openDialog('recorder-dialog', 'record-start'); await prepareCamera();
}
function setRecorderView() {
  const preview = rec.phase === 'preview', recording = rec.phase === 'recording', counting = rec.phase === 'countdown';
  $('camera-video').hidden = preview; $('recorded-video').hidden = !preview; $('trim-controls').hidden = !preview;
  $('record-details').hidden = !preview;
  $('camera-options').hidden = preview || recording || counting; $('record-start').hidden = preview || recording || counting;
  $('record-stop').hidden = !recording; $('record-retake').hidden = !preview; $('record-use').hidden = !preview;
  $('recording-badge').hidden = !recording; $('countdown-overlay').hidden = !counting;
  $('record-cancel').textContent = counting ? 'Cancel countdown' : recording ? 'Stop and preview' : 'Cancel';
  $('record-start').textContent = `Record${state.session.countdown ? ' · ' + state.session.countdown + ' second countdown' : ''}`;
}
function startCountdown() {
  if (!rec.stream || rec.phase !== 'camera') return;
  let remaining = Number(state.session.countdown ?? 3); rec.phase = 'countdown'; setRecorderView();
  const tick = () => {if (remaining <= 0) {clearInterval(rec.interval); startRecording();} else {$('countdown-overlay').textContent = remaining--;}};
  tick(); if (rec.phase === 'countdown') rec.interval = setInterval(tick, 1000);
}
function startRecording() {
  try {
    const mime = ['video/mp4', 'video/webm;codecs=vp8,opus', 'video/webm'].find(type => MediaRecorder.isTypeSupported(type));
    rec.media = new MediaRecorder(rec.stream, mime ? {mimeType: mime} : undefined);
    const chunks = []; rec.phase = 'recording'; rec.started = performance.now();
    rec.media.ondataavailable = event => {if (event.data.size) chunks.push(event.data);};
    rec.media.onstop = () => {
      clearInterval(rec.interval); rec.elapsed = (performance.now() - rec.started) / 1000;
      rec.blob = new Blob(chunks, {type: rec.media.mimeType || 'video/webm'}); rec.url = URL.createObjectURL(rec.blob);
      rec.phase = 'preview'; stopCamera(); $('recorded-video').src = rec.url;
      $('trim-start').max = $('trim-end').max = rec.elapsed; $('trim-start').value = 0; $('trim-end').value = rec.elapsed;
      setRecorderView(); updateTrim(); $('play-trim').focus();
      $('recorder-message').textContent = 'Starting your preview… You can trim the beginning or end before using this clip.';
      $('recorded-video').play().catch(() => {
        if (rec.phase === 'preview' && !rec.previewed) $('recorder-message').textContent = 'Select “Preview selected trim” to watch your recording and enable “Use this clip”.';
      });
    };
    rec.media.start(1000); setRecorderView(); $('record-stop').focus();
    rec.interval = setInterval(() => {$('recording-time').textContent = clock((performance.now() - rec.started) / 1000);}, 200);
  } catch (error) {rec.phase = 'camera'; setRecorderView(); notify('Recording could not start: ' + error.message, true);}
}
function stopRecording() {if (rec.phase === 'recording' && rec.media?.state !== 'inactive') rec.media.stop();}
function cancelRecorder() {
  if (rec.phase === 'recording') {stopRecording(); return;}
  if (rec.phase === 'countdown') {clearInterval(rec.interval); rec.phase = 'camera'; setRecorderView(); return;}
  if (rec.blob && !confirm('Discard this unaccepted take? Your existing feedback stays intact.')) return;
  resetRecording(); stopCamera(); rec.phase = 'idle'; closeDialog($('recorder-dialog'));
}
function updateTrim() {
  $('trim-start-label').value = `${Number($('trim-start').value).toFixed(2)} s`; $('trim-end-label').value = `${Number($('trim-end').value).toFixed(2)} s`;
  $('record-use').disabled = !rec.previewed || Number($('trim-end').value) <= Number($('trim-start').value);
}
async function useRecording() {
  if (!rec.blob || rec.phase !== 'preview') return;
  const tags = [...new Map($('record-tags').value.split(',').map(tag => tag.trim()).filter(Boolean).map(tag => [tag.toLowerCase(), tag])).values()];
  if (tags.length > 100 || tags.some(tag => tag.length > 200)) {notify('Use up to 100 tags, each 200 characters or fewer.', true); return;}
  const title = $('record-title').value.trim() || (tags.length ? tags.join(', ').slice(0, 200) : 'Signed correction');
  let libraryId = null;
  let result;
  await work('Saving your signed correction…', async () => {
    const extension = rec.blob.type.includes('mp4') ? 'mp4' : 'webm';
    rec.asset ||= await upload(new File([rec.blob], `Correction-${Date.now()}.${extension}`, {type: rec.blob.type}), 'correction');
    const start = Number($('trim-start').value), end = Math.min(Number($('trim-end').value), rec.asset.duration || rec.elapsed);
    result = rec.asset;
    if (start > .04 || end < (rec.asset.duration || rec.elapsed) - .15) {
      const response = await post('/api/trim', {asset_id: rec.asset.id, start, end}); result = response.asset; assets.set(result.id, result);
    }
    attachAsset(result.id, title);
    if (tags.length) {
      libraryId = uid();
      state.library.push({id: libraryId, asset_id: result.id, title, tags, description: '', aliases: [], category: feedback()?.category || 'General feedback', favorite: false, archived: false, inbox: false, version: 1, used_at: now()});
      feedback().clips.at(-1).library_id = libraryId;
      dirty();
    }
    await saveNow();
  });
  if (result && feedback()?.clips.some(clip => clip.asset_id === result.id)) {
    lastAcceptedAsset = result.id; lastAcceptedLibraryId = libraryId;
    $('accepted-message').textContent = libraryId ? 'Saved to your clip shelf. Find this recording again by searching its tags.' : 'Keep going, or save this explanation for another day.';
    $('accepted-inbox').hidden = !!libraryId; $('accepted-library').textContent = libraryId ? 'Edit title and tags' : 'Save to library';
    resetRecording(); stopCamera(); rec.phase = 'idle'; closeDialog($('recorder-dialog')); openDialog('record-accepted-dialog');
  }
}
async function markReady() {
  if (!submission()) return;
  if (!isFinished(submission())) {notify('Add a note or clip to each feedback item, or remove empty items first.', true); return;}
  await work('Saving your completed review…', async () => {
    await saveNow(); remember(); const item = submission(), previous = item.status; item.status = 'Ready'; dirty();
    try {await saveNow();} catch (error) {item.status = previous; throw error;}
    render(); notify('Review ready. You can preview or export the student feedback.');
  });
}
async function exportFeedback() {
  if (!submission()) return;
  capturePreviewLayout();
  await work('Rendering the combined feedback video…', async () => {
    await saveNow(); const result = await post('/api/export', {submission_id: submission().id});
    state = result.state; revision = result.revision; savedCount = editCount; render();
    const link = document.createElement('a'); link.href = result.url; link.download = result.filename; document.body.append(link); link.click(); link.remove();
    const drafts = submission().feedback.filter(item => !item.note.trim() && !item.clips.length).length;
    const message = `${result.filename} exported. Saved in ${result.saved_directory || result.saved_path || 'the output folder'}.${drafts ? ' Empty drafts remain saved for later.' : ''}`;
    $('preview-export-help').textContent = message;
    notify(message);
  });
}
async function previewStudent() {
  if (!submission()) return;
  try {
    await saveNow(); previewSubmissionId = submission().id;
    $('preview-export').disabled = false;
    $('preview-export-help').textContent = 'Position and resize the teacher videos before exporting. Export renders an MP4 using your saved layout. Original audio is kept; teacher audio matches the muted preview. Empty draft sections are left out and remain saved for later.';
    $('student-preview-frame').src = `/preview/${previewSubmissionId}`; openDialog('student-view-dialog');
  } catch (error) {notify(error.message, true);}
}
function capturePreviewLayout() {
  if (!$('student-view-dialog').open || previewSubmissionId !== submission()?.id) return;
  const layouts = $('student-preview-frame').contentWindow?.getTeacherLayouts?.();
  if (!Array.isArray(layouts)) return;
  const changes = [];
  for (const layout of layouts) {
    const item = submission().feedback.find(item => item.id === layout.feedback_id);
    const clip = item?.clips.find((clip, index) => (clip.id || String(index)) === layout.clip_id);
    const overlay = layout.overlay;
    if (!clip || !overlay || ![overlay.x, overlay.y, overlay.size].every(Number.isFinite) || overlay.x < 0 || overlay.x > 1 || overlay.y < 0 || overlay.y > 1 || overlay.size < .1 || overlay.size > .8) continue;
    if (JSON.stringify(clip.overlay) !== JSON.stringify(overlay)) changes.push({clip, overlay});
  }
  if (changes.length) {remember(); changes.forEach(({clip, overlay}) => {clip.overlay = {...overlay};}); dirty();}
}
window.addEventListener('message', event => {
  if (event.origin === location.origin && event.source === $('student-preview-frame').contentWindow && event.data?.type === 'teacher-layout-changed') capturePreviewLayout();
});
bindClick('preview-export', async () => {
  capturePreviewLayout();
  await exportFeedback();
});
function renderBindings() {
  $('pad-labels').value = state.session.pad_labels || 'positions'; $('countdown-setting').value = String(state.session.countdown ?? 3);
  $('pad-bindings').replaceChildren();
  for (const [key, label] of Object.entries(padNames)) {
    const row = element('div', 'binding-row'); const index = state.session.gamepad?.[key] ?? DEFAULT_PAD[key];
    row.append(element('span', '', label), button(bindCapture === key ? 'Press controller button…' : `Button ${index} · remap`, () => {bindCapture = key; renderBindings(); notify('Press the controller button to use for ' + label.toLowerCase());})); $('pad-bindings').append(row);
  }
  $('shortcut-bindings').replaceChildren();
  for (const [key, defaultValue] of Object.entries(DEFAULT_KEYS)) {
    const row = element('label', 'binding-row', key.replace(/[A-Z]/g, letter => ' ' + letter.toLowerCase()));
    const input = element('input'); input.maxLength = 1; input.value = state.session.shortcuts?.[key] || defaultValue; input.setAttribute('aria-label', `Shortcut for ${key}`);
    input.addEventListener('change', () => {
      const value = input.value.toLowerCase(); const others = {...DEFAULT_KEYS, ...state.session.shortcuts};
      if (!/^[a-z]$/.test(value) || Object.entries(others).some(([name, shortcut]) => name !== key && shortcut === value)) {notify('Choose a unique letter shortcut.', true); input.value = others[key]; return;}
      state.session.shortcuts ||= {}; state.session.shortcuts[key] = value; dirty(); applyShortcutLabels(); updateHint();
    }); row.append(input); $('shortcut-bindings').append(row);
  }
}
function openControls() {renderBindings(); openDialog('controller-dialog');}
function padDispatch(command, argument) {
  if (busy || !state) return;
  if (command === 'back') {
    if (currentDialog() === $('recorder-dialog')) cancelRecorder(); else if (currentDialog()) closeDialog(); else hideFeedback(); return;
  }
  if (command === 'menu') {if (['recording', 'countdown'].includes(rec.phase)) return notify('Finish recording before opening the menu.'); openDialog('menu-dialog'); return;}
  const modal = currentDialog();
  if (command === 'confirm') {
    if (modal === $('recorder-dialog')) {
      if (rec.phase === 'recording') stopRecording(); else if (rec.phase === 'countdown') return;
      else if (document.activeElement?.tagName === 'BUTTON' && modal.contains(document.activeElement)) document.activeElement.click();
      return;
    }
    if (modal) {const active = document.activeElement; if (active?.tagName === 'BUTTON' && modal.contains(active)) active.click(); else modal.querySelector('button:not([disabled])')?.focus();}
    else if (padFocused && document.activeElement?.tagName === 'BUTTON' && document.activeElement.getClientRects().length) {document.activeElement.click(); padFocused = false;}
    else playPause(); return;
  }
  if (command === 'navigate') {navigateController(argument); return;}
  if (modal) return;
  if (command === 'feedback') {addFeedback(); showFeedback(); $('editor-record').focus();}
  if (command === 'library') openLibrary(false);
  if (command === 'markIn') mark('in');
  if (command === 'markOut') mark('out');
  if (command === 'seek') seek(position() + argument);
}
function navigateController({vertical, horizontal}) {
  const modal = currentDialog();
  if (!modal && horizontal) {seek(position() + horizontal * .1); return;}
  const scope = modal || document.querySelector('.workspace');
  const active = document.activeElement;
  if (modal && horizontal && active?.matches('input[type=range]')) {const step = Number(active.step) || .1; active.value = Math.max(Number(active.min), Math.min(Number(active.max), Number(active.value) + horizontal * step)); active.dispatchEvent(new Event('input', {bubbles: true})); return;}
  if (modal && horizontal && active?.tagName === 'SELECT') {active.selectedIndex = Math.max(0, Math.min(active.options.length - 1, active.selectedIndex + horizontal)); active.dispatchEvent(new Event('change', {bubbles: true})); return;}
  const targets = [...scope.querySelectorAll('button:not([disabled]), input[type=range], select')].filter(node => node.getClientRects().length && !node.closest('[hidden]'));
  if (!targets.length) return; const index = targets.indexOf(active); const direction = vertical || horizontal || 1;
  targets[(index + direction + targets.length) % targets.length].focus();
  padFocused = true;
}
function bindClick(id, callback) {$(id).addEventListener('click', callback);}
function closeMenuThen(callback) {return () => {closeDialog($('menu-dialog')); callback();};}

async function boot() {
  try {
    const data = await api('/api/state'); state = data.state; revision = data.revision; capabilities = data.capabilities; updateFolderPaths(data);
    assets = new Map(data.assets.map(asset => [asset.id, asset]));
    setOptions($('category'), data.categories); setOptions($('library-edit-category'), data.categories); setOptions($('library-category'), data.categories, true); setOptions($('purpose'), data.purposes);
    state.session.gamepad ||= {}; state.session.shortcuts ||= {};
    if (!currentAssignment()) state.session.assignment_id = state.assignments[0]?.id || null;
    if (!submission()) state.session.submission_id = submissions()[0]?.id || null;
    render(); $('save-state').textContent = 'Saved locally';
    // Optional standard controller support. Actual hardware is validated by the instructor.
    new GamepadInput({dispatch: padDispatch, bindings: () => state.session.gamepad, modal: () => !!currentDialog() || !$('break-overlay').hidden, capture: fresh => {
      if (!bindCapture) return false; const index = fresh.findIndex(Boolean);
      if (index >= 0) {const prior = state.session.gamepad[bindCapture] ?? DEFAULT_PAD[bindCapture]; const occupied = Object.keys(DEFAULT_PAD).find(key => key !== bindCapture && (state.session.gamepad[key] ?? DEFAULT_PAD[key]) === index); if (occupied) state.session.gamepad[occupied] = prior; state.session.gamepad[bindCapture] = index; bindCapture = null; dirty(); renderBindings(); notify('Controller mapping saved.');} return true;
    }, status: (pad, disconnected) => {
      detectedPad = pad; $('controller-status').textContent = pad ? 'Controller connected' : 'Controller setup';
      $('pad-detail').textContent = pad ? `${pad.id} · ${pad.mapping || 'Device-specific mapping'} · last input shown below` : 'Connect your controller, then press a button with this app focused.';
      if (disconnected) {video.pause(); notify('Controller disconnected. Your place is saved; keyboard controls remain available.', true);} updateHint();
    }});
  } catch (error) {$('save-state').textContent = 'Connection failed'; notify(error.message + ' Start app.py and reload this page.', true);}
}

dialogs.forEach(dialog => {dialog.querySelectorAll('[data-close]').forEach(node => node.addEventListener('click', () => closeDialog(dialog))); dialog.addEventListener('close', updateHint); dialog.addEventListener('cancel', event => {if (busy) {event.preventDefault(); return;} if (dialog === $('recorder-dialog')) {event.preventDefault(); cancelRecorder();}});});
bindClick('play', playPause); bindClick('back', () => stepVideo(-.1)); bindClick('forward', () => stepVideo(.1));
$('seek').addEventListener('input', event => seek(Number(event.target.value))); $('speed').addEventListener('change', event => {video.playbackRate = Number(event.target.value);});
video.addEventListener('loadedmetadata', () => {video.currentTime = Math.min(submission()?.position || 0, activeDuration()); if (state.session.marked_in !== undefined) {markedIn = state.session.marked_in; markedOut = state.session.marked_out;} updateTransport();});
video.addEventListener('play', updateTransport); video.addEventListener('pause', () => {updateTransport(); if (submission() && selectedAsset === submission().asset_id && video.readyState >= 2) {submission().position = position(); dirty();}});
video.addEventListener('timeupdate', () => {
  const item = feedback(); if (looping && item && item.end > item.start && video.currentTime >= item.end) video.currentTime = item.start;
  updateTransport(); if (submission() && selectedAsset === submission().asset_id && video.readyState >= 2 && Date.now() - lastPositionSave > 5000) {submission().position = position(); lastPositionSave = Date.now(); dirty();}
});
video.addEventListener('error', () => {if (selectedAsset) notify('This video could not play. Its original is preserved. Check the codec or import it again with FFmpeg available.', true);});
bindClick('loop', () => {if (!feedback() || feedback().end <= feedback().start) return notify('Select a marked range before looping.'); looping = !looping; if (looping) seek(feedback().start); updateTransport();});
bindClick('fullscreen', () => {if (document.fullscreenElement) document.exitFullscreen(); else $('video-shell').requestFullscreen().catch(error => notify(error.message, true));});
bindClick('track-motion', startTracking); bindClick('view-tracking', () => viewTracking(false)); bindClick('view-points', () => viewTracking(true));
$('tracking-video').addEventListener('error', () => {if ($('tracking-dialog').open && $('tracking-video').getAttribute('src')) notify('The tracking video could not play.', true);});
bindClick('mark-in', () => mark('in')); bindClick('mark-out', () => mark('out')); bindClick('add-feedback', addFeedback);
bindClick('previous-student', () => nextStudent(-1)); bindClick('next-student', () => nextStudent(1));
bindClick('rename-student', () => {const name = prompt('Student or submission label', submission()?.name); if (name?.trim()) {remember(); submission().name = name.trim().slice(0, 200); touch(); dirty(); render();}});
bindClick('new-assignment', () => newAssignment()); bindClick('edit-assignment', () => newAssignment(true));
$('assignment').addEventListener('change', event => {state.session.assignment_id = event.target.value; const item = submissions()[0]; state.session.submission_id = null; if (item) selectSubmission(item.id); else {selectedAsset = null; render(); dirty();}});
$('assignment-form').addEventListener('submit', event => {
  event.preventDefault(); remember(); const values = {title: $('assignment-title').value.trim(), instructions: $('instructions').value, target: $('target').value}; if (!values.title) return;
  if (editAssignmentId) Object.assign(state.assignments.find(item => item.id === editAssignmentId), values);
  else {const id = uid(); state.assignments.push({id, ...values}); state.session.assignment_id = id; state.session.submission_id = state.session.feedback_id = null;}
  closeDialog($('assignment-dialog')); dirty(); render();
});
for (const id of ['import', 'empty-import']) bindClick(id, () => $('video-import').click());
bindClick('video-folders', openVideoFolders);
bindClick('browse-source-folder', () => browseSourceFolder($('source-folder-path').value.trim()));
bindClick('folder-up', () => {if (browsedFolder?.parent !== null && browsedFolder?.parent !== undefined) browseSourceFolder(browsedFolder.parent);});
bindClick('folder-root', () => {if (browsedFolder?.root) browseSourceFolder(browsedFolder.root);});
$('source-folder-path').addEventListener('input', () => {renderFolderSettings(); $('folder-candidate-output').textContent = ''; folderStatus('Save this path to select it, or browse to check its folders.');});
$('source-folder-form').addEventListener('submit', saveSourceFolder);
bindClick('load-source-folder', importSourceFolder);
$('video-import').addEventListener('change', event => {if (event.target.files.length) importSubmissions(event.target.files); event.target.value = '';});
bindClick('feedback-toggle', () => {$('feedback-panel').hidden ? showFeedback() : hideFeedback();}); bindClick('close-feedback', hideFeedback);
for (const [id, key] of [['purpose', 'purpose'], ['category', 'category'], ['feedback-label', 'label'], ['feedback-note', 'note'], ['private-note', 'private_note']]) {
  $(id).addEventListener('focus', () => {if (state) remember();});
  $(id).addEventListener('input', event => {if (!feedback()) return; feedback()[key] = event.target.value; touch(); dirty(); renderQueue(); renderSections(); renderPlayer();});
}
for (const id of ['feedback-start', 'feedback-end']) $(id).addEventListener('change', () => {if (!feedback()) return; const start = Number($('feedback-start').value), end = Number($('feedback-end').value); if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start || end > activeDuration()) {notify('Choose a range within the student video.', true); renderEditor(); return;} remember(); Object.assign(feedback(), {start, end}); touch(); dirty(); renderSections(); updateTransport();});
bindClick('remove-feedback', () => {if (!feedback() || !confirm('Remove this feedback item? Library clips stay available.')) return; remember(); submission().feedback = submission().feedback.filter(item => item.id !== feedback().id); state.session.feedback_id = submission().feedback[0]?.id || null; touch(); dirty(); render();});
for (const id of ['record', 'editor-record']) bindClick(id, openRecorder);
for (const id of ['library', 'editor-library']) bindClick(id, () => openLibrary());
$('library-search').addEventListener('input', renderLibrary); $('library-category').addEventListener('change', renderLibrary);
document.querySelectorAll('[data-filter]').forEach(node => node.addEventListener('click', () => {libraryFilter = node.dataset.filter; renderLibrary();}));
bindClick('library-import', () => {referenceReplace = null; $('reference-import').click();});
$('reference-import').addEventListener('change', event => {if (event.target.files[0]) importReference(event.target.files[0]); event.target.value = '';});
bindClick('clip-attach', () => {if (attachAsset($('clip-video').dataset.asset, $('clip-title').textContent, previewEntry)) {closeDialog($('clip-dialog')); closeDialog($('library-dialog'));}});
bindClick('clip-edit', () => editLibrary(previewEntry));
$('library-form').addEventListener('submit', event => {
  event.preventDefault(); const title = $('library-title').value.trim(); if (!title) return;
  remember(); const values = {title, tags: $('library-tags').value.split(',').map(value => value.trim()).filter(Boolean), aliases: $('library-aliases').value.split(',').map(value => value.trim()).filter(Boolean), description: $('library-description').value, category: $('library-edit-category').value, favorite: $('library-favorite').checked, inbox: false};
  let entry;
  if (editEntryId) {entry = state.library.find(item => item.id === editEntryId); Object.assign(entry, values);}
  else if (newEntryAsset) {entry = {id: uid(), asset_id: newEntryAsset, ...values, archived: false, version: 1, used_at: 0}; state.library.push(entry);}
  dirty(); closeDialog($('library-edit-dialog')); renderLibrary(); notify('Clip details saved to the shelf.');
  if (event.submitter?.id === 'library-save-add' && entry && attachAsset(entry.asset_id, entry.title, entry.id)) closeDialog($('library-dialog'));
});
bindClick('archive-library', () => {const entry = state.library.find(item => item.id === editEntryId); if (!entry) return; remember(); entry.archived = !entry.archived; dirty(); closeDialog($('library-edit-dialog')); closeDialog($('clip-dialog')); renderLibrary(); notify(entry.archived ? 'Clip archived. Existing student feedback remains playable.' : 'Clip restored.');});
bindClick('replace-library-video', () => {referenceReplace = editEntryId; $('reference-import').click();});
bindClick('record-start', startCountdown); bindClick('record-stop', stopRecording); bindClick('record-cancel', cancelRecorder); bindClick('recorder-close', cancelRecorder); bindClick('record-use', useRecording);
bindClick('record-retake', () => {resetRecording(); prepareCamera();}); $('microphone').addEventListener('change', prepareCamera);
$('mirror-preview').addEventListener('change', event => {$('camera-video').style.transform = event.target.checked ? 'scaleX(-1)' : '';});
$('trim-start').addEventListener('input', () => {updateTrim(); $('recorded-video').currentTime = Number($('trim-start').value);}); $('trim-end').addEventListener('input', updateTrim);
bindClick('play-trim', () => {$('recorded-video').currentTime = Number($('trim-start').value); $('recorded-video').play().catch(error => notify(error.message, true));});
$('recorded-video').addEventListener('timeupdate', () => {if ($('recorded-video').currentTime >= Number($('trim-end').value)) $('recorded-video').pause();});
$('recorded-video').addEventListener('playing', () => {
  if (rec.phase !== 'preview') return;
  rec.previewed = true; updateTrim();
  $('recorder-message').textContent = 'Your correction is ready. Choose “Use this clip” to attach it, or adjust the trim and preview again.';
});
$('recorded-video').addEventListener('loadedmetadata', () => {if (Number.isFinite($('recorded-video').duration)) {$('trim-start').max = $('trim-end').max = $('recorded-video').duration; $('trim-end').value = $('recorded-video').duration; updateTrim();}});
bindClick('accepted-inbox', () => {if (!lastAcceptedAsset) return; remember(); state.library.push({id: uid(), asset_id: lastAcceptedAsset, title: '', description: '', tags: [], aliases: [], category: feedback()?.category || 'General feedback', favorite: false, archived: false, inbox: true, version: 1, used_at: 0}); dirty(); closeDialog($('record-accepted-dialog')); notify('Saved to the library inbox. Add a title and tags whenever you’re ready.');});
bindClick('accepted-library', () => {closeDialog($('record-accepted-dialog')); editLibrary(lastAcceptedLibraryId, lastAcceptedAsset);});
bindClick('ready', markReady); bindClick('export', exportFeedback); bindClick('student-preview', previewStudent);
bindClick('mode', () => {state.session.sofa = !state.session.sofa; dirty(); applyPreferences();});
bindClick('menu', () => openDialog('menu-dialog')); bindClick('controller-status', openControls);
bindClick('menu-video-folders', closeMenuThen(openVideoFolders));
bindClick('menu-queue', closeMenuThen(() => {
  $('queue-dialog-list').replaceChildren();
  for (const item of submissions()) $('queue-dialog-list').append(button(item.name + ' · ' + item.status, () => {selectSubmission(item.id); closeDialog($('queue-dialog'));}, 'submission-card'));
  openDialog('queue-dialog');
}));
bindClick('menu-previous', closeMenuThen(() => nextStudent(-1))); bindClick('menu-next', closeMenuThen(() => nextStudent(1)));
bindClick('menu-save', closeMenuThen(() => saveNow().then(() => notify('All review changes saved.')).catch(error => notify(error.message, true))));
bindClick('menu-new', closeMenuThen(() => newAssignment())); bindClick('menu-import', closeMenuThen(() => $('video-import').click()));
bindClick('menu-loop', closeMenuThen(() => $('loop').click())); bindClick('menu-slow', closeMenuThen(() => {$('speed').selectedIndex = ($('speed').selectedIndex + 1) % 3; $('speed').dispatchEvent(new Event('change'));}));
bindClick('menu-undo', closeMenuThen(undo)); bindClick('menu-scale', closeMenuThen(() => {state.session.scale = state.session.scale >= 1.5 ? 1 : +(state.session.scale + .1).toFixed(1); dirty(); applyPreferences();}));
bindClick('menu-sofa', closeMenuThen(() => $('mode').click())); bindClick('menu-controller', closeMenuThen(openControls)); bindClick('menu-ready', closeMenuThen(markReady));
bindClick('menu-break', closeMenuThen(async () => {try {await saveNow(); video.pause(); $('break-overlay').hidden = false; $('resume').focus();} catch (error) {notify(error.message, true);}}));
bindClick('resume', () => {$('break-overlay').hidden = true; $('play').focus();});
$('pad-labels').addEventListener('change', event => {state.session.pad_labels = event.target.value; dirty(); updateHint();});
$('countdown-setting').addEventListener('change', event => {state.session.countdown = Number(event.target.value); dirty();});
bindClick('reset-pad', () => {state.session.gamepad = {}; state.session.shortcuts = {}; bindCapture = null; dirty(); renderBindings();});
document.addEventListener('keydown', event => {
  if (busy || !state || (event.target.closest('input, textarea, select, [contenteditable=true]') && event.target.id !== 'seek')) return;
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {event.preventDefault(); undo(); return;}
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  const modal = currentDialog(); if (modal) {
    if (modal === $('student-view-dialog') && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
      const delta = (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 1 : .1);
      const step = $('student-preview-frame').contentWindow?.stepOriginal;
      if (step) {event.preventDefault(); step(delta);}
      return;
    }
    if (event.key.startsWith('Arrow')) {event.preventDefault(); navigateController({vertical: event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0, horizontal: event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0});}
    if (event.key === 'Escape' && modal === $('recorder-dialog')) {event.preventDefault(); cancelRecorder();} return;
  }
  if (event.key === ' ' && event.target.closest('button')) return;
  const keys = {...DEFAULT_KEYS, ...state.session.shortcuts}, key = event.key.toLowerCase();
  const handlers = {'[': () => nextStudent(-1), ']': () => nextStudent(1), ' ': playPause, arrowleft: () => stepVideo(-(event.shiftKey ? 1 : .1)), arrowright: () => stepVideo(event.shiftKey ? 1 : .1), [keys.markIn]: () => mark('in'), [keys.markOut]: () => mark('out'), [keys.feedback]: addFeedback, [keys.record]: openRecorder, [keys.library]: openLibrary, [keys.previous]: () => nextFeedback(-1), [keys.next]: () => nextFeedback(1), [keys.menu]: () => openDialog('menu-dialog'), [keys.browseVideos]: openVideoFolders};
  if (handlers[key]) {event.preventDefault(); if (!event.repeat || ['arrowleft', 'arrowright'].includes(key)) handlers[key]();}
});
window.addEventListener('blur', () => {video.pause();});
window.addEventListener('resize', () => requestAnimationFrame(fitSofa));
document.addEventListener('fullscreenchange', () => requestAnimationFrame(fitSofa));
document.addEventListener('visibilitychange', () => {if (document.hidden) video.pause();});
window.addEventListener('beforeunload', event => {if (savedCount < editCount || rec.blob || ['recording', 'countdown'].includes(rec.phase)) {event.preventDefault(); event.returnValue = '';}});
boot();
