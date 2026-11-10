import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import test from 'node:test';
import {
  acquireInstanceLock,
  instanceLockPath,
  releaseInstanceLock,
  updateInstanceLock,
  waitForInstanceUrl,
} from './launcher-lock.mjs';

test('a second launch reuses the running instance URL', async (context) => {
  const projectRoot = `launcher-test-${randomUUID()}`;
  const first = await acquireInstanceLock(projectRoot);
  assert.equal(first.acquired, true);
  context.after(() => releaseInstanceLock(first.lock));

  const url = 'http://127.0.0.1:54321/';
  updateInstanceLock(first.lock, { pid: process.pid, status: 'running', projectRoot, url });

  const second = await acquireInstanceLock(projectRoot);
  assert.equal(second.acquired, false);
  assert.equal(second.instance.pid, process.pid);
  assert.equal(await waitForInstanceUrl(second.lockPath, process.pid), url);
});

test('a stale lock is replaced', async (context) => {
  const projectRoot = `launcher-stale-test-${randomUUID()}`;
  const lockPath = instanceLockPath(projectRoot);
  writeFileSync(lockPath, `${JSON.stringify({ pid: 2_147_483_647, status: 'running', projectRoot })}\n`, { flag: 'wx' });

  const ownership = await acquireInstanceLock(projectRoot);
  assert.equal(ownership.acquired, true);
  context.after(() => releaseInstanceLock(ownership.lock));
  assert.equal(ownership.lock.path, lockPath);
});
