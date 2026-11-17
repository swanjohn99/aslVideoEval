import {videoComposition} from './video-composition.js';

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort()
    .filter(key => value[key] !== undefined).map(key => [key, canonical(value[key])]));
  return value;
}

// Only publishable playback content participates. Player position, private notes,
// export metadata, and unrelated reviews cannot invalidate the review version.
export async function reviewFingerprint(submission, assets, library) {
  const composition = videoComposition(submission, assets, library, () => ({}));
  const bytes = new TextEncoder().encode(JSON.stringify(canonical(composition)));
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
    .map(value => value.toString(16).padStart(2, '0')).join('');
}
