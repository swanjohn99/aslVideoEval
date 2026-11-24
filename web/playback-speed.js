// Playback-only controls, shared by studio, lesson, assignment and library previews.
export const PLAYBACK_SPEEDS = Object.freeze([0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3]);

export function attachPlaybackSpeedControls(video, {
  container = null, relatedVideos = [], initialRate = 1, onChange = () => {},
  fullscreenButton = null, fullscreenTarget = video,
  onFullscreenError = error => video.ownerDocument.defaultView?.alert(error.message),
} = {}) {
  const doc = video.ownerDocument;
  const controls = container || doc.createElement('span');
  controls.classList.add('playback-speed-options');
  controls.setAttribute('role', 'group');
  controls.setAttribute('aria-label', 'Playback controls');
  const buttons = PLAYBACK_SPEEDS.map(rate => {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'quiet small';
    button.textContent = rate + 'x';
    button.setAttribute('aria-label', rate + 'x playback speed');
    button.addEventListener('click', () => setRate(rate));
    return button;
  });
  const fullscreen = fullscreenButton || doc.createElement('button');
  fullscreen.type = 'button';
  if (!fullscreenButton) fullscreen.className = 'quiet small';
  fullscreen.textContent = 'Full screen';
  // Keep native play/seek/volume, but use the shared fullscreen action.
  const restrictions = new Set((video.getAttribute?.('controlslist') || '').split(/\s+/).filter(Boolean));
  restrictions.add('nofullscreen');
  video.setAttribute('controlslist', [...restrictions].join(' '));
  video.setAttribute('data-shared-fullscreen', '');
  fullscreenTarget.setAttribute('data-fullscreen-target', '');
  fullscreen.addEventListener('click', async () => {
    try {
      if (doc.fullscreenElement === fullscreenTarget) await doc.exitFullscreen();
      else if (fullscreenTarget.requestFullscreen && doc.fullscreenEnabled !== false) {
        await fullscreenTarget.requestFullscreen();
      } else if (fullscreenTarget === video && video.controls && video.webkitEnterFullscreen) {
        // iPhone native video fallback is only for ordinary native playback.
        video.webkitEnterFullscreen();
      } else throw new Error('Full screen is not supported in this browser.');
    } catch (error) { onFullscreenError(error); }
  });
  fullscreenTarget.addEventListener('fullscreenchange', () => {
    fullscreen.textContent = doc.fullscreenElement === fullscreenTarget ? 'Exit full screen' : 'Full screen';
  });
  controls.replaceChildren(...buttons, ...(fullscreenButton ? [] : [fullscreen]));
  if (!container) video.after(controls);
  function sync() {
    for (const [index, button] of buttons.entries()) {
      button.setAttribute('aria-pressed', String(video.playbackRate === PLAYBACK_SPEEDS[index]));
    }
  }
  function setRate(rate) {
    // Preserve the selected speed when the cache installs a new media source.
    for (const target of [video, ...relatedVideos]) {
      target.defaultPlaybackRate = rate;
      target.playbackRate = rate;
    }
    sync();
    onChange(rate);
  }
  video.addEventListener('ratechange', sync);
  setRate(PLAYBACK_SPEEDS.includes(initialRate) ? initialRate : 1);
  return controls;
}
