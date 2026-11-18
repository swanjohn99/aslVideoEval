// HTTP adapter for PR1 durable workflows. Scheduling/retry policy lives in upload-manager.js.
// Endpoint prefixes may be overridden until PR1's final router lands.
export function createCloudflareMediaTransport({
  fetchImpl = globalThis.fetch?.bind(globalThis),
  workflowsPath = '/api/media/workflows',
  uploadsPath = '/api/uploads',
  credentials = 'same-origin',
} = {}) {
  if (!fetchImpl) throw new TypeError('A fetch implementation is required.');
  const segment = value => encodeURIComponent(String(value));
  const workflowUrl = id => workflowsPath + '/' + segment(id);
  const uploadUrl = id => uploadsPath + '/' + segment(id);
  const intent = ({ destination = {}, filename, mime, size, metadata, clientRequestId, ...other }) => ({
    ...(destination && typeof destination === 'object' ? destination : {}),
    ...other, filename, mime, size, metadata, client_request_id: clientRequestId,
  });

  async function request(path, { method = 'GET', json, blob, signal, clientRequestId, allowMissing = false } = {}) {
    const headers = new Headers();
    if (json !== undefined) headers.set('Content-Type', 'application/json');
    if (blob) headers.set('Content-Type', blob.type || 'application/octet-stream');
    if (clientRequestId) headers.set('X-Client-Request-Id', String(clientRequestId));
    const response = await fetchImpl(path, {
      credentials, method, headers, signal,
      body: json === undefined ? blob : JSON.stringify(json),
    });
    if (allowMissing && response.status === 404) return null;
    const type = response.headers.get('Content-Type') || '';
    let payload;
    if (type.includes('json')) {
      try { payload = await response.json(); } catch { payload = null; }
    } else if (response.status !== 204) {
      const text = await response.text();
      if (text) {
        try { payload = JSON.parse(text); } catch { payload = { message: text.slice(0, 300) }; }
      }
    }
    if (!response.ok) {
      const detail = payload?.error;
      const message = typeof detail === 'string' ? detail : detail?.message || payload?.message;
      const error = new Error(typeof message === 'string' ? message : 'Cloudflare media request failed (' + response.status + ')');
      if (typeof detail?.code === 'string') error.code = detail.code;
      error.status = response.status;
      error.retryAfter = response.headers.get('Retry-After');
      throw error;
    }
    return payload ?? { ok: true };
  }

  const beginMediaWorkflow = ({ clientRequestId, signal, ...body }) => request(workflowsPath, {
    method: 'POST', json: intent({ ...body, clientRequestId }), clientRequestId, signal,
  });
  const getMediaWorkflow = ({ workflowId, signal }) => request(workflowUrl(workflowId), { signal });
  const commitMediaWorkflow = ({ workflowId, clientRequestId, signal, ...body }) =>
    request(workflowUrl(workflowId) + '/commit', { method: 'POST',
      json: { ...body, client_request_id: clientRequestId }, clientRequestId, signal });
  const discardMediaWorkflow = ({ workflowId, clientRequestId, signal }) =>
    request(workflowUrl(workflowId), { method: 'DELETE', clientRequestId, signal });

  // PR1: POST /api/uploads with a stable client_request_id begins (or replays)
  // the workflow and reserves its R2 upload session in one idempotent request.
  const reserveDeferredUpload = ({ clientRequestId, workflowId, signal, ...body }) =>
    workflowId
      ? request(workflowUrl(workflowId) + '/uploads', { method: 'POST', clientRequestId, signal })
      : request(uploadsPath, { method: 'POST', json: intent({ ...body, clientRequestId }),
        clientRequestId, signal });
  // A known workflow can also reserve a fresh multipart session after expiry.
  const initializeMultipartUpload = reserveDeferredUpload;
  const findUploadByClientRequest = ({ clientRequestId, signal }) =>
    request(uploadsPath + '/by-request/' + segment(clientRequestId), { signal, allowMissing: true });
  const uploadPart = ({ uploadId, partNumber, blob, signal, clientRequestId }) =>
    request(uploadUrl(uploadId) + '/parts/' + segment(partNumber), {
      method: 'PUT', blob, clientRequestId, signal,
    });
  const completeUploadBytes = ({ uploadId, clientRequestId, signal, ...body }) =>
    request(uploadUrl(uploadId) + '/complete', { method: 'POST',
      json: { ...body, client_request_id: clientRequestId }, clientRequestId, signal });
  return { beginMediaWorkflow, getMediaWorkflow, commitMediaWorkflow, discardMediaWorkflow,
    reserveDeferredUpload, initializeMultipartUpload, findUploadByClientRequest,
    uploadPart, completeUploadBytes };
}
