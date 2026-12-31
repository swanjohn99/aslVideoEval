// Teacher Studio presentation preferences only. No data or media operations.
export const STUDIO_LAYOUT_KEY = 'clipresponse:studio-layout:v1';
export const DEFAULT_STUDIO_LAYOUT = Object.freeze({side:'right', share:.35});
export const DIVIDER_WIDTH = 8;
const MIN_DISCUSSION = 260, MIN_MAIN = 320;

export function normalizeStudioLayout(value) {
  const share = typeof value?.share === 'number' && Number.isFinite(value.share)
    ? Math.max(.05, Math.min(.95, value.share)) : DEFAULT_STUDIO_LAYOUT.share;
  return {side:value?.side === 'left' ? 'left' : 'right', share};
}

export function studioWidthLimits(width) {
  const available = Math.max(1, width - DIVIDER_WIDTH);
  const min = Math.min(MIN_DISCUSSION, available / 2);
  const max = Math.max(min, available - MIN_MAIN);
  return {available, min, max};
}
export function clampStudioWidth(width, requested) {
  const {min,max} = studioWidthLimits(width);
  return Math.max(min, Math.min(max, requested));
}
export function studioDragWidth(side, startWidth, delta) {
  return startWidth + (side === 'left' ? delta : -delta);
}

export function readStudioLayout(storage) {
  try { return normalizeStudioLayout(JSON.parse(storage?.getItem(STUDIO_LAYOUT_KEY))); }
  catch { return {...DEFAULT_STUDIO_LAYOUT}; }
}

export function syncStudioPositionButtons(root, side) {
  for (const button of root.querySelectorAll('[data-studio-panel-side]')) {
    if (button.id === 'studio-panel-move') {
      const destination = side === 'left' ? 'right' : 'left';
      button.dataset.studioPanelSide = destination;
      button.title = 'Move panel to the ' + destination;
      button.setAttribute('aria-label', button.title);
    } else {
      button.setAttribute('aria-pressed', String(button.dataset.studioPanelSide === side));
    }
  }
}

// A single controller lives on the workspace, not on a mounted assignment.
export function mountStudioLayout(workspace, signal) {
  if (!workspace) return;
  const handle = workspace.querySelector('#studio-panel-divider');
  if (!handle) return;
  let storage;
  try { storage = window.localStorage; } catch {}
  let prefs = readStudioLayout(storage), drag = null;
  const save = () => {
    try { storage?.setItem(STUDIO_LAYOUT_KEY, JSON.stringify(prefs)); } catch {}
  };
  const apply = () => {
    workspace.dataset.studioPanelSide = prefs.side;
    workspace.style.setProperty('--studio-discussion-width', `calc(${prefs.share * 100}% - ${prefs.share * DIVIDER_WIDTH}px)`);
    const {available,min,max} = studioWidthLimits(workspace.clientWidth);
    const width = clampStudioWidth(workspace.clientWidth, available * prefs.share);
    const percent = n => Math.round(n / available * 100);
    handle.setAttribute('aria-valuemin', String(percent(min)));
    handle.setAttribute('aria-valuemax', String(percent(max)));
    handle.setAttribute('aria-valuenow', String(percent(width)));
    handle.setAttribute('aria-valuetext', `Discussion panel ${percent(width)} percent`);
    syncStudioPositionButtons(workspace, prefs.side);
  };
  const setWidth = width => {
    const {available} = studioWidthLimits(workspace.clientWidth);
    prefs.share = clampStudioWidth(workspace.clientWidth, width) / available;
    apply();
  };
  const currentWidth = () => clampStudioWidth(workspace.clientWidth,
    studioWidthLimits(workspace.clientWidth).available * prefs.share);
  const finish = event => {
    if (!drag || event.pointerId !== drag.id) return;
    drag = null;
    workspace.classList.remove('studio-panel-resizing');
    save();
  };
  const listen = (target, type, callback) => target.addEventListener(type, callback, {signal});
  listen(workspace, 'click', event => {
    const button = event.target.closest?.('[data-studio-panel-side]');
    if (!button || !workspace.contains(button) || !workspace.classList.contains('teacher-right-navigation')) return;
    prefs.side = button.dataset.studioPanelSide === 'left' ? 'left' : 'right';
    apply(); save();
  });
  listen(handle, 'pointerdown', event => {
    if (event.button !== 0 || drag) return;
    event.preventDefault();
    drag = {id:event.pointerId, x:event.clientX, width:currentWidth(), side:prefs.side};
    handle.setPointerCapture(event.pointerId);
    workspace.classList.add('studio-panel-resizing');
  });
  listen(handle, 'pointermove', event => {
    if (!drag || event.pointerId !== drag.id) return;
    setWidth(studioDragWidth(drag.side, drag.width, event.clientX - drag.x));
  });
  for (const type of ['pointerup','pointercancel','lostpointercapture']) listen(handle, type,finish);
  listen(handle, 'keydown', event => {
    if (!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
    event.preventDefault();
    const {min,max} = studioWidthLimits(workspace.clientWidth);
    setWidth(event.key === 'Home' ? min : event.key === 'End' ? max
      : studioDragWidth(prefs.side,currentWidth(),event.key === 'ArrowLeft' ? -24 : 24));
    save();
  });
  listen(handle, 'dblclick', () => {
    prefs.share = DEFAULT_STUDIO_LAYOUT.share; apply(); save();
  });
  listen(window, 'resize', apply);
  signal?.addEventListener('abort', () => workspace.classList.remove('studio-panel-resizing'), {once:true});
  apply();
}

// Metadata can change when switching from an instruction to a student video.
// The original element stays mounted, including on resize and side changes.
export function bindStudioVideoAspect(player, shell) {
  const update = () => {
    if (player.videoWidth > 0 && player.videoHeight > 0) {
      shell.style.setProperty('--studio-video-aspect', String(player.videoWidth / player.videoHeight));
    } else reset();
  };
  const reset = () => shell.style.removeProperty('--studio-video-aspect');
  player.addEventListener('loadedmetadata',update);
  player.addEventListener('resize',update);
  player.addEventListener('emptied',reset);
  update();
  return () => {
    player.removeEventListener('loadedmetadata',update);
    player.removeEventListener('resize',update);
    player.removeEventListener('emptied',reset);
    reset();
  };
}
