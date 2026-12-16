import test from 'node:test';
import assert from 'node:assert/strict';
import {createActiveAppSession, isClipResponseAppPath, isClipResponseStudioPath} from '../web/active-app-session.js';

function lockManager() {
  const owners = new Map();
  return {
    request(name, options, callback) {
      assert.deepEqual(options, {mode:'exclusive',ifAvailable:true});
      if (owners.has(name)) return Promise.resolve(callback(null));
      owners.set(name, true);
      return Promise.resolve(callback({name})).finally(() => owners.delete(name));
    },
    owners
  };
}
const tick = () => new Promise(resolve => setImmediate(resolve));
test('same-account tabs are exclusive; close, crash and reload can acquire again', async () => {
  const locks = lockManager(), first = createActiveAppSession({locks}), second = createActiveAppSession({locks});
  assert.equal(await first.acquire('account'), true);
  assert.equal(await second.acquire('account'), false);
  assert.equal(second.snapshot().state, 'blocked');
  first.release();
  await tick();
  assert.equal(await second.retry(), true);
  second.release();
  await tick();
  assert.equal(await first.acquire('account'), true);
  first.close();
});
test('duplicate initialization never runs; repeated acquire is single-flight', async () => {
  const locks = lockManager(), first = createActiveAppSession({locks}), second = createActiveAppSession({locks});
  let started = 0;
  const [a,b] = await Promise.all([first.acquire('user'), first.acquire('user')]);
  assert.equal(a,true); assert.equal(b,true); assert.equal(locks.owners.size,1);
  assert.equal(await second.run('user', () => {started++;}), false);
  assert.equal(started,0);
  first.release();
  await tick();
});
test('account switching, origin-local scope and separate profiles', async () => {
  const locks = lockManager(), a = createActiveAppSession({locks}), b = createActiveAppSession({locks});
  assert.equal(await a.acquire('one'),true);
  assert.equal(await b.acquire('two'),true);
  assert.equal(await a.switchAccount('two'),false);
  b.release();
  await tick();
  assert.equal(await a.retry(),true);
  a.release();
  const otherProfile = createActiveAppSession({locks:lockManager()});
  assert.equal(await otherProfile.acquire('two'),true);
  otherProfile.release();
});
test('hidden tab keeps ownership; unsupported browsers fail closed', async () => {
  const locks = lockManager(), a = createActiveAppSession({locks}), b = createActiveAppSession({locks});
  assert.equal(await a.acquire('person'),true);
  // Neither visibilitychange nor arbitrary time passes release this lock.
  assert.equal(await b.acquire('person'),false);
  const unsupported = createActiveAppSession({locks:null});
  assert.equal(await unsupported.run('person', () => {throw Error('must never run');}), false);
  assert.equal(unsupported.snapshot().state,'unsupported');
  a.release();await tick();
});
test('late asynchronous lock callbacks cannot resurrect an old account', async () => {
  let unblock;
  const locks = {request:async (name, options, callback) => {
    await new Promise(resolve => {unblock=resolve;});
    return callback({name});
  }};
  const gate = createActiveAppSession({locks});
  const first = gate.acquire('old');
  await tick();
  gate.release();
  assert.equal(await first,false);
  unblock();
  await tick();
  assert.equal(gate.snapshot().state,'idle');
});
test('application routes are explicit; recorder and auth routes stay outside gate', () => {
  for (const path of ['/studio','/studio/','/student','/library','/library/','/quiz/session','/lms'])
    assert.equal(isClipResponseAppPath(path),true,path);
  for (const path of ['/classes','/classes/','/recorder','/auth/callback','/api/auth','/login','/slide-recorder','/'])
    assert.equal(isClipResponseAppPath(path),false,path);
});

test('only Studio and its student alias share the exclusive tab lock',()=>{
  for(const path of ['/studio','/studio/','/student','/student/'])
    assert.equal(isClipResponseStudioPath(path),true,path);
  for(const path of ['/classes','/classes/','/quiz','/lms','/library','/studio-other','/login','/'])
    assert.equal(isClipResponseStudioPath(path),false,path);
});
