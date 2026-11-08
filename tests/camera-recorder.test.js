import assert from 'node:assert/strict';
import test from 'node:test';
import {createCameraRecorder} from '../web/camera-recorder.js';

test('shared recorder pauses, resumes and stops without counting paused time', async () => {
  const nativeRecorder = globalThis.MediaRecorder;
  const nativePerformance = globalThis.performance;
  let now = 0;
  class FakeRecorder {
    static isTypeSupported() { return true; }
    constructor() { this.state = 'inactive'; this.mimeType = 'video/webm'; }
    start() { this.state = 'recording'; }
    pause() { this.state = 'paused'; }
    resume() { this.state = 'recording'; }
    stop() { this.state = 'inactive'; this.ondataavailable?.({data: new Blob(['clip'])}); this.onstop?.(); }
  }
  try {
    globalThis.MediaRecorder = FakeRecorder;
    Object.defineProperty(globalThis, 'performance', {configurable: true, value: {now: () => now}});
    let complete;
    const history = [];
    const recorder = createCameraRecorder({
      onStateChange: status => history.push(status),
      onComplete: (blob, seconds) => {complete = {blob, seconds};},
    });
    recorder.start({getTracks: () => []});
    now = 1500;
    recorder.pause();
    assert.equal(recorder.elapsed, 1.5);
    now = 6500;
    assert.equal(recorder.elapsed, 1.5);
    recorder.resume();
    now = 8000;
    recorder.stop();
    assert.equal(complete.seconds, 3);
    assert.equal(complete.blob.size, 4);
    assert.deepEqual(history, ['recording', 'paused', 'recording', 'stopping', 'stopped']);
    recorder.dispose();
    assert.equal(recorder.state, 'idle');
  } finally {
    if (nativeRecorder === undefined) delete globalThis.MediaRecorder;
    else globalThis.MediaRecorder = nativeRecorder;
    Object.defineProperty(globalThis, 'performance', {configurable: true, value: nativePerformance});
  }
});

test('shared recorder can stop while paused and still produce a clip', () => {
  const native = globalThis.MediaRecorder;
  const nativePerformance = globalThis.performance;
  let now = 0;
  class FakeRecorder {
    static isTypeSupported() { return true; }
    constructor() { this.state = 'inactive'; this.mimeType = 'video/webm'; }
    start() { this.state = 'recording'; }
    pause() { this.state = 'paused'; }
    stop() { this.state = 'inactive'; this.ondataavailable?.({data: new Blob(['ok'])}); this.onstop?.(); }
  }
  try {
    globalThis.MediaRecorder = FakeRecorder;
    Object.defineProperty(globalThis, 'performance', {configurable: true, value: {now: () => now}});
    let duration;
    const recorder = createCameraRecorder({onComplete: (_blob, seconds) => {duration = seconds;}});
    recorder.start({});
    now = 2000; recorder.pause();
    now = 12000; recorder.stop();
    assert.equal(duration, 2);
    assert.equal(recorder.state, 'stopped');
    recorder.dispose();
  } finally {
    if (native === undefined) delete globalThis.MediaRecorder;
    else globalThis.MediaRecorder = native;
    Object.defineProperty(globalThis, 'performance', {configurable: true, value: nativePerformance});
  }
});
