// Shared optional duplicate detection and preview dialog for ZIP imports
// across all five libraries (Class, Unit, Lesson, Assignment, Response).
import {CHUNK_BYTES, DIGEST_ALG, hashChunk, computeContentFingerprint} from '../shared/media-fingerprint.js';
import {MAX_ATTACHMENT_BYTES, MAX_VIDEO_BYTES} from './library-zip.js';
import {canonicalJson} from '../shared/classes-data/contracts.js';

const SAFE_MEDIA_PATH = /^media\/[a-zA-Z0-9_.-]+$/;
const SAFE_ATTACHMENT_PATH = /^attachments\/[a-zA-Z0-9_.-]+$/;

export function normalizeTitleKey(title) {
  return String(title || '').trim().toLocaleLowerCase();
}

export async function fingerprintBlob(blob) {
  if (!(blob instanceof Blob) || !blob.size) return null;
  const partHashes = [];
  for (let offset = 0; offset < blob.size; offset += CHUNK_BYTES) {
    const chunk = new Uint8Array(await blob.slice(offset, offset + CHUNK_BYTES).arrayBuffer());
    partHashes.push(await hashChunk(chunk));
  }
  const digest = await computeContentFingerprint({totalBytes: blob.size, partHashes});
  return `fp:${DIGEST_ALG}:${digest}:${blob.size}`;
}

async function lookupStoreFingerprint(id, {store, owner, aliasIndex}) {
  const mediaKey = id.startsWith('local:') ? id.slice(6) : id;
  let media = store.getMedia ? await store.getMedia(mediaKey, owner) : null;
  if (!media && !id.startsWith('local:') && aliasIndex) {
    const map = await aliasIndex();
    const mediaId = map.get(id);
    if (mediaId && store.getMedia) media = await store.getMedia(mediaId, owner);
  }
  if (!media) return null;
  if (media.digest && media.size) return `fp:${media.digestAlg || DIGEST_ALG}:${media.digest}:${media.size}`;
  if (store.fingerprintMedia) {
    try {
      const fp = await store.fingerprintMedia(media.id, owner);
      if (fp?.digest && fp?.size) return `fp:${fp.digestAlg || DIGEST_ALG}:${fp.digest}:${fp.size}`;
    } catch {
      return null;
    }
  }
  return null;
}

function recordDigest(record) {
  if (!record?.digest || !record?.size) return null;
  return `fp:${record.digestAlg || DIGEST_ALG}:${record.digest}:${record.size}`;
}

async function readBlobFingerprint(readBlob) {
  if (typeof readBlob !== 'function') return null;
  try { return await fingerprintBlob(await readBlob()); }
  catch { return null; }
}

export function createLocalMediaFingerprinter({storage} = {}) {
  const videoCache = new Map();
  const attachmentCache = new Map();
  let aliasMapPromise = null;
  const getAliasIndex = (store, owner) => {
    if (!store?.listAssetAliases) return null;
    if (!aliasMapPromise) {
      aliasMapPromise = store.listAssetAliases(owner).then(aliases => {
        const map = new Map();
        for (const row of aliases || []) {
          if (row?.assetId && row?.mediaId && !map.has(row.assetId)) map.set(row.assetId, row.mediaId);
        }
        return map;
      });
    }
    return aliasMapPromise;
  };

  async function resolveFingerprint(id, cache, readBlob) {
    if (typeof id !== 'string' || !id) return null;
    if (cache.has(id)) return cache.get(id);
    const fromRecord = recordDigest(storage?.records?.get?.(id));
    if (fromRecord) { cache.set(id, fromRecord); return fromRecord; }
    const session = storage?.mediaSession;
    const owner = storage?.user?.id;
    let fp;
    if (session?.store && owner) {
      await session.ready;
      fp = await lookupStoreFingerprint(id, {
        store: session.store,
        owner,
        aliasIndex: session.store.listAssetAliases ? () => getAliasIndex(session.store, owner) : null
      });
    }
    if (!fp) fp = await readBlobFingerprint(readBlob);
    const result = fp || `ref:${id}`;
    cache.set(id, result);
    return result;
  }

  return {
    video: id => resolveFingerprint(id, videoCache, storage?.videoBlob ? () => storage.videoBlob(id) : null),
    attachment: node => resolveFingerprint(node?.id, attachmentCache, storage?.attachmentBlob ? () => storage.attachmentBlob(node) : null)
  };
}

export function createArchiveMediaFingerprinter(archive) {
  const cache = new Map();
  async function resolvePath(path, pattern, maxBytes) {
    if (typeof path !== 'string' || !pattern.test(path) || !archive?.has?.(path)) return null;
    if (cache.has(path)) return cache.get(path);
    const blob = await archive.readBlob(path, {maxBytes});
    const fp = await fingerprintBlob(blob);
    cache.set(path, fp);
    return fp;
  }
  return {
    video: path => resolvePath(path, SAFE_MEDIA_PATH, MAX_VIDEO_BYTES),
    attachment: node => resolvePath(node?.id, SAFE_ATTACHMENT_PATH, MAX_ATTACHMENT_BYTES)
  };
}

async function normalizeRichNode(node, fingerprinter) {
  if (Array.isArray(node)) {
    const out = [];
    for (const child of node) out.push(await normalizeRichNode(child, fingerprinter));
    return out;
  }
  if (!node || typeof node !== 'object') return node;
  if (node.type === 'attachment') {
    return {
      type: 'attachment',
      name: String(node.name || '').trim(),
      media: await fingerprinter.attachment(node)
    };
  }
  const out = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === 'id' || key === 'created_at' || key === 'updated_at') continue;
    out[key] = await normalizeRichNode(value, fingerprinter);
  }
  return out;
}

async function normalizeComment(comment, fingerprinter) {
  if (!comment || typeof comment !== 'object') return null;
  const videoRef = comment.local_id || comment.asset_id || null;
  return {
    body: String(comment.body || '').trim(),
    comment_kind: comment.comment_kind || null,
    timestamp_ms: Number.isFinite(comment.timestamp_ms) ? comment.timestamp_ms : null,
    rich_text: await normalizeRichNode(comment.rich_text || [], fingerprinter),
    video: videoRef ? await fingerprinter.video(videoRef) : null
  };
}

function normalizeQuiz(quiz) {
  if (!quiz || typeof quiz !== 'object') return null;
  const questions = Array.isArray(quiz.questions)
    ? quiz.questions.map(q => {
        const {id: _id, ...rest} = q || {};
        return rest;
      })
    : [];
  return {
    written_response_enabled: Boolean(quiz.written_response_enabled),
    questions
  };
}

async function normalizeStudioRecord(record, fingerprinter, commentPositions, videoPositions) {
  const {id: _id, owner: _owner, authorId: _authorId, authorRole: _authorRole,
    authorName: _authorName, createdAt: _createdAt, updatedAt: _updatedAt,
    parentId, videoInstanceId, content, ...fields} = record;
  const videos = [];
  for (const {instanceId: _instanceId, assetId, ...placement} of content.videos) {
    videos.push({...placement, media: await fingerprinter.video(assetId)});
  }
  return {
    ...fields,
    parentId: commentPositions.get(parentId) ?? null,
    videoInstanceId: videoPositions.get(videoInstanceId) ?? null,
    content: {richText: await normalizeRichNode(content.richText, fingerprinter), videos}
  };
}

function indexRecordPositions(sourceComments) {
  const commentPositions = new Map();
  const videoPositions = new Map();
  for (const [index, comment] of sourceComments.entries()) {
    if (comment?.id) commentPositions.set(comment.id, index);
    for (const [position, video] of (comment?.content?.videos || []).entries()) {
      videoPositions.set(video.instanceId, [index, position]);
    }
  }
  return {commentPositions, videoPositions};
}

async function normalizeItem(item, fingerprinter) {
  const videoRef = item.local_id || item.asset_id || null;
  const sourceComments = Array.isArray(item.comments) ? item.comments : [];
  const {commentPositions, videoPositions} = indexRecordPositions(sourceComments);
  const comments = [];
  for (const comment of sourceComments) {
    comments.push(comment?.content
      ? await normalizeStudioRecord(comment, fingerprinter, commentPositions, videoPositions)
      : await normalizeComment(comment, fingerprinter));
  }
  const annotations = [];
  for (const annotation of item.annotations || []) {
    annotations.push(await normalizeStudioRecord(annotation, fingerprinter, commentPositions, videoPositions));
  }
  return {
    type: item.type || item.library_type || 'lesson',
    title: String(item.title || '').trim(),
    description: await normalizeRichNode(item.description ?? null, fingerprinter),
    video: videoRef ? await fingerprinter.video(videoRef) : null,
    comments,
    annotations,
    assessment: item.assessment || null,
    expected_response_format: item.expected_response_format || null,
    quiz: normalizeQuiz(item.quiz)
  };
}

async function normalizeUnit(unit, fingerprinter) {
  const items = [];
  for (const child of Array.isArray(unit.items || unit.content_items) ? (unit.items || unit.content_items) : []) {
    items.push(await normalizeItem(child, fingerprinter));
  }
  return {
    title: String(unit.title || '').trim(),
    items
  };
}

function normalizeTags(tags) {
  if (!Array.isArray(tags)) return [];
  return [...new Set(tags.map(t => typeof t === 'string' ? t.trim() : String(t?.name || '').trim()).filter(Boolean))].sort();
}

export async function normalizeLibraryEntryForComparison(entry, fingerprinter) {
  if (!entry || typeof entry !== 'object') return canonicalJson(null);
  const kind = entry.library_type || null;
  const base = {
    library_type: kind,
    title: String(entry.title || '').trim(),
    tags: normalizeTags(entry.tags),
    favorite: Boolean(entry.favorite)
  };
  if (kind === 'class') {
    base.units = [];
    for (const unit of Array.isArray(entry.units) ? entry.units : []) {
      base.units.push(await normalizeUnit(unit, fingerprinter));
    }
    return canonicalJson(base);
  }
  if (kind === 'unit') {
    base.items = [];
    for (const item of Array.isArray(entry.items || entry.content_items) ? (entry.items || entry.content_items) : []) {
      base.items.push(await normalizeItem(item, fingerprinter));
    }
    return canonicalJson(base);
  }
  const leaf = await normalizeItem({...entry, type: kind || entry.type || 'lesson'}, fingerprinter);
  return canonicalJson({...base, ...leaf});
}

function withLibraryType(entry, libraryType) {
  return libraryType && !entry?.library_type ? {...entry, library_type: libraryType} : entry;
}

function classifyArchiveEntry(seenByTitle, key, sig) {
  const existingSigs = seenByTitle.get(key);
  if (existingSigs?.has(sig)) return 'identical';
  if (existingSigs?.size) {
    existingSigs.add(sig);
    return 'same_title_different_content';
  }
  seenByTitle.set(key, new Set([sig]));
  return 'new';
}

async function indexExistingEntriesByTitle({existingEntries, archiveTitleCounts, resolveExistingEntry, libraryType, localFp}) {
  const seenByTitle = new Map();
  for (const rawExisting of existingEntries) {
    const rawKey = normalizeTitleKey(rawExisting?.title);
    if (!archiveTitleCounts.has(rawKey)) continue;
    const prepared = withLibraryType(await resolveExistingEntry(rawExisting), libraryType);
    const key = normalizeTitleKey(prepared?.title);
    if (!archiveTitleCounts.has(key)) continue;
    const sig = await normalizeLibraryEntryForComparison(prepared, localFp);
    if (!seenByTitle.has(key)) seenByTitle.set(key, new Set());
    seenByTitle.get(key).add(sig);
  }
  return seenByTitle;
}

export async function analyzeLibraryZipDuplicates({
  archiveEntries = [],
  existingEntries = [],
  archive = null,
  storage = null,
  libraryType = null,
  resolveExistingEntry = async entry => entry
} = {}) {
  const localFp = createLocalMediaFingerprinter({storage});
  const archiveFp = createArchiveMediaFingerprinter(archive);
  const archiveTitleCounts = new Map();
  for (const raw of archiveEntries) {
    const key = normalizeTitleKey(raw?.title);
    archiveTitleCounts.set(key, (archiveTitleCounts.get(key) || 0) + 1);
  }
  const seenByTitle = await indexExistingEntriesByTitle({
    existingEntries,
    archiveTitleCounts,
    resolveExistingEntry,
    libraryType,
    localFp
  });

  const items = [];
  const counts = {total: archiveEntries.length, newEntries: 0, identical: 0, sameTitleDifferentContent: 0};

  for (const [index, raw] of archiveEntries.entries()) {
    const prepared = withLibraryType(raw, libraryType);
    const key = normalizeTitleKey(prepared?.title);
    const status = !seenByTitle.has(key) && (archiveTitleCounts.get(key) || 0) <= 1
      ? 'new'
      : classifyArchiveEntry(
        seenByTitle,
        key,
        await normalizeLibraryEntryForComparison(prepared, archiveFp)
      );
    if (status === 'identical') counts.identical++;
    else if (status === 'same_title_different_content') counts.sameTitleDifferentContent++;
    else counts.newEntries++;
    items.push({index, title: String(prepared?.title || '').trim(), status});
  }

  return {
    items,
    counts,
    selectedIndices({skipIdentical = true} = {}) {
      return items
        .filter(item => !skipIdentical || item.status !== 'identical')
        .map(item => item.index);
    }
  };
}

export function selectLibraryImportEntries(preview, decision) {
  const selectedIndices = preview.duplicates
    ? preview.duplicates.selectedIndices({skipIdentical: decision.skipIdentical})
    : preview.entries.map((_, index) => index);
  return {
    selectedIndices,
    skippedCount: preview.entries.length - selectedIndices.length
  };
}

function previewSummaryText({heading, preview, counts}) {
  return [
    `Import into ${heading}?`,
    `${counts.newEntries} new; ${counts.identical} identical; ${counts.sameTitleDifferentContent} matching title with different content.`,
    `${preview.videos} videos; ${preview.attachments} attachments.`
  ].join('\n');
}

export function confirmLibraryZipImport({heading, preview, duplicates}) {
  const counts = duplicates?.counts || {
    total: preview.entries.length,
    newEntries: preview.entries.length,
    identical: 0,
    sameTitleDifferentContent: 0
  };
  const canShowDialog = typeof document !== 'undefined' &&
    typeof document.createElement === 'function' &&
    Boolean(document.body?.append);
  const probe = canShowDialog ? document.createElement('dialog') : null;
  const isNativeDialog = Boolean(probe && typeof probe.showModal === 'function' &&
    typeof globalThis.HTMLDialogElement === 'function' && probe instanceof globalThis.HTMLDialogElement);
  if (!isNativeDialog) {
    const confirmFn = typeof globalThis.window?.confirm === 'function'
      ? globalThis.window.confirm
      : typeof globalThis.confirm === 'function'
        ? globalThis.confirm
        : null;
    const ok = confirmFn ? confirmFn(previewSummaryText({heading, preview, counts})) : true;
    return Promise.resolve({confirmed: Boolean(ok), skipIdentical: true});
  }

  return new Promise(resolve => {
    const dialog = probe;
    dialog.className = 'library-import-preview-dialog';
    dialog.setAttribute('data-testid', 'library-import-preview-dialog');

    const form = document.createElement('form');
    form.method = 'dialog';

    const title = document.createElement('h2');
    title.textContent = `Import into ${heading}`;

    const summary = document.createElement('p');
    summary.setAttribute('data-testid', 'library-import-preview-summary');
    summary.textContent = `${counts.newEntries} new, ${counts.identical} identical, ${counts.sameTitleDifferentContent} matching title with different content.`;

    const media = document.createElement('p');
    media.className = 'form-note';
    media.textContent = `${preview.videos} videos; ${preview.attachments} attachments.`;

    const label = document.createElement('label');
    label.className = 'library-import-skip-label';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = true;
    checkbox.setAttribute('data-testid', 'import-skip-identical');
    label.append(checkbox, document.createTextNode(' Skip identical entries (recommended)'));

    const actions = document.createElement('div');
    actions.className = 'dialog-actions';
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'secondary';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.setAttribute('data-testid', 'cancel-library-import');
    const confirmBtn = document.createElement('button');
    confirmBtn.type = 'submit';
    confirmBtn.className = 'primary';
    confirmBtn.textContent = 'Import';
    confirmBtn.setAttribute('data-testid', 'confirm-library-import');

    actions.append(cancelBtn, confirmBtn);
    form.append(title, summary, media, label, actions);
    dialog.append(form);
    document.body.append(dialog);

    let settled = false;
    const finish = confirmed => {
      if (settled) return;
      settled = true;
      const skipIdentical = Boolean(checkbox.checked);
      if (dialog.open) dialog.close();
      dialog.remove();
      resolve({confirmed, skipIdentical});
    };

    cancelBtn.onclick = () => finish(false);
    form.onsubmit = event => {
      event.preventDefault();
      finish(true);
    };
    dialog.addEventListener('cancel', event => {
      event.preventDefault();
      finish(false);
    });
    dialog.showModal();
  });
}
