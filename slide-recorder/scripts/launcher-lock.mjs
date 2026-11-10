import { createHash } from 'node:crypto';
import {
  closeSync,
  fstatSync,
  ftruncateSync,
  openSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

export function instanceLockPath(projectRoot) {
  const projectKey = createHash('sha256').update(projectRoot).digest('hex').slice(0, 16);
  return join(tmpdir(), `slide-camera-recorder-${projectKey}.lock`);
}

export function readInstance(lockPath) {
  try {
    const value = JSON.parse(readFileSync(lockPath, 'utf8'));
    return Number.isInteger(value?.pid) && value.pid > 0 ? value : null;
  } catch {
    return null;
  }
}

export function processIsRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

function safelyRemoveStaleLock(lockPath) {
  try {
    unlinkSync(lockPath);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
}

export async function acquireInstanceLock(projectRoot) {
  const lockPath = instanceLockPath(projectRoot);

  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const descriptor = openSync(lockPath, 'wx');
      const lock = { descriptor, path: lockPath, pid: process.pid };
      updateInstanceLock(lock, { pid: process.pid, status: 'starting', projectRoot });
      return { acquired: true, lock };
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
    }

    const instance = readInstance(lockPath);
    if (instance && processIsRunning(instance.pid)) {
      return { acquired: false, instance, lockPath };
    }

    let ageMilliseconds = Infinity;
    try {
      ageMilliseconds = Date.now() - statSync(lockPath).mtimeMs;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
    if (ageMilliseconds < 2_000) {
      await sleep(100);
      continue;
    }
    safelyRemoveStaleLock(lockPath);
  }

  throw new Error('Could not acquire the launcher lock. Remove the stale lock file and try again.');
}

export function updateInstanceLock(lock, metadata) {
  const serialized = `${JSON.stringify(metadata)}\n`;
  ftruncateSync(lock.descriptor, 0);
  writeSync(lock.descriptor, serialized, 0, 'utf8');
  // Ensure the descriptor remains valid and make failures visible immediately.
  fstatSync(lock.descriptor);
}

export function releaseInstanceLock(lock) {
  try {
    closeSync(lock.descriptor);
  } catch (error) {
    if (error?.code !== 'EBADF') throw error;
  }

  const instance = readInstance(lock.path);
  if (!instance || instance.pid === lock.pid) safelyRemoveStaleLock(lock.path);
}

export async function waitForInstanceUrl(lockPath, pid, timeoutMilliseconds = 10_000) {
  const deadline = Date.now() + timeoutMilliseconds;
  while (Date.now() < deadline && processIsRunning(pid)) {
    const instance = readInstance(lockPath);
    if (instance?.pid !== pid) return null;
    if (typeof instance.url === 'string' && instance.url.startsWith('http://127.0.0.1:')) return instance.url;
    await sleep(100);
  }
  return null;
}
