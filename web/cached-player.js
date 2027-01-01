// DOM adapter for playback-manager. PR4 will connect this to existing players.
// No upload, CloudflareStorage, or PR2 module is imported here.
export function createCachedPlayer({
  video, playbackManager, statusElement = null,
  onStateChange = () => {}, onError = () => {},
} = {}) {
  if (!video || typeof playbackManager?.acquireUrl !== 'function' ||
      typeof playbackManager?.onInvalidate !== 'function') {
    throw new TypeError('A video element and playback manager are required.');
  }
  let generation = 0, controller = null, lease = null, current = null;
  let state = 'idle', destroyed = false;
  const doc = video.ownerDocument || globalThis.document;
  const parent = video.parentElement;
  let ownedStatus = false, addedStage = false, message = null, retryButton = null;
  if (!statusElement && parent && doc?.createElement) {
    statusElement = doc.createElement('div');
    statusElement.className = 'cached-player-status';
    statusElement.setAttribute('role', 'status');
    statusElement.setAttribute('aria-live', 'polite');
    message = doc.createElement('span');
    message.className = 'cached-player-message';
    const spinner = doc.createElement('span');
    spinner.className = 'cached-player-spinner';
    spinner.setAttribute('aria-hidden', 'true');
    retryButton = doc.createElement('button');
    retryButton.type = 'button';
    retryButton.textContent = 'Retry';
    retryButton.className = 'cached-player-retry';
    statusElement.append(spinner, message, retryButton);
    parent.append(statusElement);
    ownedStatus = true;
    if (!parent.classList.contains('cached-player-stage')) {
      parent.classList.add('cached-player-stage');
      addedStage = true;
    }
  }
  function publish(next, text = '', progress = null) {
    state = next;
    if (statusElement) {
      statusElement.dataset.state = next;
      statusElement.hidden = next === 'idle' || next === 'ready';
      if (message) message.textContent = text;
      else statusElement.textContent = text;
    }
    onStateChange({state: next, message: text, progress});
  }
  function disconnectVideo() {
    video.pause();
    video.removeAttribute('src');
    video.load();
    lease?.release();
    lease = null;
  }
  function stop({forgetAsset = true} = {}) {
    generation++;
    controller?.abort();
    controller = null;
    disconnectVideo();
    if (forgetAsset) current = null;
  }
  function reportProgress(progress, request) {
    if (request !== generation) return;
    const phase = progress?.phase;
    const percent = progress?.total > 0 && Number.isFinite(progress.loaded)
      ? ` ${Math.min(100, Math.floor(progress.loaded / progress.total * 100))}%` : '';
    if (phase === 'downloading') publish('downloading', `Downloading video…${percent}`, progress);
    else if (phase === 'saving') publish('saving', 'Saving video to this device…', progress);
    else if (phase === 'checking') publish('loading', 'Checking access and local cache…', progress);
  }

  function handleLoadError(error, request) {
    if (request !== generation || destroyed) return null;
    if (error?.name === 'AbortError' || error?.code === 'ABORTED') {
      publish('idle');
      return null;
    }
    disconnectVideo();
    if (current) {
      current.retryOnline = ['OFFLINE_NOT_CACHED', 'OFFLINE_GRANT_EXPIRED', 'NETWORK_ERROR'].includes(error.code) ||
        ['TypeError', 'TimeoutError'].includes(error.name);
    }
    publish('error', error.message || 'Video could not be loaded.');
    onError(error);
    throw error;
  }

  async function load(asset, {autoplay = false, signal} = {}) {
    if (destroyed) throw new Error('Cached player has been destroyed.');
    stop();
    const request = generation;
    current = {asset: {...asset}, autoplay};
    const localController = new AbortController();
    controller = localController;
    const abort = () => localController.abort();
    signal?.addEventListener('abort', abort, {once: true});
    if (signal?.aborted) localController.abort();
    publish('loading', 'Checking saved video…');
    try {
      const acquired = await playbackManager.acquireUrl(asset, {
        signal: localController.signal,
        onProgress: progress => reportProgress(progress, request),
      });
      if (request !== generation || destroyed || localController.signal.aborted) {
        acquired.release();
        return null;
      }
      lease = acquired;
      video.src = acquired.url;
      video.load();
      publish('ready');
      if (autoplay) await video.play();
      return acquired.url;
    } catch (error) {
      return handleLoadError(error, request);
    } finally {
      signal?.removeEventListener('abort', abort);
      if (request === generation) controller = null;
    }
  }
  function reconnect(){
    if(!destroyed&&state==='error'&&current?.retryOnline)void retry().catch(()=>{});
  }
  globalThis.window?.addEventListener?.('still-studio-online',reconnect);
  function retry() {
    if (destroyed) return Promise.reject(new Error('Cached player has been destroyed.'));
    if (!current) return Promise.reject(new Error('No video to retry.'));
    return load(current.asset, {autoplay: current.autoplay});
  }
  function clear() {
    if (destroyed) return;
    stop();
    publish('idle');
  }
  const unsubscribe = playbackManager.onInvalidate(event => {
    if (!current) return;
    const id = String(current.asset.assetId ?? current.asset.id);
    if (event.reason !== 'account-changed' && event.assetId !== id) return;
    stop();
    const error = new Error(event.reason === 'revoked' || event.reason === 'grant-expired'
      ? 'Access to this video is no longer authorized.' : 'The video source changed. Reload the video.');
    error.code = event.reason === 'revoked' ? 'REVOKED' : 'STALE_SOURCE';
    publish('error', error.message);
    onError(error);
  });
  function handleVideoError() {
    if (!lease || destroyed) return;
    disconnectVideo();
    const error = new Error('The cached video could not be decoded.');
    publish('error', error.message);
    onError(error);
  }
  video.addEventListener?.('error', handleVideoError);
  retryButton?.addEventListener('click', () => {void retry().catch(() => {});});
  publish('idle');
  function destroy() {
    if (destroyed) return;
    stop();
    destroyed = true;
    globalThis.window?.removeEventListener?.('still-studio-online',reconnect);
    unsubscribe();
    video.removeEventListener?.('error', handleVideoError);
    if (ownedStatus) statusElement.remove();
    if (addedStage) parent.classList.remove('cached-player-stage');
  }
  return {load, retry, clear, destroy, get state() {return state;}};
}
