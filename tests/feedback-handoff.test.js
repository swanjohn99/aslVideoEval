import test from 'node:test';
import assert from 'node:assert/strict';
import {createFeedbackHandoff} from '../web/feedback-handoff.js';

class Media extends EventTarget {
  constructor() {
    super();
    this.paused = true;
    this.ended = false;
    this.currentTime = 0;
    this.dataset = {};
    this.attrs = new Map();
    this.plays = 0;
  }
  getAttribute(name) {return this.attrs.get(name) || null;}
  set src(value) {this.attrs.set('src', value);}
  load() {this.currentTime = 0; this.ended = false;}
  play() {
    this.paused = false;
    this.ended = false;
    this.plays++;
    this.dispatchEvent(new Event('play'));
    return Promise.resolve();
  }
  pause() {
    if (!this.paused) {
      this.paused = true;
      this.dispatchEvent(new Event('pause'));
    }
  }
  finish() {
    this.ended = true;
    this.paused = true;
    this.dispatchEvent(new Event('pause'));
    this.dispatchEvent(new Event('ended'));
  }
}

test('signed feedback plays separately and resumes the main video on natural end', async () => {
  const main = new Media(), feedback = new Media(), ready = [];
  await main.play();
  main.pause(); // Timestamp interruption handled by the studio.
  const handoff = createFeedbackHandoff({main, feedback, resolveSource: async () => 'blob:clip', onReady: () => ready.push(true)});
  await handoff.start('signed-1', () => true);
  assert.equal(feedback.paused, false);
  assert.equal(main.paused, true);
  assert.equal(feedback.getAttribute('src'), 'blob:clip');
  assert.deepEqual(ready, [true]);
  feedback.finish();
  assert.equal(main.paused, false);
  assert.equal(main.plays, 2);
});

test('manual pause or manual main play cancels automatic continuation', async () => {
  const main = new Media(), feedback = new Media();
  const handoff = createFeedbackHandoff({main, feedback, resolveSource: async () => 'blob:clip'});
  await handoff.start('signed-1', () => true);
  feedback.pause();
  feedback.finish();
  assert.equal(main.paused, true);
  await handoff.start('signed-1', () => true);
  await main.play();
  assert.equal(feedback.paused, true);
  main.pause();
  feedback.finish();
  assert.equal(main.paused, true);
});

test('a manually played feedback clip pauses an already playing main video', async () => {
  const main = new Media(), feedback = new Media();
  createFeedbackHandoff({main, feedback, resolveSource: async () => 'blob:clip'});
  await main.play();
  await feedback.play();
  assert.equal(main.paused, true);
  assert.equal(feedback.paused, false);
  feedback.finish();
  assert.equal(main.paused, true); // Only automatic handoffs resume.
});

test('seeking away prevents a delayed cache fetch from starting an old clip', async () => {
  const main = new Media(), feedback = new Media();
  let finishFetch;
  const handoff = createFeedbackHandoff({main, feedback, resolveSource: () => new Promise(resolve => {finishFetch = resolve;})});
  const pending = handoff.start('signed-1', () => true);
  handoff.cancel();
  finishFetch('blob:clip');
  await pending;
  assert.equal(feedback.plays, 0);
});

test('clip fetch failure keeps main paused for the written response', async () => {
  const main = new Media(), feedback = new Media(), messages = [];
  const handoff = createFeedbackHandoff({main, feedback,
    resolveSource: async () => {throw new Error('not cached');},
    onError: message => messages.push(message)});
  await handoff.start('missing', () => true);
  assert.equal(main.paused, true);
  assert.match(messages[0], /Feedback video could not play: not cached/);
});
