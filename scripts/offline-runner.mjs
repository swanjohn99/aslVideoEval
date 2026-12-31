import {spawn, spawnSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync} from 'node:fs';
import {availableParallelism, freemem, tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

function terminate(child) {
  if (process.platform === 'win32') {
    const result = spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], {windowsHide:true});
    if (result.status !== 0) {
      console.error('taskkill failed', result.error || result.stderr?.toString());
      child.kill();
    }
  } else {
    // Playwright launches browsers in their own process groups on POSIX.
    // Collect detached descendants before killing the Node group.
    const listing = spawnSync('ps', ['-A','-o','pid=,ppid='], {encoding:'utf8'});
    if (listing.status === 0) {
      const rows = listing.stdout.trim().split('\n').map(line => line.trim().split(/\s+/).map(Number));
      const descendants = new Set([child.pid]);
      for (const parent of descendants) {
        for (const [pid,ppid] of rows) if (ppid === parent) descendants.add(pid);
      }
      descendants.delete(child.pid);
      for (const pid of [...descendants].reverse()) {
        try { process.kill(pid, 'SIGKILL'); }
        catch (error) { if (error.code !== 'ESRCH') console.error(error); }
      }
    } else console.error('Failed to enumerate detached browser processes');
    try { process.kill(-child.pid, 'SIGKILL'); }
    catch (error) { if (error.code !== 'ESRCH') throw error; }
  }
}

// Reserve 1 GiB per default worker and 1 GiB for the coordinator and OS.
// The eight-CPU Windows run timed out when seven Chromium workers ran at once.
export function workerArgs(args, cpus=availableParallelism(), bytes=freemem()) {
  const requiredMemory = cpus * 1024 ** 3;
  if (cpus <= 3 || bytes >= requiredMemory || args.some(arg=>arg.startsWith('--test-concurrency'))) return args;
  return ['--test-concurrency=2', ...args];
}

export async function runOffline(args, {template=false, limit=240000, heartbeat=15000, budget=process.env.CI ? 780000 : 3600000} = {}) {
  const root = mkdtempSync(join(tmpdir(),'offline-suite-'));
  const events = join(root,'events');
  mkdirSync(events);
  const started = Date.now();
  const workers = new Map();
  const offsets = new Map();
  const preload = new URL('./offline-worker.mjs',import.meta.url).href;
  const seed = template ? join(root,'template') : undefined;
  let child;
  function execute(argv) {
    child = spawn(process.execPath, argv, {
      detached:process.platform !== 'win32', stdio:'inherit',
      env:{...process.env, OFFLINE_EVENTS:events, OFFLINE_TEMPLATE:seed, TMPDIR:root, TEMP:root, TMP:root}
    });
    return new Promise((resolveExit,reject) => {
      child.once('error',reject);
      child.once('close',resolveExit);
    });
  }
  let stopped = false;
  function stop(reason) {
    if (stopped) return;
    stopped = true;
    console.error('[offline]',reason);
    for (const w of workers.values()) console.error('ACTIVE',describe(w),w.resources.join(','));
    terminate(child);
  }
  function describe(w) {
    return w.file+' pid='+w.pid+' '+w.name+' '+(Date.now()-w.at)+'ms '+w.phase+' '+(w.operation || '');
  }
  function readEvents() {
    for (const file of readdirSync(events)) {
      const data = readFileSync(join(events,file),'utf8');
      const end = data.lastIndexOf('\n')+1;
      const offset = offsets.get(file) || 0;
      if (end <= offset) continue;
      offsets.set(file,end);
      for (const line of data.slice(offset,end).trimEnd().split('\n')) {
        const w = JSON.parse(line);
        const prev = workers.get(w.pid);
        if (w.phase === 'PULSE') {
          if (prev) Object.assign(prev, {resources:w.resources, operation:w.operation});
          continue;
        }
        // Node runs afterEach before t.after. Only the next test or worker exit
        // confirms that per-test cleanup actually completed.
        if (prev?.phase === 'TEARDOWN' && ['START','EXIT'].includes(w.phase)) {
          console.log('END',prev.file,prev.name,(w.at-prev.begin)+'ms');
        }
        if (w.phase === 'START') console.log('START',w.file,w.name);
        if (w.phase === 'EXIT') {
          console.log('FILE',w.file,(w.at-prev.loaded)+'ms');
          workers.delete(w.pid);
        } else workers.set(w.pid,{...w,loaded:prev?.loaded ?? w.at,begin:w.phase === 'START' ? w.at : prev?.begin});
      }
    }
  }
  let last = started;
  function check() {
    if (stopped) return;
    readEvents();
    const now = Date.now();
    if (now-started >= budget) return stop('suite timeout after '+budget+'ms');
    for (const w of workers.values()) {
      if (now-w.at >= (w.phase === 'TEARDOWN' ? Math.min(limit,90000) : limit)) return stop('worker timeout '+describe(w));
      if (now-last >= heartbeat) console.log('ACTIVE',describe(w),w.resources.join(','));
    }
    if (now-last >= heartbeat) last = now;
  }
  const timer = setInterval(() => {
    try { check(); }
    catch (error) { stop('monitor failure '+error.message); }
  },250);
  const interrupt = () => stop('SIGINT');
  const cancel = () => stop('SIGTERM');
  process.on('SIGINT',interrupt);
  process.on('SIGTERM',cancel);
  try {
    if (template) {
      const setup = fileURLToPath(new URL('./offline-template.mjs',import.meta.url));
      const deadline = setTimeout(() => stop('database setup timeout'),130000);
      try {
        if (await execute([setup]) !== 0 || stopped) return 1;
      } finally { clearTimeout(deadline); }
    }
    // Node's CLI timeout also limits the entire file. The monitor resets its
    // deadline for every test so longer files keep their full coverage.
    const code = await execute([args[0], '--import='+preload, ...workerArgs(args.slice(1))]);
    readEvents();
    return stopped || code !== 0 ? 1 : 0;
  } finally {
    clearInterval(timer);
    process.off('SIGINT',interrupt);
    process.off('SIGTERM',cancel);
    rmSync(root,{recursive:true,force:true,maxRetries:5});
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [node,...args] = process.argv.slice(2);
  if (node !== 'node' || args[0] !== '--test') throw Error('Expected node --test and offline test paths');
  process.exitCode = await runOffline(args,{template:true});
}
