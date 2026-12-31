// Shared modal dialog for Save to Library and Add/Select from Library in Studio.
// Backed directly by the shared 'response' library catalog/workspace and inline editor.
import {button, el} from './views/controls.js';
import {createLibraryCatalog} from './library-catalog.js';
import {createLibraryMediaResolver} from './library-pending-media.js';
import {createResponseInlineEditor} from './response-inline-editor.js';
import {prepareLibraryEntryForCreation} from '../../shared/classes-data/library-model.js';
import {libraryDescriptionText, libraryTagCounts, rankLibraryEntries} from '../shared-library-operations.js';
import {libraryUrl,library2Url,allocateLibrary2Id,inResponseCollection} from '../library-route.js';

function createDialogShell(dialog) {
  const root = el('section', 'response-library-modal');
  root.setAttribute('aria-label', 'Teacher Response Library');

  const header = el('header', 'response-library-modal-header');
  const title = el('h2', '', 'Teacher Response Library');
  const openFullLink = el('a', 'secondary', 'Open full library ↗');
  openFullLink.href = libraryUrl('response');
  openFullLink.target = '_blank';
  openFullLink.rel = 'noopener';
  const closeBtn = button('×', () => {}, 'secondary');
  closeBtn.setAttribute('aria-label', 'Close Teacher Response Library');
  header.append(title, openFullLink, closeBtn);

  const statusEl = el('p', 'form-note');
  statusEl.setAttribute('role', 'status');
  statusEl.setAttribute('aria-live', 'polite');

  const controls = el('div', 'response-library-modal-controls');
  const searchInput = el('input');
  searchInput.type = 'search';
  searchInput.placeholder = 'Search feedback titles and text…';
  searchInput.autocomplete = 'off';
  searchInput.setAttribute('aria-label', 'Search feedback');
  const favBtn = button('☆ Favorites', () => {}, 'secondary');
  favBtn.setAttribute('aria-pressed', 'false');
  const newBtn = button('+ New feedback', () => {}, 'primary');
  controls.append(searchInput, favBtn, newBtn);

  const tagBar = el('div', 'teaching-library-tag-filters');
  const editorHost = el('div', 'response-library-modal-editor');
  editorHost.hidden = true;
  const listHost = el('div', 'response-library-modal-list');

  root.append(header, statusEl, controls, tagBar, editorHost, listHost);
  dialog.replaceChildren(root);
  return {root, closeBtn, statusEl, searchInput, favBtn, newBtn, tagBar, editorHost, listHost};
}

/**
 * @param {{
 *   library2?: boolean,
 *   dialog: HTMLDialogElement,
 *   storage: any,
 *   canWrite?: () => boolean,
 *   canChoose?: (entry: any) => boolean,
 *   onOpen?: () => void,
 *   onClose?: () => void,
 *   onChoose?: (entry: any) => void,
 *   onNotify?: (message: string, isError?: boolean) => void
 * }} options
 */
export function createResponseLibraryDialog({
  dialog,
  library2 = false,
  storage,
  canWrite = () => true,
  canChoose = () => true,
  onOpen,
  onClose,
  onChoose,
  onNotify = () => {}
}) {
  const ui = createDialogShell(dialog);
  if (library2) {
    ui.root.querySelector('h2').textContent = 'Library2';
    ui.root.querySelector('a').href = library2Url;
    ui.root.setAttribute('aria-label', 'Library2');
    ui.closeBtn.setAttribute('aria-label', 'Close Library2');
  }
  const visible = entry => inResponseCollection(entry, library2);
  let catalog = null;
  let catalogAccountId = null;
  let entries = [];
  let selecting = false;
  let favoritesOnly = false;
  const selectedTags = new Set();
  let activeEditor = null;
  let previewId = null;
  let pendingSave = false;

  function setStatus(message, isError = false) {
    ui.statusEl.textContent = message || '';
    ui.statusEl.classList.toggle('error', Boolean(isError));
    onNotify(message || '', Boolean(isError));
  }

  function ensureCatalog() {
    const accountId = storage?.user?.id || null;
    if (!accountId) throw new Error('Sign in before opening Teacher Response Library.');
    if (catalog && catalogAccountId === accountId) return catalog;
    catalog?.close();
    catalogAccountId = accountId;
    catalog = createLibraryCatalog({
      accountId,
      canWrite: () => false,
      canExport: () => Boolean(canWrite()),
      mediaStorage: storage,
      resolveMedia: createLibraryMediaResolver({storage})
    });
    return catalog;
  }

  function closeEditor({confirmDirty = true} = {}) {
    if (confirmDirty && activeEditor?.isDirty?.() && !confirm('Discard unsaved feedback changes?')) {
      return false;
    }
    activeEditor?.dispose?.();
    activeEditor = null;
    previewId = null;
    ui.editorHost.replaceChildren();
    ui.editorHost.hidden = true;
    return true;
  }

  function openInlineEditor(initialEntry, {readOnly = false, isNew = false} = {}) {
    if (pendingSave || !closeEditor()) return false;
    activeEditor = createResponseInlineEditor({
      entry: initialEntry,
      storage,
      readOnly,
      isNew,
      onNotify: setStatus,
      onCancel: () => {
        closeEditor({confirmDirty: false});
        if (library2 && !selecting) close();
        else renderList();
      },
      onSave: async fields => {
        if (!canWrite()) throw new Error('Feedback library is read-only.');
        pendingSave = true;
        try {
          const cat = ensureCatalog();
          const created = prepareLibraryEntryForCreation(fields, 'response', {allocate: library2 ? allocateLibrary2Id : undefined});
          const result = library2 && !fields.asset_id?.startsWith('local:')
            ? await cat.workspace('response').addCopy(created)
            : await cat.save(created);
          if (result?.status && !['pending','saved'].includes(result.status)) {
            throw result.error || Error('Check Library activity to resolve this save.');
          }
          closeEditor({confirmDirty: false});
          if (selecting || !library2) await refresh();
          setStatus(result?.status === 'pending' ? 'Saved locally. Waiting to sync.' : library2 ? 'Saved to Library2.' : 'Saved to Teacher Response Library.');
          if (library2 && !selecting) { refreshGeneration++; dialog.close(); }
        } finally {
          pendingSave = false;
        }
      }
    });
    previewId = initialEntry?.id || '__new__';
    ui.editorHost.replaceChildren(activeEditor.element);
    ui.editorHost.hidden = false;
    if (isNew) activeEditor.focusTitle();
    return true;
  }

  function renderTags() {
    ui.tagBar.replaceChildren();
    const counts = libraryTagCounts(entries);
    for (const {tag, count} of counts) {
      const active = selectedTags.has(tag);
      const btn = button(`${tag} (${count})`, () => {
        if (selectedTags.has(tag)) selectedTags.delete(tag);
        else selectedTags.add(tag);
        renderTags();
        renderList();
      }, active ? 'primary' : 'secondary');
      btn.setAttribute('aria-pressed', String(active));
      ui.tagBar.append(btn);
    }
  }

  function renderEntryRow(entry) {
    const row = el('article', 'response-library-modal-row');
    row.dataset.entryId = entry.id;
    const info = el('div', 'response-library-modal-info');
    const titleEl = el('strong', '', entry.title || 'Untitled');
    const summaryText = libraryDescriptionText(entry.description).trim();
    const snippet = el('p', 'form-note',
      [entry.asset_id ? 'Video attached' : '', summaryText.slice(0, 140)].filter(Boolean).join(' · ') || 'No text preview');
    info.append(titleEl, snippet);

    const actions = el('div', 'response-library-modal-actions');
    const previewBtn = button(previewId === entry.id ? 'Hide' : 'Preview', () => {
      if (previewId === entry.id) {
        closeEditor();
      } else {
        openInlineEditor(entry, {readOnly: true, isNew: false});
      }
      renderList();
    }, 'secondary');
    actions.append(previewBtn);

    if (selecting) {
      const selectBtn = button(library2 ? 'Use as Link' : 'Select', () => {
        if (!canChoose(entry) || !close()) return;
        onChoose?.(entry);
      }, 'primary');
      selectBtn.disabled = !canChoose(entry);
      selectBtn.dataset.testid = 'select-response-entry';
      if (library2) {
        selectBtn.disabled ||= !entry.revision;
        if (!entry.revision) selectBtn.title = 'Sync this entry before linking.';
        const copy = button('Use as Copy', () => {
          if (canChoose(entry) && close()) onChoose?.({...entry, reuse_mode: 'copy'});
        }, 'secondary');
        copy.disabled = !canChoose(entry);
        actions.append(copy);
      }
      actions.append(selectBtn);
    }
    row.append(info, actions);
    return row;
  }

  function renderList() {
    ui.favBtn.setAttribute('aria-pressed', String(favoritesOnly));
    ui.favBtn.textContent = favoritesOnly ? '★ Favorites' : '☆ Favorites';
    ui.newBtn.hidden = !canWrite();
    const {titleMatches, descriptionMatches} = rankLibraryEntries(entries, {
      query: ui.searchInput.value,
      tags: [...selectedTags],
      favoritesOnly
    });
    const visible = [...titleMatches, ...descriptionMatches];
    ui.listHost.replaceChildren();
    if (!visible.length) {
      ui.listHost.append(el('p', 'form-note', entries.length ? 'No matching feedback entries.' : 'No saved feedback entries yet.'));
      return;
    }
    for (const entry of visible) ui.listHost.append(renderEntryRow(entry));
  }

  let refreshGeneration=0;
  async function refresh() {
    const generation=++refreshGeneration;
    setStatus(library2 ? 'Loading Library2…' : 'Loading Teacher Response Library…');
    try {
      const cat = ensureCatalog();
      const current=()=>generation===refreshGeneration&&cat===catalog&&catalogAccountId===storage.user?.id;
      const cached=await cat.entries('response',{refresh:false});
      if(!current())return;
      entries=cached.filter(visible);
      renderTags();
      renderList();
      if(navigator.onLine===false){setStatus('Offline. Showing saved feedback.');return;}
      const fresh=await cat.entries('response',{refresh:true});
      if(!current())return;
      entries=fresh.filter(visible);
      renderTags();
      renderList();
      setStatus(entries.length ? `${entries.length} saved feedback ${entries.length === 1 ? 'entry' : 'entries'}.` : '');
    } catch (err) {
      if(generation!==refreshGeneration)return;
      setStatus('Unable to load Teacher Response Library: ' + (err?.message || err), true);
    }
  }

  function close({confirmDirty = true} = {}) {
    if (pendingSave || !closeEditor({confirmDirty})) return false;
    refreshGeneration++;
    if (onClose) onClose();
    else if (dialog.open) dialog.close();
    return true;
  }

  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  ui.closeBtn.addEventListener('click', () => close());
  ui.searchInput.addEventListener('input', () => renderList());
  ui.favBtn.addEventListener('click', () => {
    favoritesOnly = !favoritesOnly;
    renderList();
  });
  ui.newBtn.addEventListener('click', () => {
    if (!canWrite()) return;
    openInlineEditor({title: '', description: [], asset_id: null}, {readOnly: false, isNew: true});
    renderList();
  });

  return {
    open({select = false, initial = null} = {}) {
      ensureCatalog();
      selecting = Boolean(select);
      if (library2) {
        ui.listHost.hidden = ui.tagBar.hidden = ui.searchInput.parentElement.hidden = !selecting;
      }
      favoritesOnly = false;
      selectedTags.clear();
      ui.searchInput.value = '';
      closeEditor({confirmDirty: false});
      if (onOpen) onOpen();
      else if (!dialog.open) dialog.showModal();
      if (initial) {
        openInlineEditor(initial, {readOnly: !canWrite(), isNew: !initial.id});
      }
      renderTags();
      renderList();
      if (selecting || !library2) void refresh();
      else setStatus('Only your text and video will be saved.');
      return true;
    },
    close,
    dispose() {
      refreshGeneration++;
      closeEditor({confirmDirty: false});
      catalog?.close();
      catalog = null;
    },
    setUser() {
      if (catalog && catalogAccountId !== (storage?.user?.id || null)) {
        refreshGeneration++;
        catalog.close();
        catalog = null;
        catalogAccountId = null;
        entries = [];
      }
    },
    hasPendingWork: () => pendingSave || Boolean(activeEditor?.isDirty?.())
  };
}
