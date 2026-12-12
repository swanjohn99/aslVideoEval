import {clearMediaPlayer} from './media-session.js';

// Fetch only on an explicit Preview action. The same Cloudflare bindPlayer()
// path is used by the feedback panel, so downloads and local media are shared.
export function createLibraryPreviewPlayer({video, storage, onError = () => {}}) {
  if (!video || !storage) throw new TypeError('A video and storage are required.');
  let generation = 0;

  function clear() {
    generation++;
    clearMediaPlayer(video);
    video.pause();
    video.removeAttribute('src');
    video.removeAttribute('poster');
    video.dataset.asset = '';
    video.load();
  }

  function playIfCurrent(request, id) {
    if (request !== generation || video.dataset.asset !== id || !video.getAttribute('src')) return;
    // Browsers may block autoplay after an asynchronous download. In that
    // case keep the cached source and controls available for manual Play.
    try {void Promise.resolve(video.play()).catch(() => {});} catch {}
  }

  function preview(assetId) {
    clear();
    if (!assetId) return;
    const id = String(assetId), request = generation;
    video.dataset.asset = id;
    const poster = storage.thumbnailUrl?.(id);
    if (poster) video.poster = poster;
    const local = storage.mediaUrl(id);
    if (local) {
      video.src = local;
      video.load();
      playIfCurrent(request, id);
      return;
    }
    if (storage.mode !== 'cloudflare') {
      onError(new Error('The selected video is not available locally.'));
      return;
    }
    // Do not start binding or downloading during library rendering.
    // The player binding checks the persistent cache and shares downloads
    // with feedback-panel playback, including requests still in flight.
    void Promise.resolve().then(() => {
      if (request !== generation) return;
      return storage.bindPlayer(video, id, {
        automatic:true,
        onLoaded: () => playIfCurrent(request,id),
        onError: error => {if (request === generation) onError(error);}
      });
    }).then(() => playIfCurrent(request, id)).catch(error => {
      if (request === generation) onError(error);
    });
  }

  return {preview, clear};
}
