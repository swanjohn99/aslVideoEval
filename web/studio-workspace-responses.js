import {createResponseLibraryDialog} from './classes-data/response-library-dialog.js';
import {library2Url} from './library-route.js';
import {hasPublicAnnotationContent, responsePlacementContent} from '../shared/classes-data/studio-records.js';

export function mountResponseLibrary({$, storage, current, canEdit, changed, report, signal}) {
  const add = $('editor-library');
  const save = $('feedback-save-library');
  const doc = add.ownerDocument;
  const dialog = doc.createElement('dialog');
  dialog.className = 'library2-picker';
  dialog.setAttribute('aria-label', 'Library2');
  const badge = doc.createElement('a');
  badge.className = 'button secondary';
  badge.textContent = '🔗 Linked · Open source';
  badge.target = '_blank';
  badge.rel = 'noopener';
  const detach = doc.createElement('button');
  detach.type = 'button';
  detach.textContent = 'Detach';
  badge.hidden = detach.hidden = true;
  add.after(badge, detach);

  let target, account, picker;
  const available = () => canEdit() && current() && !current().responseLibraryId;
  const active = () => Boolean(available() && current() === target && account && storage.user?.id === account);
  function open(select) {
    if (!available()) return;
    target = current();
    account = storage.user?.id;
    try {
      doc.body.append(dialog);
      picker ??= createResponseLibraryDialog({
        dialog, storage, library2: true,
        canWrite: active,
        canChoose: entry => active() && !entry.asset_id?.startsWith('local:'),
        onNotify: (message, error) => {
          if (message.startsWith('Saved') && active()) report(message, error);
        },
        onChoose(entry) {
          if (!active()) return;
          try {
            const content = responsePlacementContent(entry, target.id);
            if (hasPublicAnnotationContent(target) && !confirm('Replace this text and video? Timing and private notes will stay.')) return;
            target.content = content;
            if (entry.reuse_mode !== 'copy') target.responseLibraryId = entry.id;
            changed();
          } catch (error) { report(error.message, true); }
        }
      });
      picker.setUser();
      picker.open({select, initial: select ? null : {
        title: '',
        description: structuredClone(target.content.richText),
        asset_id: target.content.videos[0]?.assetId || null
      }});
    } catch (error) { report(error.message, true); }
  }
  add.onclick = () => open(true);
  save.onclick = () => open(false);
  detach.onclick = () => {
    if (!canEdit() || !current()?.responseLibraryId) return;
    delete current().responseLibraryId;
    changed();
  };
  signal.addEventListener('abort', () => {
    picker?.dispose();
    dialog.close();
    dialog.remove();
  });
  return {
    pending: () => dialog.open,
    update() {
      const entry = current();
      const id = entry?.responseLibraryId;
      badge.hidden = detach.hidden = !id;
      if (id) badge.href = library2Url + '&entry=' + encodeURIComponent(id);
      detach.disabled = !canEdit();
      add.disabled = !available();
      save.disabled = !available() || !hasPublicAnnotationContent(entry);
      add.title = id ? 'Detach before replacing linked content.' : 'Choose from Library2';
      save.title = id ? 'Detach to save a new copy.' : 'Save only text and video to Library2';
      if (id) {
        $('feedback-note').readOnly = true;
        $('editor-upload').disabled = $('editor-record').disabled = true;
      }
    }
  };
}
