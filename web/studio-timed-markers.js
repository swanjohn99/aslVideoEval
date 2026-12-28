import {clock} from './core.js';
import {requestMediaPlayerPlay} from './media-session.js';
import {clampQuizSeek} from './quiz-core.js';

// Shared by teacher evaluation, teacher quiz authoring, and read-only timelines.
export function renderTimedMarkers(list, entries, {selectedId = null, unsavedIds = new Set(), onSelect} = {}) {
  if (!list) return;
  const focused = list.ownerDocument?.activeElement?.dataset?.feedbackId;
  list.replaceChildren();
  for (const entry of [...entries].sort((a, b) => a.start - b.start)) {
    const marker = list.ownerDocument.createElement('button');
    marker.type = 'button';
    marker.dataset.feedbackId = String(entry.id);
    const label = clock(entry.start) + (entry.end > entry.start ? '–' + clock(entry.end) : '');
    const state = unsavedIds.has(entry.id) ? 'Unsaved' : entry.status === 'draft' ? 'Draft' : '';
    marker.textContent = label + (state ? ' · ' + state : '');
    marker.title = label + (state ? ' · ' + state : '') + (entry.note ? ' · ' + entry.note : '');
    marker.setAttribute('aria-pressed', String(selectedId === entry.id));
    marker.onclick = () => onSelect?.(entry);
    list.append(marker);
  }
  list.hidden = !entries.length;
  if (focused) [...list.children].find(button => button.dataset.feedbackId === focused)?.focus({preventScroll: true});
}

// Shared timed-marker playback controller for teacher feedback, teacher quiz authoring,
// and student answer-gated quiz playback.
export function createTimedMarkerPlayback({
  player,
  markerList = null,
  getEntries = () => [],
  getPublishedEntries = null,
  isActive = () => true,
  isBusy = () => false,
  getSelectedId = () => null,
  getUnsavedIds = () => new Set(),
  getGateTarget = null,
  getDuration = () => (Number.isFinite(player?.duration) ? player.duration : 0),
  onMarkerSelect = null,
  onHit = null,
  onSeekAway = null,
  onGateBlocked = null,
  onGateReached = null,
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
      playableEntries().some(e => e.id === pausedAt && Math.abs(e.start - player.currentTime) < 0.015)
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

  function enforceGate() {
    if (!getGateTarget) return false;
    if (!isActive()) {
      player.pause();
      return true;
    }
    const pending = getGateTarget();
    const duration = getDuration();
    const limit = clampQuizSeek(player.currentTime, pending, duration);
    let gated = false;
    if (pending && player.currentTime >= pending.at_seconds - 0.04) {
      if (Math.abs(player.currentTime - limit) > 0.02) player.currentTime = limit;
      player.pause();
      pausedAt = pending.id;
      gated = true;
      onGateReached?.(pending);
    } else if (player.currentTime > limit + 0.02) {
      player.currentTime = limit;
      player.pause();
      gated = true;
    }
    onStateChange?.();
    return gated;
  }

  function seekTo(requestedSeconds) {
    const requested = Number(requestedSeconds) || 0;
    if (getGateTarget) {
      const target = clampQuizSeek(requested, getGateTarget(), getDuration());
      player.currentTime = target;
      if (target < requested) onGateBlocked?.(target, requested);
      enforceGate();
      return target;
    }
    pausedAt = null;
    player.currentTime = requested;
    lastTime = requested;
    syncPausedMarker();
    return requested;
  }

  function onTimeUpdate() {
    if (destroyed) return;
    if (getGateTarget) {
      enforceGate();
      return;
    }
    const now = Number(player.currentTime) || 0;
    if (!isActive() || isBusy() || player.paused || player.seeking) {
      lastTime = now;
      return;
    }
    const hit = [...playableEntries()]
      .sort((a, b) => a.start - b.start)
      .find(e => e.id !== pausedAt && e.start > lastTime + 0.0001 && e.start <= now + 0.06);
    if (!hit) {
      lastTime = now;
      return;
    }
    player.pause();
    pausedAt = hit.id;
    lastTime = hit.start;
    const accepted = onHit?.(hit);
    if (accepted === false) {
      pausedAt = null;
      lastTime = Number(player.currentTime) || 0;
    }
    syncPausedMarker();
  }

  function onSeeking() {
    if (destroyed) return;
    if (getGateTarget) {
      enforceGate();
      return;
    }
    if (pausedAt && Math.abs((playableEntries().find(e => e.id === pausedAt)?.start ?? -1) - player.currentTime) < 0.015) {
      return;
    }
    pausedAt = null;
    lastTime = Number(player.currentTime) || 0;
    onSeekAway?.();
    syncPausedMarker();
  }

  function onPlay() {
    if (destroyed) return;
    if (getGateTarget) {
      enforceGate();
      return;
    }
    syncPausedMarker();
  }

  function onPause() {
    if (destroyed) return;
    if (getGateTarget) {
      onStateChange?.();
      return;
    }
    syncPausedMarker();
  }

  player.addEventListener('timeupdate', onTimeUpdate, opts);
  player.addEventListener('seeking', onSeeking, opts);
  player.addEventListener('play', onPlay, opts);
  player.addEventListener('pause', onPause, opts);

  return {
    renderMarkers,
    syncPausedMarker,
    enforceGate,
    seekTo,
    clearPaused() { pausedAt = null; },
    syncTime(seconds = Number(player.currentTime) || 0) { lastTime = seconds; },
    reset(seconds = 0) { pausedAt = null; lastTime = seconds; },
    async resume() {
      pausedAt = null;
      lastTime = Number(player.currentTime) || 0;
      if (getGateTarget && enforceGate()) return false;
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
