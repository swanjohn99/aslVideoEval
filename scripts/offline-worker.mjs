import {appendFileSync} from 'node:fs';
import {join} from 'node:path';
import {isMainThread} from 'node:worker_threads';
import {beforeEach, afterEach} from 'node:test';

if (isMainThread && process.env.NODE_TEST_CONTEXT && process.env.OFFLINE_EVENTS) {
  const file = join(process.env.OFFLINE_EVENTS, process.pid + '.jsonl');
  let operation;
  process.on('offline-operation', name => { operation = name; });
  const emit = (phase, name) => appendFileSync(file, JSON.stringify({
    phase, name, operation, at:Date.now(), file:process.argv[1], pid:process.pid,
    resources:process.getActiveResourcesInfo()
  }) + '\n');
  let active = 'loading';
  emit('LOAD', active);
  beforeEach(t => { active = t.fullName || t.name; emit('START', active); });
  afterEach(() => emit('TEARDOWN', active));
  setInterval(() => emit('PULSE', active), 10000).unref();
  process.once('exit', () => emit('EXIT', active));
}
