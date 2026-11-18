const mounts = new WeakMap();
function syncContainer(root) {
  // Place upload status below the media transport, without a floating overlay.
  return root.querySelector?.('#media-sync-slot') || root;
}
export function mountMediaSyncUi({session, root = globalThis.document?.body} = {}) {
  if (!session || !root || typeof document === 'undefined') return () => {};
  const existing = mounts.get(root);
  if (existing) existing.dispose();
  const bar = document.createElement('aside');
  bar.className = 'media-sync-bar';
  bar.setAttribute('role', 'status');
  bar.setAttribute('aria-live', 'polite');
  bar.setAttribute('aria-label', 'Media synchronization');
  bar.hidden = true;
  const label = document.createElement('span');
  label.className = 'media-sync-label';
  const details = document.createElement('button');
  details.type = 'button'; details.className = 'media-sync-details';
  details.textContent = 'Details'; details.setAttribute('aria-expanded','false');
  const list = document.createElement('div');
  list.className = 'media-sync-jobs'; list.hidden = true;
  bar.append(label, details, list);
  syncContainer(root).append(bar);
  details.onclick = () => {list.hidden = !list.hidden; details.setAttribute('aria-expanded',String(!list.hidden));};
  const render = snapshot => {
    const pending = snapshot.jobs.filter(job => job.direction === 'upload' && !['synced','discarded'].includes(job.status));
    const active = pending.filter(job => ['queued','retrying','uploading'].includes(job.status)).length;
    bar.hidden = pending.length === 0;
    label.textContent = active ? `Synchronizing with server · ${active} video${active===1?'':'s'}` :
      `${pending.length} video${pending.length===1?'':'s'} waiting to synchronize`;
    list.replaceChildren();
    for (const job of pending) {
      const line = document.createElement('div'); line.className = 'media-sync-job';
      const description = document.createElement('span'); description.textContent = `${job.name || 'Video'} · ${job.status}${job.error ? ': '+job.error : ''}`;
      line.append(description);
      if (job.status === 'failed') {
        const retry = document.createElement('button'); retry.type = 'button'; retry.textContent = 'Retry';
        retry.onclick = () => session.retry(job.id).catch(error => {description.textContent = error.message;});
        const discard = document.createElement('button'); discard.type = 'button'; discard.textContent = 'Discard';
        discard.onclick = () => session.discard(job.id).catch(error => {description.textContent = error.message;});
        line.append(retry, discard);
      }
      list.append(line);
    }
  };
  const unsubscribe = session.subscribe(render);
  const dispose = () => {unsubscribe(); bar.remove(); if (mounts.get(root)?.dispose === dispose) mounts.delete(root);};
  mounts.set(root,{dispose});
  return dispose;
}
// Fallback uploads without the durable queue share the inline status area.
export function mountInlineUploadProgress({root = globalThis.document?.body, onCancel} = {}) {
  if (!root || typeof document === 'undefined') return {update() {}, remove() {}};
  const bar = document.createElement('aside');
  bar.className = 'media-sync-bar media-upload-progress';
  bar.setAttribute('role', 'status');
  bar.setAttribute('aria-live', 'polite');
  bar.setAttribute('aria-label', 'Video upload progress');
  const label = document.createElement('span');
  label.className = 'media-sync-label';
  label.textContent = 'Preparing video upload…';
  const progress = document.createElement('progress');
  progress.max = 1; progress.value = 0;
  progress.setAttribute('aria-label', 'Upload progress');
  const cancel = document.createElement('button');
  cancel.type = 'button'; cancel.textContent = 'Cancel upload';
  cancel.onclick = () => {
    cancel.disabled = true;
    label.textContent = 'Canceling upload…';
    onCancel?.();
  };
  bar.append(label, progress, cancel);
  syncContainer(root).append(bar);
  return {
    update(value) {
      const fraction = Math.max(0, Math.min(1, Number(value) || 0));
      progress.value = fraction;
      label.textContent = fraction < 1
        ? `Uploading video · ${Math.floor(fraction * 100)}%`
        : 'Verifying and saving your submission…';
      if (fraction === 1) cancel.disabled = true;
    },
    remove() { bar.remove(); }
  };
}

export function installPendingUploadWarning({session, target = globalThis.window} = {}) {
  if (!session || !target?.addEventListener) return () => {};
  const warn = event => {
    if (session.snapshot().pending <= 0) return;
    event.preventDefault();
    event.returnValue = ''; // Browsers decide whether to show their own warning.
  };
  target.addEventListener('beforeunload', warn);
  return () => target.removeEventListener('beforeunload', warn);
}
