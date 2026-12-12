// HTTP adapter for PR1 durable workflows. Scheduling/retry policy lives in upload-manager.js.
// Endpoint prefixes may be overridden until PR1's final router lands.
export function createCloudflareMediaTransport({
  fetchImpl = globalThis.fetch?.bind(globalThis),
  workflowsPath = '/api/media/workflows',
  uploadsPath = '/api/uploads',
  credentials = 'same-origin',
  xhrFactory = globalThis.XMLHttpRequest ? () => new globalThis.XMLHttpRequest() : null,
} = {}) {
  if (!fetchImpl) throw new TypeError('A fetch implementation is required.');
  const segment = value => encodeURIComponent(String(value));
  const workflowUrl = id => workflowsPath + '/' + segment(id);
  const uploadUrl = id => uploadsPath + '/' + segment(id);
  const intent = ({ destination = {}, filename, mime, size, metadata, clientRequestId, ...other }) => ({
    ...(destination && typeof destination === 'object' ? destination : {}),
    ...other, filename, mime, size, metadata, client_request_id: clientRequestId,
  });

  function decodeError(status, payload, retryAfter) {
    const detail = payload?.error;
    const message = typeof detail === 'string' ? detail : detail?.message || payload?.message;
    const error = new Error(typeof message === 'string' ? message :
      'Cloudflare media request failed (' + status + ')');
    error.code = detail?.code || payload?.code ||
      (typeof detail === 'string' && /^[A-Z][A-Z0-9_]+$/.test(detail) ? detail : null);
    error.status = status;
    error.retryAfter = retryAfter;
    return error;
  }
  // Fetch cannot expose request-body byte progress. XHR reports it while the part
  // is in flight, enabling inactivity-based rather than total-duration waits.
  function uploadWithProgress(path, { method, blob, headers, signal, onProgress }) {
    return new Promise((resolve, reject) => {
      const xhr = xhrFactory();
      xhr.open(method, path, true);
      xhr.withCredentials = credentials !== 'omit';
      for (const [name, value] of headers) xhr.setRequestHeader(name, value);
      let settled = false;
      const finish = (error, value) => {
        if (settled) return;
        settled = true; signal?.removeEventListener?.('abort', abort);
        if (error) reject(error); else resolve(value);
      };
      const abort = () => xhr.abort();
      if (signal?.aborted) return finish(signal.reason || new Error('Aborted'));
      signal?.addEventListener('abort', abort, { once: true });
      xhr.upload.onprogress = event => {
        if (event.loaded > 0) onProgress(event.loaded, event.total || blob.size);
      };
      xhr.onerror = () => finish(Object.assign(new Error('Network error uploading media part.'), { status: 0 }));
      xhr.onabort = () => finish(signal?.reason || new Error('Upload aborted.'));
      xhr.ontimeout = () => finish(Object.assign(new Error('Upload network timeout.'), { status: 408 }));
      xhr.onload = () => {
        let payload = null;
        try { if (xhr.responseText) payload = JSON.parse(xhr.responseText); }
        catch { payload = { message: xhr.responseText.slice(0, 300) }; }
        if (xhr.status < 200 || xhr.status >= 300) {
          return finish(decodeError(xhr.status, payload, xhr.getResponseHeader('Retry-After')));
        }
        onProgress(blob.size, blob.size);
        finish(null, payload ?? { ok: true, etag: xhr.getResponseHeader('ETag') });
      };
      xhr.send(blob);
    });
  }

  async function request(path, { method = 'GET', json, blob, signal, clientRequestId,
    allowMissing = false, sha256, size, onProgress } = {}) {
    const headers = new Headers();
    if (json !== undefined) headers.set('Content-Type', 'application/json');
    if (blob) headers.set('Content-Type', blob.type || 'application/octet-stream');
    if (clientRequestId) headers.set('X-Client-Request-Id', String(clientRequestId));
    if (sha256) {
      headers.set('X-Part-SHA256', String(sha256));
      headers.set('X-Content-SHA256', String(sha256));
    }
    if (size != null) headers.set('X-Part-Size', String(size));
    if (blob && onProgress && xhrFactory) {
      return uploadWithProgress(path, { method, blob, headers, signal, onProgress });
    }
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
    if (!response.ok) throw decodeError(response.status, payload, response.headers.get('Retry-After'));
    if (blob && onProgress) onProgress(blob.size, blob.size);
    return payload ?? { ok: true, etag: response.headers.get('ETag') };
  }

  const beginMediaWorkflow = ({ clientRequestId, signal, protocolVersion, ...body }) => request(workflowsPath, {
    method: 'POST', json: intent({ ...body,
      protocol_version:2,clientRequestId }), clientRequestId, signal,
  });
  const preflightMedia = ({intents,accountId,signal}) => request('/api/media/preflight',{method:'POST',json:{intents,accountId},signal});
  const getMediaWorkflow = ({ workflowId, signal }) => request(workflowUrl(workflowId), { signal });
  const commitMediaWorkflow = ({ workflowId, clientRequestId, signal, ...body }) =>
    request(workflowUrl(workflowId) + '/commit', { method: 'POST',
      json: { ...body, client_request_id: clientRequestId }, clientRequestId, signal });
  const discardMediaWorkflow = ({ workflowId, clientRequestId, signal }) =>
    request(workflowUrl(workflowId), { method: 'DELETE', clientRequestId, signal });

  // PR1: POST /api/uploads with a stable client_request_id begins (or replays)
  // the workflow and reserves its R2 upload session in one idempotent request.
  const reserveDeferredUpload = ({ clientRequestId, workflowId, signal, protocolVersion, ...body }) =>
    workflowId
      ? request(workflowUrl(workflowId) + '/uploads', { method: 'POST', clientRequestId, signal })
      : request(uploadsPath, { method: 'POST', json: intent({ ...body, protocol_version:2, clientRequestId }),
        clientRequestId, signal });
  // A known workflow can also reserve a fresh multipart session after expiry.
  const initializeMultipartUpload = reserveDeferredUpload;
  const findUploadByClientRequest = ({ clientRequestId, signal }) =>
    request(uploadsPath + '/by-request/' + segment(clientRequestId), { signal, allowMissing: true });
  const uploadPart = ({ uploadId, partNumber, blob, signal, clientRequestId, sha256, size, onProgress }) =>
    request(uploadUrl(uploadId) + '/parts/' + segment(partNumber), {
      method: 'PUT', blob, clientRequestId, signal, sha256, size, onProgress,
    });
  const completeUploadBytes = ({ uploadId, clientRequestId, signal, ...body }) =>
    request(uploadUrl(uploadId) + '/complete', { method: 'POST',
      json: { ...body, client_request_id: clientRequestId }, clientRequestId, signal });
  return { preflightMedia, beginMediaWorkflow, getMediaWorkflow, commitMediaWorkflow, discardMediaWorkflow,
    reserveDeferredUpload, initializeMultipartUpload, findUploadByClientRequest,
    uploadPart, completeUploadBytes };
}
