// Download a copy of a video without removing local cache or its R2 object.
// The file picker must open in the original user gesture, before any async fetch.
export async function downloadVideo({filename, getBlob, notify = () => {}}) {
  let writer;
  try {
    const handle = typeof window.showSaveFilePicker === 'function'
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
