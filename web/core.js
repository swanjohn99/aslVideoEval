export const uid = () => crypto.randomUUID();
export const clone = value => structuredClone(value);
export function clock(seconds, precise = false) {
  const value = Math.max(0, Number(seconds) || 0);
  const mins = String(Math.floor(value / 60)).padStart(2, '0');
  const secs = String(Math.floor(value % 60)).padStart(2, '0');
  return `${mins}:${secs}${precise ? '.' + String(Math.floor((value % 1) * 1000)).padStart(3, '0') : ''}`;
}
export function normalize(value) {
  return String(value || '').normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}
export function searchClips(entries, query, filter = 'recent', tags = []) {
  const normalized = normalize(query);
  const tokens = normalized.split(' ').filter(Boolean);
  const selected = (Array.isArray(tags) ? tags : []).map(normalize).filter(Boolean);
  return entries.filter(entry => {
    if (filter !== 'all' && (entry.inbox || entry.archived)) return false;
    if (filter === 'favorites' && !entry.favorite) return false;
    if (selected.length && !selected.some(tag => (entry.tags || []).some(item => normalize(item) === tag))) return false;
    const all = normalize([entry.title, entry.description, entry.category, ...(entry.tags || []), ...(entry.aliases || [])].join(' '));
    return tokens.every(token => all.includes(token));
  }).map(entry => {
    const title = normalize(entry.title);
    const tags = normalize([...(entry.tags || []), ...(entry.aliases || [])].join(' '));
    const score = normalized ? (title === normalized ? 100 : title.includes(normalized) ? 50 : 0) + tokens.reduce((sum, token) => sum + (title.includes(token) ? 10 : tags.includes(token) ? 5 : 1), 0) : 0;
    return {entry, score};
  }).sort((a, b) => b.score - a.score || (b.entry.used_at || 0) - (a.entry.used_at || 0) || a.entry.title.localeCompare(b.entry.title)).map(item => item.entry);
}
export function makeFeedback(start, end = start) {
  return {id: uid(), start, end, purpose: 'Correction', category: 'General feedback', label: '', note: '', private_note: '', clips: []};
}
export function keepOneSectionClip(state) {
  let changed = false;
  for (const submission of state?.submissions || []) {
    for (const item of submission?.feedback || []) {
      if (Array.isArray(item?.clips) && item.clips.length > 1) {
        item.clips = item.clips.slice(-1);
        changed = true;
      }
    }
  }
  return changed;
}
export function feedbackNoteEnd(start, end, plannedEnd) {
  const marked = end > start ? end : start;
  return Math.max(plannedEnd ?? marked, start + 2);
}
export function studentPreviewTimeline(feedback, duration, clipDuration) {
  const completed = (feedback || []).filter(item => (item.note || '').trim() || item.clips?.length);
  if (!completed.length) return null;
  const responses = completed.filter(item => item.clips?.length).sort((a, b) => a.start - b.start);
  const holds = [];
  const responseWindows = new Map();
  for (let index = 0; index < responses.length; index++) {
    const item = responses[index];
    const clip = item.clips.at(-1);
    const clipLength = Math.max(0, clipDuration(clip));
    const sectionEnd = Math.min(item.end, duration);
    const next = responses[index + 1]?.start;
    const interrupted = next !== undefined && next < sectionEnd - 1e-4;
    const windowEnd = Math.max(item.start, interrupted ? Math.min(next, sectionEnd) : sectionEnd);
    const window = windowEnd - item.start;
    const start = item.start + holds.reduce((sum, hold) => sum + (hold.at <= item.start ? hold.duration : 0), 0);
    const visible = interrupted ? window : Math.max(window, clipLength);
    responseWindows.set(item, {start, end: start + visible, clipLength});
    const overflow = interrupted ? 0 : Math.max(0, clipLength - window);
    if (overflow >= 1 / 30) holds.push({at: windowEnd, duration: overflow});
  }
  let shift = 0;
  for (const hold of holds) {hold.start = hold.at + shift; hold.end = hold.start + hold.duration; shift += hold.duration;}
  const items = completed.map(item => {
    const response = responseWindows.get(item);
    const start = response?.start ?? item.start + holds.reduce((sum, hold) => sum + (hold.at <= item.start ? hold.duration : 0), 0);
    const end = response?.end ?? feedbackNoteEnd(item.start, item.end) + holds.reduce((sum, hold) => sum + (hold.at <= feedbackNoteEnd(item.start, item.end) ? hold.duration : 0), 0);
    return {item, start, end, clipLength: response?.clipLength || 0};
  });
  const first = Math.min(...completed.map(item => item.start));
  return {start: Math.max(0, first - 2), end: Math.max(...items.map(item => item.end)), holds, items, sourceEnd: duration + shift};
}
export function previewStudentTime(timeline, time, duration) {
  let shift = 0;
  for (const hold of timeline.holds) {
    if (time < hold.start) break;
    if (time < hold.end) return {student: hold.at, holding: true};
    shift += hold.duration;
  }
  const student = Math.min(duration, Math.max(0, time - shift));
  return {student, holding: time - shift >= duration};
}
export function isFinished(submission) {
  return submission.feedback.every(item => item.note.trim() || item.clips.length);
}
export function canExport(submission) {
  if (!submission) return false;
  const sections = (submission.feedback || []).some(item => String(item.note || '').trim() || (item.clips || []).length);
  return sections || !!submission.correction?.asset_id;
}
function pathParts(value) {
  const path = String(value || '').replace(/\\/g, '/');
  const parts = path.split('/').filter(Boolean);
  if (path.startsWith('//')) return ['//', ...parts];
  return path.startsWith('/') ? ['/', ...parts] : parts;
}
export function isEvaluatedFolder(folder) {
  return pathParts(folder).some(part => part.toLowerCase() === 'evaluated');
}
function samePath(left, right) {
  if (left.length !== right.length || !left.length) return false;
  const windows = left[0] === '//' || right[0] === '//' || /^[A-Za-z]:/.test(left[0]) || /^[A-Za-z]:/.test(right[0]);
  const same = (a, b) => windows ? a.toLowerCase() === b.toLowerCase() : a === b;
  return left.every((part, index) => same(part, right[index]));
}
export function videoInSelectedFolder(asset, folder) {
  const selected = pathParts(folder);
  const file = pathParts(asset?.source_path);
  const tagged = pathParts(asset?.source_folder);
  if (!selected.length) return !file.length && !tagged.length;
  if (file.length) return file.length === selected.length + 1 && samePath(file.slice(0, -1), selected);
  return samePath(tagged, selected);
}
export function visibleInSelectedFolder(submission, asset, folder, assignmentDemo = false) {
  if (asset?.source_missing && !submission?.cleaned_at) return false;
  if (String(folder || '')) return videoInSelectedFolder(asset, folder);
  return !!(submission?.demo || assignmentDemo) || videoInSelectedFolder(asset, '');
}
export function pathUnderVideo(fullPath) {
  const parts = String(fullPath || '').split(/[\\/]/).filter(Boolean);
  const index = parts.findIndex(part => part.toLowerCase() === 'video');
  if (index < 0 || index >= parts.length - 1) return '';
  const relative = parts.slice(index + 1);
  if (relative.length > 1 && /\.(mp4|mov|webm|mkv|m4v|avi)$/i.test(relative.at(-1))) relative.pop();
  return relative.join(' / ');
}
export const DEFAULT_PAD = {confirm: 0, back: 1, feedback: 2, library: 3, /* markIn: 4, markOut: 5, */ rewind: 6, forward: 7, menu: 9};
export const DEFAULT_KEYS = {/* markIn: 'i', markOut: 'o', */ feedback: 'm', record: 'r', library: 'f', previous: 'p', next: 'n', browseVideos: 'b', exportFeedback: 'e'};
