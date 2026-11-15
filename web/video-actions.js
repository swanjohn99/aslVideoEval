// Shared by teacher and student side panels. Download always saves a copy;
// neither cache entries nor the corresponding R2 object are removed.
export function videoActions({filename, getBlob, onReplace, onReRecord, notify = () => {}}) {
  const root = document.createElement('details');
  root.className = 'video-actions';
  const trigger = document.createElement('summary');
  trigger.textContent = '⋮';
  trigger.setAttribute('aria-label', `Video actions for ${filename}`);
  const download = document.createElement('button');
  download.type = 'button'; download.textContent = 'Download';
  const menu = document.createElement('div');
  menu.className = 'video-actions-menu';
  menu.append(download);
  if (onReplace) {
    const replace = document.createElement('button');
    replace.type = 'button'; replace.textContent = 'Replace';
    replace.onclick = event => {
      event.preventDefault(); event.stopPropagation();
      root.open = false;
      onReplace();
    };
    menu.append(replace);
  }
  if (onReRecord) {
    const rerecord = document.createElement('button');
    rerecord.type = 'button'; rerecord.textContent = 'Re-Record';
    rerecord.onclick = event => {
      event.preventDefault(); event.stopPropagation();
      root.open = false;
      onReRecord();
    };
    menu.append(rerecord);
  }
  root.append(trigger, menu);
  const close = () => {root.open = false;};
  root.addEventListener('click', event => event.stopPropagation());
  root.addEventListener('toggle', () => {
    if (root.open) for (const other of document.querySelectorAll('details.video-actions[open]')) if (other !== root) other.open = false;
  });
  root.addEventListener('keydown', event => {
    if (event.key === 'Escape') {event.preventDefault(); event.stopPropagation(); close(); trigger.focus();}
    if (event.key === 'ArrowDown' && event.target === trigger) {event.preventDefault(); event.stopPropagation(); root.open = true; download.focus();}
  });
  download.onclick = async event => {
    event.preventDefault(); event.stopPropagation();
    download.disabled = true;
    let writer;
    try {
      // Open the picker before awaiting cache/network work, while user activation
      // is still available. No source is changed if the picker is cancelled.
      const handle = typeof window.showSaveFilePicker === 'function'
        ? await window.showSaveFilePicker({suggestedName: filename}) : null;
      const blob = await getBlob();
      if (handle) {
        writer = await handle.createWritable();
        await writer.write(blob); await writer.close(); writer = null;
        notify(`${filename} saved. The cached copy is still available.`);
      } else {
        const url = URL.createObjectURL(blob), link = document.createElement('a');
        link.href = url; link.download = filename; link.hidden = true;
        document.body.append(link); link.click(); link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
        notify('Download started. The cached copy is still available.');
      }
      close();
    } catch (error) {
      await writer?.abort().catch(() => {});
      if (error.name !== 'AbortError') notify(error.message || 'The video could not be saved.', true);
    } finally {download.disabled = false;}
  };
  return root;
}

document.addEventListener('pointerdown', event => {
  for (const menu of document.querySelectorAll('details.video-actions[open]')) if (!menu.contains(event.target)) menu.open = false;
});
