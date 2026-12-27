import {availableParallelism, freemem, homedir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

// Each nested test runner may itself use every CPU. Only overlap read-only scanners.
export function capacity(cpus = availableParallelism(), bytes = freemem()) {
  return cpus >= 4 && bytes >= 6 * 2 ** 30 ? 2 : 1;
}

// Use an OS-backed file lock. No PID guessing, persisted data, stale timeout or server.
export async function withLease(run, file = join(homedir(), '.asl-preflight.lock'), signal) {
  const {DatabaseSync} = await import('node:sqlite');
  const lease = new DatabaseSync(file);
  try {
    let waiting = false;
    for (;;) {
      signal?.throwIfAborted();
      try {
        lease.exec('BEGIN EXCLUSIVE');
        break;
      } catch (error) {
        if (error.errcode !== 5) throw error; // SQLITE_BUSY
        if (!waiting) console.log('Waiting for another preflight or setup to finish.');
        waiting = true;
        await delay(250, undefined, {signal});
      }
    }
    return await run();
  } finally {
    lease.close();
  }
}

export function verifyResults(required, results) {
  for (const job of required) {
    if (results[job]?.passed !== true) throw Error('Missing or failed group: ' + job);
  }
}

export async function schedule(groups, width, run, signal) {
  const results = Object.create(null);
  async function group(job) {
    const started = performance.now();
    const commands = groups.get(job);
    let passed = commands.length > 0;
    for (const [index, command] of commands.entries()) {
      signal?.throwIfAborted();
      if (await run(job, command, index) !== true) passed = false;
    }
    signal?.throwIfAborted();
    results[job] = {passed, durationMs: Math.round(performance.now() - started)};
  }
  const scanners = ['static','lint-architecture'];
  for (const job of groups.keys()) {
    if (results[job]) continue;
    if (width === 2 && scanners.includes(job) && scanners.every(key => groups.has(key))) {
      const settled = await Promise.allSettled(scanners.map(group));
      const failure = settled.find(item => item.status === 'rejected');
      if (failure) throw failure.reason;
    } else await group(job);
  }
  return results;
}
