export const time = seconds => {
  const value = Math.max(0, Math.floor(Number(seconds) || 0));
  return [Math.floor(value / 60), value % 60].map(part => String(part).padStart(2, '0')).join(':');
};

export function updateStudioPlayback($, player) {

    const button = $('[data-play]');
    button.textContent = player.paused ? '▶' : '❚❚';
    button.setAttribute('aria-label', player.paused ? 'Play video' : 'Pause video');
}

export function updateStudioTimeline($, player, range, duration) {
    $('[data-current]').textContent = time(player.currentTime);
    $('[data-duration]').textContent = time(duration);
    range.max = duration || 1; range.value = player.currentTime || 0;
}

export function bindStudioTransport($, player, range, seek, {initialRate, onChange = undefined, onFullscreenError, signal = undefined}) {
  $('[data-back]').onclick = () => seek((player.currentTime || 0) - 0.1);
  $('[data-forward]').onclick = () => seek((player.currentTime || 0) + 0.1);
  player.ondblclick = () => $('[data-fullscreen]').click();
  range.oninput = () => seek(Number(range.value));
  const speedOptions = {
    container: $('[data-speed]'),
    initialRate,
    onChange,
    fullscreenButton: $('[data-fullscreen]'),
    fullscreenTarget: $('.unit-player'),
    onFullscreenError
  };

  signal?.addEventListener('abort', () => {
    $('[data-back]').onclick = $('[data-forward]').onclick = player.ondblclick = range.oninput = null;
  }, {once:true});
  return speedOptions;
}

export function appendStudioMarkers(markers, items, duration, seek) {
  for (const item of items) {
    const marker = document.createElement('button');
    marker.type = 'button';
    marker.className = 'unit-marker';
    marker.textContent = '●';
    marker.title = `${time(item.timestamp)} · ${item.author_name || 'Instruction'}: ${item.body}`;
    marker.setAttribute('aria-label', marker.title);
    marker.dataset.timestamp = item.timestamp;
    marker.style.left = `${Math.min(100, (item.timestamp / duration) * 100)}%`;
    marker.onclick = () => seek(item.timestamp);
    markers.append(marker);
  }
}
