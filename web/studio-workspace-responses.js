import {createStandaloneResponseRequest} from './response-library-adapter.js';
import {createTeachingLibrary} from './teaching-library.js';
import {flattenLessonText} from './assignment-lesson.js';

// The response picker owns document-level listeners. Reuse it across Studio mounts.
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
        picker = {};
        const request = createStandaloneResponseRequest({
          request:(path, options = {}) => {
            if (!picker.active()) throw Error('The Studio editor is closed.');
            return storage.request(path, {...options, headers:{'Content-Type':'application/json', ...options.headers}});
          },
          onWorkspace:data => {
            for (const asset of data.assets || []) storage.records.set(asset.id, asset);
          }
        });
        picker.active = canWrite;
        picker.library = createTeachingLibrary({
          request, storage, notify, pendingNamespace:'response',
          onOpen:() => { if (!dialog.open) dialog.showModal(); },
          onClose:() => { if (dialog.open) dialog.close(); },
          canChoose:row => !row.job_id && !String(row.asset_id || '').startsWith('local:'),
          onChoose:row => {
            if (picker.active()) picker.choose?.({...row,note:flattenLessonText(row.description).trim()});
          }
        });
        dialog.append(document.getElementById('teaching-library-page'));
        dialog.addEventListener('cancel', event => {
          event.preventDefault();
          picker.library.close();
        });
        dialog.addEventListener('close', () => {
          const page = document.getElementById('teaching-library-page');
          if (!dialog.open && page && !page.hidden) picker.library.close({navigate:false});
        });
        picker.library.setUser();
        pickers.set(dialog, picker);
      }
      picker.active = canWrite;
      picker.choose = choose;
      return picker.library.open('response', {select:!!choose, navigate:false, initial}) !== false;
    } catch (error) {
      notify('Could not open Teacher Response Library: ' + (error?.message || error));
      return false;
    }
  }
  return {
    choose:callback => open(null, callback),
    save:(clip,note) => {
      if (!clip?.asset_id) {notify('Attach a feedback video before saving to the Library.'); return false;}
      if (String(clip.asset_id).startsWith('local:')) {notify('Wait for the feedback video to finish synchronizing before saving to the Library.'); return false;}
      return open({title:clip.title || '',asset_id:clip.asset_id,
        description:note ? [{type:'p',children:[{type:'text',text:note}]}] : []}, null);
    },
    busy:() => dialog.open || pickers.get(dialog)?.library.hasPendingWork()
  };
}
