import {matchesTagsAndFavorite} from './collection-tag-model.js';
// Shared, UI-independent library operations for unit and assignment libraries.
// These helpers never duplicate media: references remain references.
export const LIBRARY_EXPORT_VERSION = 2;

const richTypes = new Set(['p','strong','em','u','ul','ol','li']);
// Clone the editor's safe node format, retaining formatting but no image data.
export function libraryDescriptionWithoutImages(description = []) {
  if (typeof description === 'string')
    return description ? [{type:'p',children:[{type:'text',text:description}]}] : [];
  if (!Array.isArray(description) || JSON.stringify(description).length > 300000)
    throw new Error('Invalid or oversized library description.');
  let count=0;
  const visit=(nodes,depth=0)=>{
    if(depth>12)throw new Error('Description nesting is too deep.');
    return nodes.flatMap(node=>{
      if(++count>3000 || !node || typeof node!=='object' || Array.isArray(node))
        throw new Error('Invalid description content.');
      if(node.type==='img')return [];
      if(node.type==='attachment')throw new Error('Library folder transfer does not yet support attached files. Remove attachments or use the in-app Library copy feature.');
      if(node.type==='text' && typeof node.text==='string' && node.text.length<=10000)
        return [{type:'text',text:node.text}];
      if(node.type==='br')return [{type:'br'}];
      if(richTypes.has(node.type) && Array.isArray(node.children))
        return [{type:node.type,children:visit(node.children,depth+1)}];
      throw new Error('Unsupported description formatting.');
    });
  };
  return visit(description);
}

export const libraryDescriptionText = value => Array.isArray(value)
  ? value.map(node=>node?.type==='text'?node.text:node?.type==='attachment'?node.name:libraryDescriptionText(node?.children)).join(' ')
  : typeof value==='string'?value:'';

export function normalizedTags(entry) {
  const value = entry?.tags ?? [];
  return [...new Set((Array.isArray(value) ? value : String(value).split(','))
    .map(tag => String(tag).trim()).filter(Boolean))];
}

export function rankLibraryEntries(entries, {query = '', tags = [], favoritesOnly = false, searchTags = false} = {}) {
  const needle=String(query).trim().toLocaleLowerCase();
  const exact=[],partial=[],descriptionMatches=[];
  for(const entry of entries){
    const entryTags=normalizedTags(entry);
    if(!matchesTagsAndFavorite({...entry,tags:entryTags},{tags,favoritesOnly}))continue;
    const title=String(entry.title??'').trim().toLocaleLowerCase();
    if(!needle||title===needle)exact.push(entry);
    else if(title.includes(needle)||(searchTags&&entryTags.some(tag=>tag.toLocaleLowerCase().includes(needle))))partial.push(entry);
    else if(libraryDescriptionText(entry.description).toLocaleLowerCase().includes(needle))descriptionMatches.push(entry);
  }
  return {titleMatches:[...exact,...partial],descriptionMatches};
}
export function filterLibraryEntries(entries,options={}){
  const {titleMatches,descriptionMatches}=rankLibraryEntries(entries,options);
  return [...titleMatches,...descriptionMatches];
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
      description: libraryDescriptionWithoutImages(entry.description ?? []),
      ...(libraryType==='assignment'?{assignment:entry.assignment||{}}:{}),
      asset_id: entry.asset_id ?? null,
      ...(entry.media_file ? {media_file:entry.media_file} : {})
    }));
  if(records.length>1000)throw new Error('Export at most 1,000 entries in one library folder.');
  const json=JSON.stringify({format: 'clipresponse-library', version: LIBRARY_EXPORT_VERSION,
    libraryType, entries: records}, null, 2);
  if(new TextEncoder().encode(json).byteLength>10*1024*1024)
    throw new Error('Library catalog must be at most 10 MB.');
  return json;
}

// Preview only: caller must explicitly confirm and persist the returned records.
// Asset ids are accepted only when an existing asset resolver confirms them.
export function prepareLibraryImport(json, existingEntries, {
  libraryType = 'unit', onDuplicate = 'skip', resolveAsset = () => false,
  resolveMedia = () => false
} = {}) {
  if(typeof json==='string' && json.length>10*1024*1024)throw new Error('Library catalog must be at most 10 MB.');
  const parsed = typeof json === 'string' ? JSON.parse(json) : json;
  if (parsed?.format !== 'clipresponse-library' || ![1,LIBRARY_EXPORT_VERSION].includes(parsed.version)
      || parsed.libraryType !== libraryType || !Array.isArray(parsed.entries) || parsed.entries.length>1000)
    throw new Error('Unsupported library import file or library type');
  if (!['skip', 'update'].includes(onDuplicate)) throw new Error('Invalid duplicate policy');
  const byTitle = new Map(existingEntries.map(entry => [String(entry.title).trim().toLocaleLowerCase(), entry]));
  const incoming = new Set();
  const records = [], skipped = [], warnings = [];
  for (const raw of parsed.entries) {
    const title = String(raw?.title ?? '').trim();
    const key = title.toLocaleLowerCase();
    if (!title || title.length>200 || incoming.has(key)) {
      skipped.push({title, reason: !title ? 'Missing title' : title.length>200 ? 'Title is too long' : 'Duplicate within import'});
      continue;
    }
    incoming.add(key);
    const previous = byTitle.get(key);
    if (previous && onDuplicate === 'skip') {
      skipped.push({title, reason: 'Title already exists'});
      continue;
    }
    const description = libraryDescriptionWithoutImages(raw.description ?? []);
    const tags=normalizedTags(raw);
    if(tags.length>12 || tags.some(tag=>tag.length>60)){
      skipped.push({title,reason:'Use up to 12 tags of at most 60 characters'});continue;
    }
    const asset_id = raw.asset_id && resolveAsset(raw.asset_id) ? raw.asset_id : null;
    const media_file=typeof raw.media_file==='string' && /^media\/[a-zA-Z0-9_.-]+$/.test(raw.media_file)
      && !raw.media_file.includes('..') && resolveMedia(raw.media_file) ? raw.media_file : null;
    if ((raw.asset_id || raw.media_file) && !asset_id && !media_file) warnings.push({title, reason: 'Media reference unavailable'});
    if (!libraryDescriptionText(description).trim() && !asset_id && !media_file) {
      skipped.push({title, reason: 'Entry requires description or available video'});
      continue;
    }
    records.push({...(previous || {}), title, description, tags,
      assignment:libraryType==='assignment'&&parsed.version>=2&&raw.assignment&&typeof raw.assignment==='object'?raw.assignment:{},
      favorite: Boolean(raw.favorite), asset_id, media_file, importAction: previous ? 'update' : 'create'});
  }
  return {records, skipped, warnings};
}
