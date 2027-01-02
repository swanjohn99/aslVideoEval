import {createResponseLibraryDialog} from './classes-data/response-library-dialog.js';
import {createLibraryCatalog} from './classes-data/library-catalog.js';
import {createLibraryMediaResolver} from './classes-data/library-pending-media.js';
import {runAddToLibrary} from './classes-data/library-copy.js';
import {libraryUrl} from './library-route.js';
import {commentDisplayText, hasPublicAnnotationContent, responsePlacementContent} from '../shared/classes-data/studio-records.js';

export function mountResponseLibrary({$, storage, current, canEdit, changed, report, signal}) {
  const add = $('editor-library');
  const save = $('feedback-save-library');
  const doc = add.ownerDocument;
  const dialog = doc.createElement('dialog');
  dialog.className = 'feedback-picker';
  dialog.setAttribute('aria-label', 'Feedback Library');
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
  let catalog, catalogAccount;
  function feedbackCatalog(accountId) {
    if (catalog && catalogAccount === accountId) return catalog;
    catalog?.close();
    catalog = createLibraryCatalog({
      accountId,
      canExport: () => !signal.aborted && storage.user?.id === accountId && canEdit(),
      authorize: async () => !signal.aborted && storage.user?.id === accountId,
      resolveMedia: createLibraryMediaResolver({storage}),
      mediaStorage: storage
    });
    catalogAccount = accountId;
    return catalog;
  }

  async function saveCopy() {
    if (saving || !available() || !hasPublicAnnotationContent(current())) return;
    const entry = current();
    const accountId = storage.user?.id;
    if (!accountId) return report('Sign in before saving to Feedback Library.', true);
    const text = commentDisplayText(entry).replace(/\s+/gu, ' ');
    const label = entry.purpose === 'timedInstruction' ? 'Instruction' : 'Feedback';
    const source = {
      title: [...text].slice(0, 80).join('') || label + ' video · ' + new Date().toLocaleString(),
      description: structuredClone(entry.content.richText),
      asset_id: entry.content.videos[0]?.assetId || null
    };
    saving = save.disabled = true;
    try {
      await runAddToLibrary({
        catalog: feedbackCatalog(accountId), kind: 'response', source,
        successMessage: 'Copy saved to Feedback Library.'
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
    if (!account) return report('Sign in before opening Feedback Library.', true);
    try {
      doc.body.append(dialog);
      picker ??= createResponseLibraryDialog({
        dialog, storage,
        canChoose: entry => active() && !entry.asset_id?.startsWith('local:'),
        onChoose(entry) {
          if (!active()) return;
          try {
            const content = responsePlacementContent(entry, target.id);
            if (hasPublicAnnotationContent(target) && !confirm('Replace this text and video? The timestamp will stay the same.')) return;
            target.content = content;
            if (entry.reuse_mode !== 'copy') target.responseLibraryId = entry.id;
            changed();
          } catch (error) { report(error.message, true); }
        }
      });
      picker.open(feedbackCatalog(account));
    } catch (error) { report(error.message, true); }
  }
  function detachLinked() {
    if (!canEdit() || !current()?.responseLibraryId) return;
    delete current().responseLibraryId;
    changed();
  }
  add.onclick = open;
  save.onclick = () => void saveCopy();
  detach.onclick = detachLinked;
  signal.addEventListener('abort', () => {
    picker?.close();
    catalog?.close();
    dialog.remove();
  });
  const controls = {
    pending: () => Boolean(saving || dialog.open),
    update() {
      const entry = current();
      const id = entry?.responseLibraryId;
      badge.hidden = detach.hidden = !id;
      if (id) badge.href = libraryUrl('response') + '&entry=' + encodeURIComponent(id);
      detach.disabled = !canEdit();
      add.disabled = !available();
      save.disabled = saving || !available() || !hasPublicAnnotationContent(entry);
      add.title = id ? 'Detach before replacing linked content.' : 'Choose from Feedback Library';
      save.title = id ? 'Detach to save a new copy.' : 'Save only text and video to Feedback Library';
      if (id) {
        $('feedback-note').readOnly = true;
        $('editor-upload').disabled = $('editor-record').disabled = true;
      }
    }
  }; return controls;
} // mountResponseLibrary
