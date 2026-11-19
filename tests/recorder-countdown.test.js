import test from 'node:test';
import assert from 'node:assert/strict';
import {createRecordingCountdown} from '../web/recorder-countdown.js';
function fakeClock(seconds=3) {
  let callback=null;
  const ticks=[], finished=[];
  const countdown=createRecordingCountdown({
    seconds,setTimer(fn,ms){assert.equal(ms,1000);callback=fn;return 1;},
    clearTimer(){callback=null;},
  });
  return {ticks,finished,countdown,start(){countdown.start({onTick:n=>ticks.push(n),onComplete:()=>finished.push(true)});},
    tick(){assert.ok(callback);callback();}};
}
test('three full seconds elapse before capture begins',()=>{
  const c=fakeClock();c.start();assert.deepEqual(c.ticks,[3]);
  c.tick();assert.deepEqual(c.ticks,[3,2]);assert.equal(c.finished.length,0);
  c.tick();assert.deepEqual(c.ticks,[3,2,1]);assert.equal(c.finished.length,0);
  c.tick();assert.deepEqual(c.finished,[true]);assert.equal(c.countdown.active,false);
});
test('canceled countdown does not call onComplete; retake restarts',()=>{
  const c=fakeClock();c.start();c.tick();c.countdown.cancel();
  assert.deepEqual(c.finished,[]);assert.equal(c.countdown.active,false);
  c.start();c.tick();c.tick();c.tick();assert.deepEqual(c.finished,[true]);
});
test('zero seconds starts capture immediately',()=>{
  const c=fakeClock(0);c.start();assert.deepEqual(c.finished,[true]);
  assert.deepEqual(c.ticks,[]);assert.equal(c.countdown.active,false);
});
