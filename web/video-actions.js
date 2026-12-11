// Download a copy of a video without removing local cache or its R2 object.
// The file picker must open in the original user gesture, before any async fetch.
export async function downloadVideo({filename, getBlob, notify = () => {}, usePicker = true}) {
  let writer;
  try {
    const handle = usePicker && typeof window.showSaveFilePicker === 'function'
      ? await window.showSaveFilePicker({suggestedName: filename}) : null;
    const blob = await getBlob();
    if (handle) {
      writer = await handle.createWritable();
      await writer.write(blob);
      await writer.close();
      writer = null;
      notify(`${filename} saved. The cached copy is still available.`);
    } else {
      const url = URL.createObjectURL(blob), link = document.createElement('a');
      link.href = url;
      link.download = filename;
      link.hidden = true;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      notify('Download started. The cached copy is still available.');
    }
  } catch (error) {
    await writer?.abort().catch(() => {});
    if (error.name !== 'AbortError') notify(error.message || 'The video could not be saved.', true);
  }
}

// Used for pending local uploads that have no main-player tile yet.
export function videoDownloadButton(options) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'Download';
  button.className = 'small quiet';
  button.addEventListener('click', async event => {
    event.stopPropagation();
    button.disabled = true;
    try {await downloadVideo(options);}
    finally {button.disabled = false;}
  });
  return button;
}

// Only an already-loaded Blob URL is eligible. Never resolve an asset through
// storage or fetch an HTTP URL: playback already did the authorization/cache work.
export function loadedLocalVideoSource(player) {
  const source = player?.getAttribute('src');
  return player?.isConnected && !player.hidden && !player.error &&
    player.readyState >= 1 && source?.startsWith('blob:') &&
    player.currentSrc === source ? source : null;
}

export function localVideoFilename(name, type) {
  const safe = String(name || 'video').split(/[\\/]/).pop()
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '').slice(0, 180) || 'video';
  const mime = String(type || '').split(';')[0].toLowerCase();
  const extension = ({'video/mp4':'mp4','video/webm':'webm','video/quicktime':'mov',
    'video/ogg':'ogv','video/x-matroska':'mkv','video/x-msvideo':'avi',
    'video/mpeg':'mpeg','video/3gpp':'3gp','video/3gpp2':'3g2',
    'video/x-m4v':'m4v','video/x-ms-wmv':'wmv'})[mime];
  if (!extension) return safe;
  if (safe.toLowerCase().endsWith('.' + extension)) return safe;
  return safe.replace(/\.(mp4|webm|mov|ogv|ogg|mkv|avi|mpeg|mpg|3gp|3g2|m4v|wmv)$/i, '') + '.' + extension;
}

// The caller identifies the currently displayed, permitted asset. Recheck
// both identity and source after reading the Blob so navigation or revocation
// cannot save a stale video. A blob: fetch is browser-local, not a server call.
export function mountLocalVideoDownload(button, {players, getTarget, notify = () => {}}) {
  let busy = false, disposed = false;
  const snapshot = () => {
    if (disposed || !button.isConnected) return null;
    const target = getTarget();
    if (!target?.assetId) return null;
    const source = loadedLocalVideoSource(target.player);
    return source ? {...target, source} : null;
  };
  const same = before => {
    const now = snapshot();
    return now && now.player === before.player && now.assetId === before.assetId && now.source === before.source;
  };
  const sync = () => {
    const target = snapshot();
    button.hidden = !target;
    button.disabled = busy || !target;
  };
  const events = ['loadstart','loadedmetadata','emptied','error','abort'];
  const observer = new MutationObserver(sync);
  for (const player of players) {
    observer.observe(player, {attributes:true, attributeFilter:['src','hidden','data-media-asset-id']});
    for (const event of events) player.addEventListener(event, sync);
  }
  const click = async event => {
    event.stopPropagation();
    if (busy) return;
    const target = snapshot();
    if (!target) { sync(); return; }
    busy = true; sync();
    try {
      const response = await fetch(target.source);
      if (!response.ok) throw Error('The local video is no longer available.');
      const blob = await response.blob();
      if (!blob.size || !same(target)) throw Error('The displayed video changed or is no longer available.');
      // Use the ordinary browser download flow with the original bytes and MIME
      // extension. No save picker delay, transcoding, or storage API is needed.
      await downloadVideo({filename:localVideoFilename(target.filename, blob.type),
        getBlob: async () => {
          if (!same(target)) throw Error('The displayed video changed or is no longer available.');
          return blob;
        }, notify, usePicker:false});
    } catch (error) { notify(error.message || 'The local video could not be saved.', true); }
    finally { busy = false; sync(); }
  };
  button.addEventListener('click', click);
  sync();
  return {sync, destroy() {
    disposed = true; observer.disconnect();
    button.removeEventListener('click', click);
    for (const player of players) for (const event of events) player.removeEventListener(event, sync);
    sync();
  }};
}
