export const AUTHORING_LOCK_PREFIX = 'clipresponse:studio:authoring:v1:';

export function authoringKey({accountId, workspace, documentId, nodeId}) {
  const parts = [accountId, workspace, documentId, nodeId];
  if (parts.some(value => typeof value !== 'string' || !value.trim())) throw Error('Missing instructional source.');
  return JSON.stringify(parts);
}

export async function isAuthoringLocked(source, locks = globalThis.navigator?.locks) {
  if (!locks?.request) return false;
  return locks.request(AUTHORING_LOCK_PREFIX + authoringKey(source), {ifAvailable: true}, lock => !lock);
}
