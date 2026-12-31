import test from 'node:test';
import assert from 'node:assert/strict';
import {get} from 'node:http';
import {mkdtemp, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {startLocalDevServer} from '../scripts/dev-local.mjs';

test('local proxy cancels a response that arrives after the client disconnects', {timeout:60000}, async () => {
  const stateDir = await mkdtemp(join(tmpdir(),'proxy-disconnect-'));
  let app;
  try {
    app = await startLocalDevServer({port:0,stateDir,autoLogin:false});
    const dispatched = Promise.withResolvers();
    const disconnected = Promise.withResolvers();
    const upstream = Promise.withResolvers();
    const cancelled = Promise.withResolvers();
    app.mf.dispatchFetch = () => {
      dispatched.resolve();
      return upstream.promise;
    };
    app.server.prependOnceListener('request', (_, response) => response.once('close', disconnected.resolve));
    const client = get(app.url+'/api/auth/status').on('error', () => {});
    await dispatched.promise;
    client.destroy();
    await disconnected.promise;
    upstream.resolve(new Response(new ReadableStream({cancel:cancelled.resolve})));
    const timer = new AbortController();
    try {
      assert.equal(await Promise.race([
        cancelled.promise.then(() => true),
        delay(2000,false,{signal:timer.signal})
      ]),true,'the abandoned upstream response must be cancelled');
    } finally {
      timer.abort();
    }
  } finally {
    await app?.close();
    await rm(stateDir,{recursive:true,force:true,maxRetries:3});
  }
});
