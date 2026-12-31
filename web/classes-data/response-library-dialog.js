import {createLibraryPicker,pickerRow} from './library-picker.js';
// Selection only. Studio saves directly through the Classes copy action.
import {button, el} from './views/controls.js';
import {createResponseInlineEditor} from './response-inline-editor.js';
import {libraryDescriptionText, libraryTagCounts, rankLibraryEntries} from '../shared-library-operations.js';
import {libraryUrl} from '../library-route.js';

function createDialogShell(dialog) {
  const root = el('section', 'response-library-modal');
  root.setAttribute('aria-label', 'Feedback Library');

  const closeBtn = button('×', () => {}, 'secondary');
  closeBtn.setAttribute('aria-label', 'Close Feedback Library');

  const statusEl = el('p', 'form-note');
  statusEl.setAttribute('role', 'status');
  statusEl.setAttribute('aria-live', 'polite');

  const searchInput = el('input');
  searchInput.type = 'search';
  searchInput.placeholder = 'Search feedback titles and text…';
  searchInput.autocomplete = 'off';
  searchInput.setAttribute('aria-label', 'Search feedback');
  const favBtn = button('☆ Favorites', () => {}, 'secondary');
  favBtn.setAttribute('aria-pressed', 'false');

  const tagBar = el('div', 'teaching-library-tag-filters');
  const editorHost = el('div', 'response-library-modal-editor');
  editorHost.hidden = true;
  const listHost = el('div', 'response-library-modal-list');

  dialog.replaceChildren(root);
  return {root, closeBtn, statusEl, searchInput, favBtn, tagBar, editorHost, listHost};
}

export function createResponseLibraryDialog({dialog, storage, canChoose, onChoose}) {
  const ui = createDialogShell(dialog);
  const layout = createLibraryPicker({
    dialog, root:ui.root, heading:'Feedback Library', url:libraryUrl('response'),
    search:ui.searchInput, favorites:ui.favBtn, extra:null, filters:ui.tagBar,
    status:ui.statusEl, list:ui.listHost, close:ui.closeBtn, preview:ui.editorHost,
    back:()=>closeEditor()
  });
  let entries = [];
  let favoritesOnly = false;
  const selectedTags = new Set();
  let activeEditor = null;

  function setStatus(message, isError = false) {
    ui.statusEl.textContent = message || '';
    ui.statusEl.classList.toggle('error', Boolean(isError));
  }

  function closeEditor() {
    activeEditor?.dispose();
    activeEditor = null;
    ui.editorHost.replaceChildren();
    ui.editorHost.hidden = true;
    layout.hide();
  }

  function showPreview(entry) {
    closeEditor();
    activeEditor = createResponseInlineEditor({
      entry, storage, readOnly: true, onNotify: setStatus,
      onCancel: closeEditor
    });
    ui.editorHost.replaceChildren(activeEditor.element);
    ui.editorHost.hidden = false;
    ui.editorHost.classList.add('lp-readonly');
    layout.show(entry.id, entry.title);
  }

  function renderTags() {
    const all = button('All (' + entries.length + ')', () => {
      favoritesOnly=false;
      selectedTags.clear();
      renderList();
    });
    all.setAttribute('aria-pressed',String(!favoritesOnly && !selectedTags.size));
    ui.tagBar.replaceChildren(all);
    const counts = libraryTagCounts(entries);
    for (const {tag, count} of counts) {
      const active = selectedTags.has(tag);
      const btn = button(`${tag} (${count})`, () => {
        if (selectedTags.has(tag)) selectedTags.delete(tag);
        else selectedTags.add(tag);
        renderList();
      }, active ? 'primary' : 'secondary');
      btn.setAttribute('aria-pressed', String(active));
      ui.tagBar.append(btn);
    }
  }

  function renderEntryRow(entry) {
    const summary = [entry.asset_id ? 'Video' : '',libraryDescriptionText(entry.description).trim().slice(0,140)]
      .filter(Boolean).join(' · ');
    function choose(mode) {
      if (!canChoose(entry) || (mode === 'link' && !entry.revision)) return;
      close();
      onChoose({...entry, reuse_mode: mode});
    }
    return pickerRow({entry,title:entry.title || 'Untitled',summary,kind:entry.asset_id?'video':'note',
      disabled:!canChoose(entry),onChoose:choose,
      onPreview:()=>showPreview(entry)});
  }

  function renderList() {
    renderTags();
    ui.favBtn.setAttribute('aria-pressed', String(favoritesOnly));
    ui.favBtn.textContent = favoritesOnly ? '★ Favorites' : '☆ Favorites';
    const {titleMatches, descriptionMatches} = rankLibraryEntries(entries, {
      query: ui.searchInput.value,
      tags: [...selectedTags],
      favoritesOnly
    });
    const visible = [...titleMatches, ...descriptionMatches];
    ui.listHost.replaceChildren(...visible.map(renderEntryRow));
    layout.sync();
    if (!visible.length) {
      ui.listHost.append(el('p', 'form-note', entries.length ? 'No matching feedback entries.' : 'No saved feedback entries yet.'));
    }
  }

  let refreshGeneration=0;
  async function refresh(catalog) {
    const generation=++refreshGeneration;
    const accountId=storage.user.id;
    const current=()=>generation===refreshGeneration&&accountId===storage.user?.id;
    setStatus('Loading Feedback Library…');
    try {
      const cached=await catalog.entries('response',{refresh:false});
      if(!current())return;
      entries=cached;
      renderList();
      if(navigator.onLine===false){setStatus('Offline. Showing saved feedback.');return;}
      const fresh=await catalog.entries('response',{refresh:true});
      if(!current())return;
      entries=fresh;
      renderList();
      setStatus(entries.length ? `${entries.length} saved feedback ${entries.length === 1 ? 'entry' : 'entries'}.` : '');
    } catch (err) {
      if(!current())return;
      setStatus('Unable to load Feedback Library: ' + (err?.message || err), true);
    }
  }

  function close() {
    refreshGeneration++;
    closeEditor();
    if (dialog.open) dialog.close();
  }

  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  ui.closeBtn.addEventListener('click', () => close());
  ui.searchInput.addEventListener('input', () => renderList());
  ui.favBtn.addEventListener('click', () => {
    favoritesOnly = !favoritesOnly;
    renderList();
  });

  return {
    open(catalog) {
      entries = [];
      favoritesOnly = false;
      selectedTags.clear();
      ui.searchInput.value = '';
      closeEditor();
      if (!dialog.open) dialog.showModal();
      renderList();
      void refresh(catalog);
      return true;
    },
    close
  };
}
