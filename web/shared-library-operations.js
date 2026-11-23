// Shared, UI-independent library operations for unit and assignment libraries.
// These helpers never duplicate media: references remain references.
export const LIBRARY_EXPORT_VERSION = 1;

export function normalizedTags(entry) {
  const value = entry?.tags ?? [];
  return [...new Set((Array.isArray(value) ? value : String(value).split(','))
    .map(tag => String(tag).trim()).filter(Boolean))];
}

export function filterLibraryEntries(entries, {query = '', tags = [], favoritesOnly = false} = {}) {
  const needle = String(query).trim().toLocaleLowerCase();
  const selected = new Set(tags.map(tag => String(tag).toLocaleLowerCase()));
  return entries.filter(entry => {
    if (favoritesOnly && !entry.favorite) return false;
    const entryTags = normalizedTags(entry).map(tag => tag.toLocaleLowerCase());
    if (selected.size && !entryTags.some(tag => selected.has(tag))) return false;
    if (!needle) return true;
    const searchable = [entry.title, entry.description, ...entryTags].join(' ')
      .replace(/<[^>]*>/g, ' ').toLocaleLowerCase();
    return searchable.includes(needle);
  });
}

export function libraryTagCounts(entries) {
  const counts = new Map();
  for (const entry of entries) for (const tag of normalizedTags(entry)) {
    counts.set(tag, (counts.get(tag) || 0) + 1);
  }
  return [...counts].sort(([a], [b]) => a.localeCompare(b))
    .map(([tag, count]) => ({tag, count}));
}

// Remove embedded pictures, including picture containers and image-only links.
// Keep other rich text markup intact for subsequent sanitization by the editor.
export function stripEmbeddedImages(html = '') {
  return String(html)
    .replace(/<picture\b[^>]*>[\s\S]*?<\/picture\s*>/gi, '')
    .replace(/<img\b[^>]*>/gi, '')
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg\s*>/gi, '');
}

export function exportLibraryEntries(entries, {libraryType = 'unit', selectedIds = null} = {}) {
  const selected = selectedIds == null ? null : new Set(selectedIds.map(String));
  const records = entries.filter(entry => selected === null || selected.has(String(entry.id)))
    .map(entry => ({
      title: String(entry.title ?? '').trim(),
      tags: normalizedTags(entry),
      favorite: Boolean(entry.favorite),
      description: stripEmbeddedImages(entry.description ?? ''),
      asset_id: entry.asset_id ?? null
    }));
  return JSON.stringify({format: 'clipresponse-library', version: LIBRARY_EXPORT_VERSION,
    libraryType, entries: records}, null, 2);
}

// Preview only: caller must explicitly confirm and persist the returned records.
// Asset ids are accepted only when an existing asset resolver confirms them.
export function prepareLibraryImport(json, existingEntries, {
  libraryType = 'unit', onDuplicate = 'skip', resolveAsset = () => false
} = {}) {
  const parsed = typeof json === 'string' ? JSON.parse(json) : json;
  if (parsed?.format !== 'clipresponse-library' || parsed.version !== LIBRARY_EXPORT_VERSION
      || parsed.libraryType !== libraryType || !Array.isArray(parsed.entries))
    throw new Error('Unsupported library import file or library type');
  if (!['skip', 'update'].includes(onDuplicate)) throw new Error('Invalid duplicate policy');
  const byTitle = new Map(existingEntries.map(entry => [String(entry.title).trim().toLocaleLowerCase(), entry]));
  const incoming = new Set();
  const records = [], skipped = [], warnings = [];
  for (const raw of parsed.entries) {
    const title = String(raw?.title ?? '').trim();
    const key = title.toLocaleLowerCase();
    if (!title || incoming.has(key)) {
      skipped.push({title, reason: !title ? 'Missing title' : 'Duplicate within import'});
      continue;
    }
    incoming.add(key);
    const previous = byTitle.get(key);
    if (previous && onDuplicate === 'skip') {
      skipped.push({title, reason: 'Title already exists'});
      continue;
    }
    const description = stripEmbeddedImages(raw.description ?? '');
    const asset_id = raw.asset_id && resolveAsset(raw.asset_id) ? raw.asset_id : null;
    if (raw.asset_id && !asset_id) warnings.push({title, reason: 'Media reference unavailable'});
    if (!description.replace(/<[^>]*>/g, '').trim() && !asset_id) {
      skipped.push({title, reason: 'Entry requires description or available video'});
      continue;
    }
    records.push({...(previous || {}), title, description, tags: normalizedTags(raw),
      favorite: Boolean(raw.favorite), asset_id, importAction: previous ? 'update' : 'create'});
  }
  return {records, skipped, warnings};
}
