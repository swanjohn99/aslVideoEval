// Shared player toolbar. D1 controls presentation; server-side mutation
// guards remain authoritative. Each player supplies a logical video destination
// and a read function rather than duplicating lock-specific code.
export const DEFAULT_CLOSED_TOOLTIP = 'Re-recording or re-uploading is no longer allowed.';
const playerLocks = new WeakMap();

// One authenticated D1 lookup contract across all players. The adapter only
// consumes lock state; mutation permissions are always enforced server-side.
export function checkPlayerReplacementLock(request, destination) {
  if (typeof request !== 'function' || !destinationKey(destination))
    throw new TypeError('A video destination and authenticated request are required');
  return request('/api/media/replacement-lock?kind=' +
    encodeURIComponent(destination.kind) + '&resource_id=' +
    encodeURIComponent(destination.resourceId));
}

function destinationKey(destination) {
  if (!destination || typeof destination.kind !== 'string' ||
      typeof destination.resourceId !== 'string' || !destination.resourceId) return null;
  return destination.kind + ':' + destination.resourceId;
}

function renderActions(actions, state) {
  if (!actions) return;
  const closed = !!(state.closed || state.remoteLocked);
  actions.hidden = !state.isUploader;
  for (const button of actions.querySelectorAll('[data-uploader-action]')) {
    button.hidden = button.dataset.uploaderAction === 'download' ? !state.hasVideo : closed;
  }
  const label = actions.querySelector('[data-uploader-closed]');
  if (label) label.hidden = !closed;
}

/**
 * Refresh the selected logical video's D1 lock, with generation fencing.
 * No polling, no R2 access. Offline/unavailable leaves the existing UI state
 * unchanged: locally saved media can still queue and server acceptance enforces
 * the lock when connectivity returns.
 */
export async function refreshUploaderPlayerLock(actions, {force = false} = {}) {
  const state = playerLocks.get(actions);
  if (!state || !state.key || !state.isUploader || state.closed ||
      typeof state.checkReplacementLock !== 'function')
    return {status:'not_configured',locked:!!(state?.closed || state?.remoteLocked)};
  if (state.remoteLocked) return {status:'locked',locked:true};
  if (state.isOffline?.()) return {status:'offline',locked:false};
  if (state.pending) return state.pending;
  if (!force && state.attempted) return {status:'cached',locked:state.remoteLocked};

  const key = state.key, version = state.version;
  state.attempted = true;
  const promise = Promise.resolve().then(() => state.checkReplacementLock(state.destination))
    .then(result => {
      if (state.key !== key || state.version !== version) return {status:'stale'};
      if (result === true || result?.replacement_not_allowed === true) state.remoteLocked = true;
      renderActions(actions,state);
      return {status:'checked',locked:state.remoteLocked};
    }).catch(error => {
      // The caller's authenticated mutation endpoint still enforces D1 locks.
      // A read failure is never interpreted as an authoritative unlocked state.
      console.warn('Video replacement lock could not be refreshed:',error);
      return {status:'unavailable',locked:false};
    }).finally(() => {if (state.pending === promise) state.pending = null;});
  state.pending = promise;
  return promise;
}

export function createUploaderPlayerActions({
  closedTooltip,checkReplacementLock,isOffline
} = {}) {
  const actions = document.createElement('span');
  actions.className = 'video-transfer-actions';
  actions.dataset.uploaderActions = '';
  for (const [action,label] of [['download','Download'],['record','Record'],['upload','Upload']]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'quiet';
    button.dataset.uploaderAction = action;
    button.textContent = label;
    actions.append(button);
  }
  const closedLabel = document.createElement('span');
  closedLabel.className = 'record-upload-closed';
  closedLabel.dataset.uploaderClosed = '';
  closedLabel.setAttribute('role','status');
  closedLabel.title = DEFAULT_CLOSED_TOOLTIP;
  closedLabel.textContent = 'Record/upload closed';
  actions.append(closedLabel);
  playerLocks.set(actions,{
    closed:false,remoteLocked:false,isUploader:false,hasVideo:true,
    destination:null,key:null,version:0,attempted:false,pending:null,
    replaying:null,checkReplacementLock,isOffline
  });

  // Before invoking future wired Record/Upload callbacks, re-check D1.
  // Re-dispatch exactly one original click if still accepted. Offline or a
  // failed read preserves the existing local workflow (which is server fenced).
  if (typeof actions.addEventListener === 'function') actions.addEventListener('click',event => {
    const button = event.target?.closest?.('[data-uploader-action]') ||
      (event.target?.dataset?.uploaderAction ? event.target : null);
    const action = button?.dataset?.uploaderAction;
    if (action !== 'record' && action !== 'upload') return;
    const state = playerLocks.get(actions);
    if (!state || state.replaying === button) {
      if (state) state.replaying = null;
      return;
    }
    if (actions.hidden || state.closed || state.remoteLocked || button.hidden) {
      event.preventDefault();event.stopImmediatePropagation();return;
    }
    if (!state.key || !state.checkReplacementLock || state.isOffline?.()) return;
    event.preventDefault();event.stopImmediatePropagation();
    const key = state.key, version = state.version;
    void refreshUploaderPlayerLock(actions,{force:true}).then(outcome => {
      if (outcome.status === 'stale' || state.key !== key || state.version !== version ||
          state.closed || state.remoteLocked || button.hidden || actions.hidden ||
          typeof button.click !== 'function') return;
      state.replaying = button;
      try {button.click();}
      finally {if (state.replaying === button) state.replaying = null;}
    });
  },true);
  updateUploaderPlayerActions(actions,{isUploader:false,closedTooltip});
  return actions;
}

/**
 * Pass a stable destination {kind,resourceId} on every player selection.
 * A missing destination disables the D1 adapter for that interface, without
 * changing its existing permissions or closed state.
 */
export function updateUploaderPlayerActions(actions,{
  isUploader=false,closed=false,hasVideo=true,closedTooltip,destination=null
}={}) {
  if (!actions) return;
  const state = playerLocks.get(actions);
  if (!state) return;
  const key = destinationKey(destination);
  if (state.key !== key) {
    state.key = key;state.destination = key ? destination : null;
    state.version++;state.remoteLocked=false;state.attempted=false;state.pending=null;
  }
  state.isUploader=!!isUploader;
  state.closed=!!closed;
  state.hasVideo=!!hasVideo;
  const label=actions.querySelector('[data-uploader-closed]');
  if (label && closedTooltip !== undefined)
    label.title = typeof closedTooltip === 'string' && closedTooltip.trim()
      ? closedTooltip : DEFAULT_CLOSED_TOOLTIP;
  renderActions(actions,state);
  if (state.key && state.isUploader && !state.closed && !state.attempted)
    void refreshUploaderPlayerLock(actions);
}
