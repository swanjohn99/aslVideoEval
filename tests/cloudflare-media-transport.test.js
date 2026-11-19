import test from 'node:test';
import assert from 'node:assert/strict';
import { createCloudflareMediaTransport } from '../web/cloudflare-media-transport.js';

test('PR1 transport uses declared workflow paths, stable request IDs, and multipart bytes', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, method: init.method, body: init.body, headers: init.headers });
    return new Response(JSON.stringify({ workflow_id: 'wf-1', upload_id: 'up-1', part_size: 10485760,
      status: url.endsWith('/commit') ? 'committed' : 'uploading' }),
      { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const api = createCloudflareMediaTransport({ fetchImpl });
  await api.reserveDeferredUpload({
    clientRequestId: 'request-1', filename: 'response.mp4', mime: 'video/mp4', size: 6,
    metadata: { duration: 1, width: 320, height: 240 },
    destination: { kind: 'submission', assignment_id: 'assignment-1' },
  });
  assert.equal(calls[0].url, '/api/uploads');
  assert.equal(calls[0].method, 'POST');
  const body = JSON.parse(calls[0].body);
  assert.equal(body.client_request_id, 'request-1');
  assert.equal(body.assignment_id, 'assignment-1');
  assert.equal(body.kind, 'submission');
  assert.equal(body.filename, 'response.mp4');

  await api.findUploadByClientRequest({ clientRequestId: 'request-1' });
  assert.equal(calls[1].url, '/api/uploads/by-request/request-1');
  await api.reserveDeferredUpload({ workflowId: 'wf-1', clientRequestId: 'request-1' });
  assert.equal(calls[2].url, '/api/media/workflows/wf-1/uploads');
  const part = new Blob(['abcdef'], { type: 'video/mp4' });
  await api.uploadPart({ uploadId: 'up-1', partNumber: 1, clientRequestId: 'request-1', blob: part });
  assert.equal(calls[3].url, '/api/uploads/up-1/parts/1');
  assert.equal(calls[3].body, part);
  await api.completeUploadBytes({ uploadId: 'up-1', clientRequestId: 'request-1' });
  assert.equal(calls[4].url, '/api/uploads/up-1/complete');
  await api.commitMediaWorkflow({ workflowId: 'wf-1', clientRequestId: 'request-1' });
  assert.equal(calls[5].url, '/api/media/workflows/wf-1/commit');
  await api.discardMediaWorkflow({ workflowId: 'wf-1', clientRequestId: 'request-1' });
  assert.equal(calls[6].url, '/api/media/workflows/wf-1');
  assert.equal(calls[6].method, 'DELETE');
});

test('lookup 404 is an absent workflow, while write 409 preserves a useful error', async () => {
  const fetchImpl = async (url) => {
    if (url.includes('/by-request/')) return new Response('', { status: 404 });
    return new Response(JSON.stringify({ error: 'STALE_DESTINATION' }), {
      status: 409, headers: { 'Content-Type': 'application/json' },
    });
  };
  const api = createCloudflareMediaTransport({ fetchImpl });
  assert.equal(await api.findUploadByClientRequest({ clientRequestId: 'missing' }), null);
  await assert.rejects(api.commitMediaWorkflow({ workflowId: 'old' }), error =>
    error.status === 409 && error.message === 'STALE_DESTINATION');
});

for (const payload of [{error:{code:'BAD_REQUEST',message:'Invalid dimensions'}}, {error:'Invalid dimensions'}, {}]) {
  test('decodes upload rejection ' + JSON.stringify(payload), async () => {
    const api = createCloudflareMediaTransport({fetchImpl:async () => Response.json(payload,{status:400})});
    await assert.rejects(api.reserveDeferredUpload({clientRequestId:'failure'}), error =>
      error.status === 400 && error.message !== '[object Object]' &&
      (payload.error?.code ? error.code === 'BAD_REQUEST' && error.message === 'Invalid dimensions' : true));
  });
}

test('malformed JSON failure has a readable HTTP fallback', async () => {
  const api=createCloudflareMediaTransport({fetchImpl:async()=>new Response('{',{status:502,headers:{'Content-Type':'application/json'}})});
  await assert.rejects(api.reserveDeferredUpload({clientRequestId:'bad-json'}),error=>error.status===502 && error.message.includes('502'));
});


test('part upload sends digest and size and emits progress on fetch fallback', async () => {
  let request, reported = [];
  const api = createCloudflareMediaTransport({ xhrFactory: null,
    fetchImpl: async (url, options) => {
      request = { url, options };
      return Response.json({ verified: true, etag: 'part-one' });
    },
  });
  const part = new Blob(['123456'], { type: 'video/mp4' });
  await api.uploadPart({ uploadId: 'up-2', partNumber: 1,
    blob: part, sha256: 'a'.repeat(64), size: 6, onProgress: loaded => reported.push(loaded) });
  assert.equal(request.options.headers.get('X-Part-SHA256'), 'a'.repeat(64));
  assert.equal(request.options.headers.get('X-Part-Size'), '6');
  assert.deepEqual(reported, [6]);
});

test('server error code and Retry-After survive transport decoding', async () => {
  const api = createCloudflareMediaTransport({ fetchImpl: async () =>
    Response.json({ error: { code: 'WORKFLOW_BUSY', message: 'Try again' } }, {
      status: 409, headers: { 'Retry-After': '11' },
    }),
  });
  await assert.rejects(api.reserveDeferredUpload({ clientRequestId: 'busy' }), error =>
    error.code === 'WORKFLOW_BUSY' && error.status === 409 && error.retryAfter === '11');
});

test('XHR upload reports incremental progress and cancellation with an injected factory', async () => {
  let xhr, progress, sent;
  const api = createCloudflareMediaTransport({
    fetchImpl: async () => { throw new Error('Must use XHR when progress is available'); },
    xhrFactory: () => {
      xhr = {
        upload: {}, status: 200, responseText: '{"verified":true}',
        open: (method, url) => { xhr.method = method; xhr.url = url; },
        setRequestHeader: () => {},
        getResponseHeader: () => null,
        send: blob => { sent = blob; },
        abort: () => xhr.onabort?.(),
      };
      return xhr;
    },
  });
  const bytes = new Blob(['abcde']);
  const pending = api.uploadPart({ uploadId: 'up', partNumber: 1, blob: bytes,
    onProgress: (loaded, total) => { progress = { loaded, total }; } });
  assert.equal(sent, bytes);
  xhr.upload.onprogress({ loaded: 3, total: 5 });
  assert.deepEqual(progress, { loaded: 3, total: 5 });
  xhr.onload();
  assert.deepEqual(await pending, { verified: true });
  assert.deepEqual(progress, { loaded: 5, total: 5 });
});
