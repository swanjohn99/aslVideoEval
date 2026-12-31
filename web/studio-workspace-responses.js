import {createResponseLibraryDialog} from './classes-data/response-library-dialog.js';
import {createLibraryCatalog} from './classes-data/library-catalog.js';
import {createLibraryMediaResolver} from './classes-data/library-pending-media.js';
import {runAddToLibrary} from './classes-data/library-copy.js';
import {allocateLibrary2Id, library2Url} from './library-route.js';
import {commentDisplayText, hasPublicAnnotationContent, responsePlacementContent} from '../shared/classes-data/studio-records.js';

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
  let saving = false;
  let copies, copyAccount;
  async function saveCopy() {
    if (saving || !available() || !hasPublicAnnotationContent(current())) return;
    const entry = current();
    const accountId = storage.user?.id;
    if (!accountId) return report('Sign in before saving to Library2.', true);
    const text = commentDisplayText(entry).replace(/\s+/gu, ' ');
    const label = entry.purpose === 'timedInstruction' ? 'Instruction' : 'Feedback';
    const source = {
      title: [...text].slice(0, 80).join('') || label + ' video · ' + new Date().toLocaleString(),
      description: structuredClone(entry.content.richText),
      asset_id: entry.content.videos[0]?.assetId || null
    };
    saving = save.disabled = true;
    try {
      if (!copies || copyAccount !== accountId) {
        copies?.close();
        copyAccount = accountId;
        copies = createLibraryCatalog({
          accountId,
          canExport: () => !signal.aborted && storage.user?.id === accountId && canEdit(),
          authorize: async () => !signal.aborted && storage.user?.id === accountId,
          resolveMedia: createLibraryMediaResolver({storage}),
          mediaStorage: storage
        });
      }
      await runAddToLibrary({
        catalog: copies, kind: 'response', source, options: {allocate: allocateLibrary2Id},
        successMessage: 'Copy saved to Library2.'
      });
    } catch {
      // The shared Classes action already showed the error toast.
    } finally {
      saving = false;
      if (!signal.aborted) save.disabled = !available() || !hasPublicAnnotationContent(current());
    }
  }

  function open() {
    if (!available()) return;
    target = current();
    account = storage.user?.id;
    try {
      doc.body.append(dialog);
      picker ??= createResponseLibraryDialog({
        dialog, storage, library2: true,
        canWrite: () => false,
        canChoose: entry => active() && !entry.asset_id?.startsWith('local:'),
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
      picker.open({select: true});
    } catch (error) { report(error.message, true); }
  }
  add.onclick = open;
  save.onclick = () => void saveCopy();
  detach.onclick = () => {
    if (!canEdit() || !current()?.responseLibraryId) return;
    delete current().responseLibraryId;
    changed();
  };
  signal.addEventListener('abort', () => {
    copies?.close();
    picker?.dispose();
    dialog.close();
    dialog.remove();
  });
  return {
    pending: () => saving || dialog.open,
    update() {
      const entry = current();
      const id = entry?.responseLibraryId;
      badge.hidden = detach.hidden = !id;
      if (id) badge.href = library2Url + '&entry=' + encodeURIComponent(id);
      detach.disabled = !canEdit();
      add.disabled = !available();
      save.disabled = saving || !available() || !hasPublicAnnotationContent(entry);
      add.title = id ? 'Detach before replacing linked content.' : 'Choose from Library2';
      save.title = id ? 'Detach to save a new copy.' : 'Save only text and video to Library2';
      if (id) {
        $('feedback-note').readOnly = true;
        $('editor-upload').disabled = $('editor-record').disabled = true;
      }
    }
  };
}
