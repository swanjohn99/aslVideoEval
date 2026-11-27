import test from 'node:test';
import assert from 'node:assert/strict';
import {appFromPath, safeNext, signAssertion, verifyAssertion} from '../cloudflare/app-auth.js';

test('app paths match only the exact registered segment', () => {
  assert.equal(appFromPath('/recorder'), 'recorder');
  assert.equal(appFromPath('/recorder/videos/123'), 'recorder');
  assert.equal(appFromPath('/recorders'), null);
  assert.equal(appFromPath('/api/recorder'), null);
});
test('login destination cannot become an external redirect', () => {
  assert.equal(safeNext('/recorder?tab=1'), '/recorder?tab=1');
  assert.equal(safeNext('/slide-recorder/?tab=1'), '/slide-recorder/?tab=1');
  assert.equal(safeNext('/slide-recorder-evil'), null);
  assert.equal(safeNext('/library?type=response'),'/library?type=response');
  assert.equal(safeNext('/library-evil'),null);
  for (const value of ['//evil.test', '/%2f/evil', 'https://evil.test', '/studio', '/recorder\\evil']) {
    assert.equal(safeNext(value), null);
  }
});
test('application assertions are signed and bound to the app, path, method and expiry', async () => {
  const secret = '0123456789abcdef0123456789abcdef0123456789abcdef';
  const now = Date.now();
  const request = new Request('https://lms.visiblyed.com/recorder/api/upload', {method: 'POST'});
  const {token, signature} = await signAssertion(secret, {sub: 'u1', email: 'test@example.com', app: 'recorder', role: 'member', method: 'POST', path: '/recorder/api/upload', iat: now});
  assert.equal((await verifyAssertion(secret, token, signature, request, 'recorder', now)).sub, 'u1');
  assert.equal(await verifyAssertion(secret, token, signature, request, 'other', now), null);
  assert.equal(await verifyAssertion(secret, token, signature, new Request(request.url), 'recorder', now), null);
  assert.equal(await verifyAssertion(secret, token, signature, request, 'recorder', now + 31000), null);
  assert.equal(await verifyAssertion(secret, token, signature.slice(0,-2)+'aa', request, 'recorder', now), null);
});
