/**
 * D1-backed playback gate. Every transition from paused to playing is checked.
 * The caller resolves a logical media reference; this module never hashes,
 * probes, or downloads R2 objects.
 *
 * The 'play' event also covers native controls and keyboard shortcuts.
 */
export function installMediaFreshnessGate(video, {enabled, identity, check, onStale, onPending, onError}) {
  let generation = 0;
  let checking = null;
  let authorized = false;
  let disposed = false;

  async function guard() {
    if (disposed || !enabled() || authorized) return;
    // A play event fires before the browser's 'playing' event.
    video.pause();
    if (checking) return;
    const key = identity();
    const ticket = ++generation;
    checking = (async () => {
      try {
        const result = await check(key);
        if (disposed || ticket !== generation || identity() !== key || !enabled()) return;
        if (result.status === 'current') {
          authorized = true;
          try { await video.play(); }
          finally { authorized = false; }
        } else if (result.status === 'stale') {
          await onStale(result, key);
        } else if (result.status === 'pending') {
          await onPending(result, key);
        } else if (result.status === 'offline') {
          // Offline behavior remains delegated to the existing connectivity policy.
          authorized = true;
          try { await video.play(); }
          finally { authorized = false; }
        }
      } catch (error) {
        if (ticket === generation) onError(error);
      } finally {
        if (ticket === generation) checking = null;
      }
    })();
    await checking;
  }
  video.addEventListener('play', guard);
  return {
    invalidate() { generation++; checking = null; authorized = false; },
    dispose() { disposed = true; generation++; video.removeEventListener('play', guard); }
  };
}
