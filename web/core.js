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
export function searchClips(entries, query, filter = 'recent', category = '') {
  const normalized = normalize(query);
  const tokens = normalized.split(' ').filter(Boolean);
  return entries.filter(entry => {
    if (filter === 'inbox' ? !entry.inbox : filter === 'archived' ? !entry.archived : entry.inbox || entry.archived) return false;
    if (filter === 'favorites' && !entry.favorite) return false;
    if (category && entry.category !== category) return false;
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
export function isFinished(submission) {
  return submission.feedback.every(item => item.note.trim() || item.clips.length);
}
export const DEFAULT_PAD = {confirm: 0, back: 1, feedback: 2, library: 3, markIn: 4, markOut: 5, rewind: 6, forward: 7, menu: 9};
export const DEFAULT_KEYS = {markIn: 'i', markOut: 'o', feedback: 'm', record: 'r', library: 'f', previous: 'p', next: 'n', menu: 'v'};
