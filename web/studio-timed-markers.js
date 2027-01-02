import {clock} from './core.js';
// Shared timed-marker rendering and playback controller over canonical Annotation records.
// Converts timestampMs to player seconds only at the player boundary.
import {requestMediaPlayerPlay} from './media-session.js';
import {commentDisplayText, convertMsToSeconds} from '../shared/classes-data/studio-records.js';

const startSeconds = entry => convertMsToSeconds(entry?.timestampMs ?? 0);
const endSeconds = entry => entry?.endTimestampMs != null ? convertMsToSeconds(entry.endTimestampMs) : startSeconds(entry);

function buildTimedMarker(doc, entry, {selectedId, unsavedIds, getQuizCorrectness, onSelect}) {
  const marker = doc.createElement('button');
  marker.type = 'button';
  marker.dataset.feedbackId = String(entry.id);
  const start = startSeconds(entry);
  const end = endSeconds(entry);
  const label = clock(start) + (end > start ? '–' + clock(end) : '');
  const state = unsavedIds.has(entry.id) ? 'Unsaved' : entry.status === 'draft' ? 'Draft' : '';
  const correctness = typeof getQuizCorrectness === 'function' ? getQuizCorrectness(entry.id) : null;
  let correctnessText = '';
  if (correctness && typeof correctness.isCorrect === 'boolean') {
    correctnessText = correctness.isCorrect ? 'Correct' : 'Incorrect';
    marker.dataset.quizCorrectness = correctness.isCorrect ? 'correct' : 'incorrect';
    marker.classList.add(correctness.isCorrect ? 'is-quiz-correct' : 'is-quiz-incorrect');
  }
  const note = commentDisplayText(entry) || entry.label || '';
  const suffix = [state, correctnessText].filter(Boolean).join(' · ');
  marker.textContent = label + (suffix ? ' · ' + suffix : '');
  marker.title = label + (suffix ? ' · ' + suffix : '') + (note ? ' · ' + note : '');
  marker.setAttribute('aria-pressed', String(selectedId === entry.id));
  marker.onclick = () => onSelect?.(entry);
  return marker;
}

export function renderTimedMarkers(list, entries, {selectedId = null, unsavedIds = new Set(), getQuizCorrectness = null, onSelect} = {}) {
  if (!list) return;
  const focused = list.ownerDocument?.activeElement?.dataset?.feedbackId;
  list.replaceChildren();
  for (const entry of [...entries].sort((a, b) => (a.timestampMs || 0) - (b.timestampMs || 0))) {
    list.append(buildTimedMarker(list.ownerDocument, entry, {selectedId, unsavedIds, getQuizCorrectness, onSelect}));
  }
  list.hidden = !entries.length;
  if (focused) [...list.children].find(button => button.dataset.feedbackId === focused)?.focus({preventScroll: true});
}

export function createTimedMarkerPlayback({
  player,
  markerList = null,
  getEntries = () => [],
  getPublishedEntries = null,
  isActive = () => true,
  isBusy = () => false,
  getSelectedId = () => null,
  getUnsavedIds = () => new Set(),
  onMarkerSelect = null,
  onHit = null,
  onSeekAway = null,
  onStateChange = null,
  signal = null
}) {
  let lastTime = Number(player?.currentTime) || 0;
  let pausedAt = null;
  let destroyed = false;

  const opts = signal ? {signal} : undefined;
  const entryList = () => getEntries() || [];
  const playableEntries = () => (getPublishedEntries ? getPublishedEntries() : entryList());

  function syncPausedMarker() {
    if (!markerList || !isActive()) return;
    const active = Boolean(
      player.paused &&
      pausedAt &&
      playableEntries().some(e => e.id === pausedAt && Math.abs(startSeconds(e) - player.currentTime) < 0.015)
    );
    for (const marker of markerList.children) {
      const paused = Boolean(active && marker.dataset.feedbackId === String(pausedAt));
      marker.classList.toggle('is-playback-feedback', paused);
      if (paused) marker.setAttribute('aria-current', 'true');
      else marker.removeAttribute('aria-current');
    }
  }

  function renderMarkers() {
    if (!markerList || !isActive()) return;
    renderTimedMarkers(markerList, entryList(), {
      selectedId: getSelectedId(),
      unsavedIds: getUnsavedIds(),
      onSelect: entry => {
        pausedAt = null;
        onMarkerSelect?.(entry);
      }
    });
    syncPausedMarker();
  }

  function seekTo(requestedSeconds) {
    const requested = Number(requestedSeconds) || 0;
    pausedAt = null;
    player.currentTime = requested;
    lastTime = requested;
    syncPausedMarker();
    return requested;
  }

  function onTimeUpdate() {
    if (destroyed) return;
    const now = Number(player.currentTime) || 0;
    if (!isActive() || isBusy() || player.paused || player.seeking) {
      lastTime = now;
      return;
    }
    const hit = [...playableEntries()]
      .sort((a, b) => (a.timestampMs || 0) - (b.timestampMs || 0))
      .find(e => {
        const s = startSeconds(e);
        return e.id !== pausedAt && s > lastTime + 0.0001 && s <= now + 0.06;
      });
    if (!hit) {
      lastTime = now;
      return;
    }
    player.pause();
    pausedAt = hit.id;
    lastTime = startSeconds(hit);
    const accepted = onHit?.(hit);
    if (accepted === false) {
      pausedAt = null;
      lastTime = Number(player.currentTime) || 0;
    }
    syncPausedMarker();
  }

  function onSeeking() {
    if (destroyed) return;
    const hitEntry = pausedAt ? playableEntries().find(e => e.id === pausedAt) : null;
    if (hitEntry && Math.abs(startSeconds(hitEntry) - player.currentTime) < 0.015) {
      return;
    }
    pausedAt = null;
    lastTime = Number(player.currentTime) || 0;
    onSeekAway?.();
    syncPausedMarker();
  }

  function onPlay() {
    if (destroyed) return;
    syncPausedMarker();
  }

  function onPause() {
    if (destroyed) return;
    onStateChange?.();
    syncPausedMarker();
  }

  player.addEventListener('timeupdate', onTimeUpdate, opts);
  player.addEventListener('seeking', onSeeking, opts);
  player.addEventListener('play', onPlay, opts);
  player.addEventListener('pause', onPause, opts);

  return {
    renderMarkers,
    syncPausedMarker,
    seekTo,
    clearPaused() { pausedAt = null; },
    syncTime(seconds = Number(player.currentTime) || 0) { lastTime = seconds; },
    reset(seconds = 0) { pausedAt = null; lastTime = seconds; },
    async resume() {
      pausedAt = null;
      lastTime = Number(player.currentTime) || 0;
      await (requestMediaPlayerPlay(player) || player.play());
      return true;
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      player.removeEventListener('timeupdate', onTimeUpdate);
      player.removeEventListener('seeking', onSeeking);
      player.removeEventListener('play', onPlay);
      player.removeEventListener('pause', onPause);
    }
  };
}
