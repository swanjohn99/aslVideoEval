import {attachPlaybackSpeedControls} from './playback-speed.js';
import {mountStudioLayout, bindStudioVideoAspect} from './studio-layout.js';
import {bindStudioTransport, updateStudioTimeline, updateStudioPlayback} from './studio-transport.js';
import {mountLocalVideoDownload} from './video-actions.js';
import {requestMediaPlayerPlay} from './media-session.js';

const initializedPlayers = new WeakSet();

function bindPlayer($, signal) {
  const player = $('[data-authoring-player]');
  const range = $('.unit-timeline input');
  const report = error => { if (!signal.aborted) $('[data-authoring-status]').textContent = error.message; };
  const seek = seconds => {
    if (Number.isFinite(player.duration)) player.currentTime = Math.max(0, Math.min(player.duration, seconds));
  };
  const sync = () => {
    updateStudioTimeline($, player, range, Number.isFinite(player.duration) ? player.duration : 0);
    updateStudioPlayback($, player);
  };
  const unbind = bindStudioVideoAspect(player, $('.unit-player'));
  const speedOptions = bindStudioTransport($, player, range, seek, {
    signal, initialRate:player.defaultPlaybackRate,
    onFullscreenError:error => { $('[data-authoring-status]').textContent = error.message; }
  });
  if (!initializedPlayers.has(player)) {
    attachPlaybackSpeedControls(player, speedOptions);
    initializedPlayers.add(player);
  }
  const download = mountLocalVideoDownload($('[data-download-video]'), {
    players:[player],
    getTarget:() => ({player, assetId:player.dataset.mediaAssetId, filename:$('[data-title]').textContent}),
    notify:message => { if (!signal.aborted) $('[data-authoring-status]').textContent = message; }
  });
  for (const event of ['play','pause','timeupdate','durationchange','emptied']) player.addEventListener(event, sync, {signal});
  $('[data-play]').addEventListener('click', () => {
    if (player.paused) (requestMediaPlayerPlay(player) || player.play()).catch(report);
    else player.pause();
  }, {signal});
  signal.addEventListener('abort', () => { unbind(); download.destroy(); }, {once:true});
  sync();
}

export function bindStudioShell(root, {item}, signal) {
  const $ = selector => root.querySelector(selector);
  const styles = root.ownerDocument.querySelectorAll('link[data-studio-style]');
  for (const style of styles) style.media = 'all';
  signal.addEventListener('abort', () => {
    for (const style of styles) style.media = 'not all';
  }, {once:true});
  $('[data-title]').textContent = item?.title || 'Instructions';
  $('[data-eyebrow]').textContent = item?.is_assignment || (item?.library_type || item?.type) === 'assignment' ? 'Assignment' : 'Lesson';
  $('[data-discussion-heading]').hidden = $('[data-refresh]').hidden = true;
  $('[data-panel-side-toggle]').hidden = $('[data-assignment-instructions-heading]').hidden = false;
  const add = $('[data-fixed-add-instruction]');
  add.hidden = false;
  add.textContent = '+ Add instruction';
  const feedback = $('[data-feedback]');
  feedback.disabled = add.disabled;
  feedback.textContent = 'Add at current time';
  feedback.addEventListener('click', () => {
    $('[data-authoring-player]').pause();
    if (!add.disabled) $('[data-authoring-text]').click();
  }, {signal});
  const toggle = $('[data-instructions-toggle]');
  const expand = open => {
    toggle.setAttribute('aria-expanded', String(open));
    $('[data-instructions-chevron]').textContent = open ? '▾' : '▸';
    $('[data-authoring-list]').hidden = !open;
    add.hidden = !open;
  };
  expand(true);
  toggle.addEventListener('click', () => expand(add.hidden), {signal});
  $('#unit-comment-body').hidden = true;
  $('[data-composer-timestamp]').hidden = false;
  $('[data-capture]').textContent = 'Remove timestamp';
  $('[data-form]').addEventListener('submit', event => event.preventDefault(), {signal});
  $('.unit-watch').scrollTop = 0;
  mountStudioLayout($('.workspace'), signal);
  bindPlayer($, signal);
}
