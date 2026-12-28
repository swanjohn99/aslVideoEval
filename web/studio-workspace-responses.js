import {createResponseLibraryDialog} from './classes-data/response-library-dialog.js';
import {flattenLessonText} from './assignment-lesson.js';

// Reuse the response dialog controller across Studio mounts.
const pickers = new WeakMap();

export function workspaceResponses(storage, canWrite, status) {
  const element = document.getElementById('shared-response-library-dialog');
  if (!(element instanceof HTMLDialogElement)) throw Error('Missing response library dialog.');
  const dialog = element;
  const notify = message => { status.textContent = message; };
  function open(initial, choose) {
    if (!canWrite()) {notify('Feedback is read-only and cannot be saved to the Library.'); return false;}
    try {
      let picker = pickers.get(dialog);
      if (!picker) {
        picker = {active: canWrite, choose: null, library: null};
        picker.library = createResponseLibraryDialog({
          dialog,
          storage,
          canWrite: () => picker.active(),
          onNotify: notify,
          onOpen: () => { if (!dialog.open) dialog.showModal(); },
          onClose: () => { if (dialog.open) dialog.close(); },
          canChoose: row => !String(row.asset_id || '').startsWith('local:'),
          onChoose: row => {
            if (picker.active()) picker.choose?.({...row, note: flattenLessonText(row.description).trim()});
          }
        });
        dialog.addEventListener('cancel', event => {
          event.preventDefault();
          picker.library.close();
        });
        picker.library.setUser();
        pickers.set(dialog, picker);
      }
      picker.active = canWrite;
      picker.choose = choose;
      picker.library.setUser();
      return picker.library.open({select: !!choose, initial}) !== false;
    } catch (error) {
      notify('Could not open Teacher Response Library: ' + (error?.message || error));
      return false;
    }
  }
  return {
    choose: callback => open(null, callback),
    save: (clip, note) => {
      if (!clip?.asset_id) {notify('Attach a feedback video before saving to the Library.'); return false;}
      if (String(clip.asset_id).startsWith('local:')) {notify('Wait for the feedback video to finish synchronizing before saving to the Library.'); return false;}
      return open({
        title: clip.title || '',
        asset_id: clip.asset_id,
        description: note ? [{type: 'p', children: [{type: 'text', text: note}]}] : []
      }, null);
    },
    busy: () => dialog.open || Boolean(pickers.get(dialog)?.library?.hasPendingWork?.())
  };
}
