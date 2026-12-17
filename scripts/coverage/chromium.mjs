import {mkdirSync, writeFileSync, readFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {randomUUID, createHash} from 'node:crypto';
import {sourcePath} from './browser-report.mjs';

// A separate CDP connection observes every isolate; Playwright page coverage
// alone omits dedicated/shared/service workers and out-of-process frames.
export class ChromiumCoverage {
  constructor(directory, root = process.cwd()) {
    this.directory = directory;
    this.root = resolve(root);
    mkdirSync(directory, {recursive: true});
    this.evidencePath = join(directory, 'chromium-' + process.pid + '-' + randomUUID() + '.json');
    writeFileSync(this.evidencePath, JSON.stringify({schema: 1, runtime: 'Chromium CDP', errors: ['collection did not finish']}));
    this.pending = new Map();
    this.targets = new Map();
    this.errors = [];
    this.tasks = new Set();
    this.readyWaiters = new Map();
    this.pauses = new Map();
    this.sequence = 0;
    this.snapshots = [];
    this.requestCounts = new Map();
  }
  async connect(endpoint) {
    this.socket = new WebSocket(endpoint);
    await new Promise((resolve, reject) => {
      this.socket.addEventListener('open', resolve, {once: true});
      this.socket.addEventListener('error', reject, {once: true});
    });
    this.socket.addEventListener('message', event => this.receive(JSON.parse(event.data)));
    this.browserVersion = await this.send('Browser.getVersion');
    await this.send('Target.setAutoAttach', {autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{type: 'page'}, {type: 'shared_worker'}, {type: 'service_worker'}, {exclude: true}]});
    this.timer = setInterval(() => {if (!this.flushing) this.track(this.flush());}, 100);
    this.timer.unref();
  }
  whenReady(targetId) {
    if ([...this.targets.values()].some(target => target.targetId === targetId && (target.startQueued || target.initialized))) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Coverage target not initialized: ' + targetId)), 15000);
      const waiters = this.readyWaiters.get(targetId) || [];
      waiters.push(() => {clearTimeout(timer); resolve();});
      this.readyWaiters.set(targetId, waiters);
    });
  }
  send(method, params = {}, sessionId) {
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {this.pending.delete(id); reject(Error('CDP timeout: ' + method));}, 15000);
      this.pending.set(id, {resolve, reject, timer, method, sessionId});
      this.socket.send(JSON.stringify({id, method, params, ...(sessionId ? {sessionId} : {})}));
    });
  }
  track(task) {
    this.tasks.add(task);
    task.catch(error => {
      const target = this.targets.get(error.sessionId);
      const cleanup = ['Debugger.resume', 'Runtime.runIfWaitingForDebugger', 'Profiler.takePreciseCoverage'].includes(error.cdpMethod);
      if (!(cleanup && target?.detached)) this.errors.push(error.message);
    }).finally(() => this.tasks.delete(task));
  }
  receive(message) {
    if (message.id) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pending.delete(message.id);
      if (message.error) pending.reject(Object.assign(Error(pending.method + ': ' + message.error.message), {cdpMethod: pending.method, sessionId: pending.sessionId}));
      else pending.resolve(message.result);
      return;
    }
    const {method, params, sessionId} = message;
    if (method === 'Target.attachedToTarget') this.track(this.attach(params));
    if (method === 'Target.detachedFromTarget') {
      const target = this.targets.get(params.sessionId);
      if (target) target.detached = true;
    }
    const target = this.targets.get(sessionId);
    if (target && method === 'Network.requestWillBeSent') {
      this.requestCounts.set(params.request.url, (this.requestCounts.get(params.request.url) || 0) + 1);
      target.network.set(params.requestId, {url: params.request.url, start: params.wallTime * 1000, received: 0, length: null, complete: false});
    }
    const request = target?.network.get(params?.requestId);
    if (request && method === 'Network.responseReceived') {
      const headers = Object.fromEntries(Object.entries(params.response.headers).map(([name, value]) => [name.toLowerCase(), value]));
      if ((!headers['content-encoding'] || headers['content-encoding'] === 'identity') && /^\d+$/.test(headers['content-length'] || '')) request.length = Number(headers['content-length']);
      request.complete ||= request.length === 0;
    }
    if (request && method === 'Network.dataReceived') {
      request.received += params.dataLength;
      request.complete ||= request.length !== null && request.received === request.length;
    }
    if (request && ['Network.loadingFinished', 'Network.loadingFailed'].includes(method)) request.complete = true;
    if (method === 'Debugger.scriptParsed' && target && params.url) {
      const remember = (source, sourceEvidence) => target.scripts.set(JSON.stringify([params.scriptId, params.url]), {...params, source, sourceEvidence});
      const cached = this.sourceFor(params);
      if (cached !== undefined) remember(cached, 'same-browser URL and native content hash');
      else this.track(this.send('Debugger.getScriptSource', {scriptId: params.scriptId}, sessionId).then(({scriptSource}) => {
        remember(scriptSource, 'Debugger.getScriptSource');
      }).catch(error => {
        if (!error.message.startsWith('Debugger.getScriptSource: No script for id:')) throw error;
        const concurrent = this.sourceFor(params);
        if (concurrent !== undefined) {remember(concurrent, 'same-browser URL and native content hash'); return;}
        const verified = this.checkoutSource(params);
        if (verified === undefined) throw Error(error.message + ' (' + params.url + ')', {cause: error});
        remember(verified, 'checkout bytes verified against native SHA-256');
      }));
    }
    if (method === 'Debugger.paused' && target) {
      const isolate = target.isolate || sessionId;
      if (!this.pauses.has(isolate)) {
        const pause = (async () => {
          if (target.startupBreakpoint && !target.startupPaused) {
            target.startupPaused = true;
            await this.send('Debugger.removeBreakpoint', {breakpointId: target.startupBreakpoint}, sessionId);
            target.mainPaused.resolve();
            await target.initialization.promise;
          }
          try {await this.flush();} finally {if (!target.detached) await this.send('Debugger.resume', {}, sessionId);}
        })();
        this.pauses.set(isolate, pause);
        this.track(pause.finally(() => this.pauses.delete(isolate)));
      }
    }
    if (method === 'Profiler.preciseCoverageDeltaUpdate' && target) this.record(target, params.result);
  }
  async attach({sessionId, targetInfo, waitingForDebugger}) {
    const target = {sessionId, waitingForDebugger, ...targetInfo, scripts: new Map(), observed: new Set(), network: new Map(), detached: false, mainPaused: Promise.withResolvers(), initialization: Promise.withResolvers()};
    this.targets.set(sessionId, target);
    // A tab target is a container, not a JavaScript isolate. Auto-attach to its
    // page/frame descendants too. Unsupported targets must never remain paused.
    try {
      if (['page', 'iframe', 'worker', 'shared_worker', 'service_worker'].includes(targetInfo.type) && !/^(chrome|chrome-extension|devtools):/.test(targetInfo.url)) {
        // Start profiling before Runtime/Debugger initialization can compile a
        // classic worker's main script. Starting a second session can reset
        // an existing isolate, so always drain the existing sessions first.
        await this.flush();
        // Worker inspector commands can wait for all debugger clients to
        // release startup. Queue profiling first, then release both clients;
        // waiting for Profiler.enable before release deadlocks service workers.
        const worker = ['worker', 'shared_worker', 'service_worker'].includes(targetInfo.type);
        const startup = [
          this.send('Profiler.enable', {}, sessionId),
          this.send('Profiler.startPreciseCoverage', {callCount: true, detailed: true, allowTriggeredUpdates: true}, sessionId),
          this.send('Runtime.enable', {}, sessionId),
          this.send('Debugger.enable', {}, sessionId),
        ];
        if (worker) startup.push(this.send('Debugger.setInstrumentationBreakpoint', {instrumentation: 'beforeScriptExecution'}, sessionId).then(({breakpointId}) => {target.startupBreakpoint = breakpointId;}));
        if (['page', 'iframe'].includes(targetInfo.type)) startup.push(this.send('Network.enable', {}, sessionId));
        const initialized = Promise.all(startup);
        initialized.catch(() => {});
        if (worker) {
          target.startQueued = true;
          for (const resolve of this.readyWaiters.get(target.targetId) || []) resolve();
          this.readyWaiters.delete(target.targetId);
          await this.send('Runtime.runIfWaitingForDebugger', {}, sessionId);
        }
        // Pages/frames do not need the worker startup exception. Keep the
        // proxy blocked until profiling and their lifecycle hooks are ready.
        await initialized;
        if (worker) {
          const timer = setTimeout(() => target.mainPaused.reject(Error('Worker never paused before execution: ' + targetInfo.url)), 15000);
          try {await target.mainPaused.promise;} finally {clearTimeout(timer);}
        }
        const {id: isolate} = await this.send('Runtime.getIsolateId', {}, sessionId);
        target.isolate = isolate;
        await this.send('Target.setAutoAttach', {autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{type: 'iframe'}, {type: 'worker'}, {exclude: true}]}, sessionId);
        target.ready = true;
        if (['page', 'iframe'].includes(targetInfo.type)) {
          await this.send('Page.enable', {}, sessionId);
          await this.send('Page.addScriptToEvaluateOnNewDocument', {source: `addEventListener('pagehide', () => {debugger;}, true);`, runImmediately: true}, sessionId);
        }
        if (['worker', 'shared_worker', 'service_worker'].includes(targetInfo.type)) {
          // Drain ranges before a worker result lets its owner terminate it.
          // The wrapper runs in the real worker, keeping its native APIs and
          // production source bytes; debugger pauses are handled by CDP only.
          const evaluation = await this.send('Runtime.evaluate', {expression: `for (const name of ['postMessage', 'close']) {
            if (typeof self[name] !== 'function') continue;
            const native = self[name].bind(self);
            self[name] = (...args) => {debugger; return native(...args);};
          }
          const post = MessagePort.prototype.postMessage;
          MessagePort.prototype.postMessage = function(...args) {debugger; return post.apply(this, args);};`}, sessionId);
          if (evaluation.exceptionDetails) throw Error('Worker checkpoint initialization failed: ' + JSON.stringify(evaluation.exceptionDetails));
        }
      }
    } finally {
      target.initialized = true;
      target.initialization.resolve();
      for (const resolve of this.readyWaiters.get(target.targetId) || []) resolve();
      this.readyWaiters.delete(target.targetId);
      if (!target.startQueued) await this.send('Runtime.runIfWaitingForDebugger', {}, sessionId);
    }
  }
  record(target, result) {
    for (const script of result) {
      target.observed.add(JSON.stringify([script.scriptId, script.url]));
      for (const other of this.targets.values()) if (target.isolate && other.isolate === target.isolate) other.observed.add(JSON.stringify([script.scriptId, script.url]));
    }
    this.snapshots.push({target: {id: target.targetId, type: target.type}, sessionId: target.sessionId, result});
  }
  sourceFor({url, hash}) {
    if (!hash) return undefined;
    for (const target of this.targets.values()) for (const script of target.scripts.values()) {
      if (script.url === url && script.hash === hash && typeof script.source === 'string') return script.source;
    }
    return undefined;
  }
  checkoutSource({url, hash}) {
    if (!/^[a-f\d]{64}$/i.test(hash || '')) return undefined;
    const file = sourcePath(this.root, url);
    if (!file || file.startsWith('..') || !/\.[cm]?[jt]sx?$/.test(file)) return undefined;
    let source;
    try {source = readFileSync(resolve(this.root, file), 'utf8');} catch {return undefined;}
    return createHash('sha256').update(source).digest('hex') === hash.toLowerCase() ? source : undefined;
  }
  requestCompleted(url, observedCount) {
    if (this.requestCounts.get(url) !== observedCount) return false;
    const requests = [...this.targets.values()].flatMap(target => [...target.network.values()]).filter(request => request.url === url);
    return requests.length > 0 && requests.every(request => request.complete);
  }
  async flush() {
    // Serialize snapshots: takePreciseCoverage resets counters.
    const previous = this.flushing;
    const turn = (async () => {
      if (previous) await previous;
      for (const target of this.targets.values()) {
        if (!target.ready || target.detached) continue;
        try {
          const {result} = await this.send('Profiler.takePreciseCoverage', {}, target.sessionId);
          this.record(target, result);
        } catch (error) {
          // Teardown races are checked against the complete script inventory at
          // finish; protocol failures on live targets are always fatal.
          if (!target.detached) this.errors.push(error.message);
        }
      }
    })();
    this.flushing = turn;
    try {await turn;} finally {if (this.flushing === turn) this.flushing = null;}
  }
  async finish() {
    clearInterval(this.timer);
    await this.flush();
    while (this.tasks.size) await Promise.allSettled([...this.tasks]);
    // A renderer may share one isolate between tabs. CDP can report a
    // script through a different session than its scriptParsed event.
    for (const snapshot of this.snapshots) {
      const isolate = this.targets.get(snapshot.sessionId)?.isolate;
      for (const script of snapshot.result) for (const target of this.targets.values()) if (target.isolate === isolate) target.observed.add(JSON.stringify([script.scriptId, script.url]));
    }
    for (const target of this.targets.values()) {
      for (const [id, script] of target.scripts) {
        if (/^(https?:|file:|blob:)/.test(script.url) && /\.[cm]?js(?:[?#]|$)/.test(script.url) && !target.observed.has(id)) this.errors.push('Missing target script coverage: ' + target.type + ' ' + script.url);
      }
    }
    const scripts = [...this.targets.values()].flatMap(target => [...target.scripts.values()].map(script => ({sessionId: target.sessionId, id: script.scriptId, ...script})));
    const evidence = {schema: 1, runtime: 'Chromium CDP', networkRequestCounts: Object.fromEntries(this.requestCounts), scenario: process.argv.slice(1), nodeVersion: process.version, browserVersion: this.browserVersion, targets: [...this.targets.values()].map(({scripts, observed, network, mainPaused, initialization, ...target}) => ({...target, scripts: scripts.size, observed: observed.size, network: [...network.values()]})), scripts, snapshots: this.snapshots, errors: this.errors};
    mkdirSync(this.directory, {recursive: true});
    writeFileSync(this.evidencePath, JSON.stringify(evidence));
    this.socket.close();
    if (this.errors.length) throw Error('Chromium coverage collection failed: ' + this.errors.join('; '));
    return evidence;
  }
}
