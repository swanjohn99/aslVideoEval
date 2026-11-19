import test from 'node:test';
import assert from 'node:assert/strict';
import {createStudioConnectivity} from '../web/studio-connectivity.js';

function harness(initial = true) {
  const callbacks = new Map(), classes = new Set(), label = {textContent:'',dataset:{},title:''};
  const win = {
    addEventListener(name, fn) {callbacks.set(name,fn);},
    removeEventListener(name) {callbacks.delete(name);},
    dispatchEvent(event) {callbacks.get(event.type)?.(event);}
  };
  const nav = {onLine:initial};
  const header = {classList:{toggle(name,on){if(on)classes.add(name);else classes.delete(name);}}};
  return {win,nav,header,label,classes,emit:name=>callbacks.get(name)?.(),events:callbacks};
}
test('offline event updates the existing header indicator without a timer', async () => {
  const h=harness(), status=createStudioConnectivity({navigator:h.nav,window:h.win,fetcher:async()=>({ok:true})});
  const dispose=status.mount({header:h.header,label:h.label});
  assert.equal(h.label.textContent,'Online');
  h.nav.onLine=false;h.emit('offline');
  assert.equal(status.isOffline(),true);
  assert.equal(h.label.textContent,'Offline');
  assert.equal(h.classes.has('studio-offline'),true);
  dispose();
});
test('network failure enters offline mode, online event probes and restores', async () => {
  const h=harness(); let attempts=0;
  const status=createStudioConnectivity({navigator:h.nav,window:h.win,
    fetcher:async()=>{attempts++;return {ok:true};}});
  status.mount({header:h.header,label:h.label});
  status.reportFailure(new TypeError('Failed to fetch'));
  assert.equal(status.isOffline(),true);
  h.emit('online');
  await status.probe();
  assert.equal(status.isOffline(),false);
  assert.equal(h.label.textContent,'Online');
  assert.ok(attempts>=1);
});
test('HTTP or abort errors do not misreport offline', () => {
  const h=harness(), status=createStudioConnectivity({navigator:h.nav,window:h.win});
  status.reportFailure(Object.assign(new Error('Unauthorized'),{status:401}));
  assert.equal(status.isOffline(),false);
  status.reportFailure(Object.assign(new Error('cancel'),{name:'AbortError'}));
  assert.equal(status.isOffline(),false);
});
