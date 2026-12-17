import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ChromiumCoverage} from '../../scripts/coverage/chromium.mjs';

test('native request completion requires every observed request and complete body evidence', () => {
  const output = mkdtempSync(join(tmpdir(), 'native-network-'));
  try {
    const collector = new ChromiumCoverage(output);
    collector.targets.set('page', {network: new Map()});
    const url = 'http://127.0.0.1/synthetic';
    const event = (method, requestId, fields = {}) => collector.receive({method: 'Network.' + method, sessionId: 'page', params: {requestId, ...fields}});
    const start = id => event('requestWillBeSent', id, {request: {url}, wallTime: 1});
    const headers = (id, extra = {}) => event('responseReceived', id, {response: {headers: {'Content-Length': '10', ...extra}}});
    start('first'); headers('first'); event('dataReceived', 'first', {dataLength: 4});
    assert.equal(collector.requestCompleted(url, 1), false, 'headers and a partial body cannot complete the request');
    event('dataReceived', 'first', {dataLength: 6});
    assert.equal(collector.requestCompleted(url, 1), true);
    assert.equal(collector.requestCompleted(url, 2), false, 'an unobserved new request cannot borrow old completed evidence');
    start('second'); headers('second');
    assert.equal(collector.requestCompleted(url, 2), false, 'every same-URL instance must complete');
    event('loadingFinished', 'second');
    assert.equal(collector.requestCompleted(url, 2), true);
    start('compressed'); headers('compressed', {'Content-Encoding': 'gzip'});
    event('dataReceived', 'compressed', {dataLength: 20});
    assert.equal(collector.requestCompleted(url, 3), false, 'decoded bytes cannot prove the encoded response length');
    event('loadingFinished', 'compressed');
    assert.equal(collector.requestCompleted(url, 3), true);
    start('failed');
    assert.equal(collector.requestCompleted(url, 4), false);
    event('loadingFailed', 'failed');
    assert.equal(collector.requestCompleted(url, 4), true, 'a native transport failure ends the request without inventing a successful response');
    assert.doesNotThrow(() => collector.receive({method: 'Debugger.resumed', sessionId: 'page'}));
  } finally {rmSync(output, {recursive: true, force: true});}
});
