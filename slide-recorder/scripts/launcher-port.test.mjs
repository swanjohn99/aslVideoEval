import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import test from 'node:test';
import { findAvailablePort } from './launcher-port.mjs';

function occupyRandomPort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port: 0, exclusive: true }, () => resolve(server));
  });
}

test('uses a different free port when the preferred port is occupied', async (context) => {
  const blocker = await occupyRandomPort();
  context.after(() => new Promise((resolve, reject) => blocker.close((error) => error ? reject(error) : resolve())));
  const address = blocker.address();
  assert.equal(typeof address, 'object');

  const selectedPort = await findAvailablePort(address.port);
  assert.notEqual(selectedPort, address.port);
  assert.ok(selectedPort > 0 && selectedPort <= 65_535);
});
