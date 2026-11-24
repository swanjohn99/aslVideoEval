// Playback-only controls, shared by studio, lesson, assignment and library previews.
export const PLAYBACK_SPEEDS = Object.freeze([0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3]);

export function attachPlaybackSpeedControls(video, {
  container = null, relatedVideos = [], initialRate = 1, onChange = () => {},
} = {}) {
  const doc = video.ownerDocument;
  const controls = container || doc.createElement('span');
  controls.classList.add('playback-speed-options');
  controls.setAttribute('role', 'group');
  controls.setAttribute('aria-label', 'Playback speed');
  const buttons = PLAYBACK_SPEEDS.map(rate => {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'quiet small';
    button.textContent = rate + 'x';
    button.setAttribute('aria-label', rate + 'x playback speed');
    button.addEventListener('click', () => setRate(rate));
    return button;
  });
  controls.replaceChildren(...buttons);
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
