import test from 'node:test';
import assert from 'node:assert/strict';
import {authoringKey, mountAuthoring} from '../../web/studio-authoring.js';
import {composerModeLabels} from '../../web/studio-composer-labels.js';

const source = {accountId:'user',workspace:'class',documentId:'a:b',nodeId:'c'};

test('source identities distinguish accounts, workspaces, copies and nested nodes', () => {
  const key = authoringKey(source);
  assert.equal(authoringKey({...source,title:'Renamed'}), key);
  for (const name of Object.keys(source)) {
    assert.throws(() => authoringKey({...source,[name]:''}), /Missing/);
    assert.notEqual(authoringKey({...source,[name]:'other'}),key);
  }
  assert.notEqual(authoringKey({...source,documentId:'a',nodeId:'b:c'}),key);
  assert.equal(composerModeLabels().heading,'Add a comment');
  assert.equal(composerModeLabels({hasVideo:true}).heading,'Add a timestamped comment');
  assert.equal(composerModeLabels({hasVideo:true,isStudyMaterial:true}).heading,'Add timestamped instructions');
});

test('a stale editor loses its actions even after receiving the resource lock', async () => {
  const controls = new Map();
  const root = {querySelector(selector) {
    if (!controls.has(selector)) controls.set(selector,new EventTarget());
    return controls.get(selector);
  }};
  const button = name => root.querySelector('[data-authoring-'+name+']');
  let allowed = false, writes = 0, signal;
  const locks = {request:async (name,options,callback) => {
    assert.equal(options.ifAvailable,true);
    assert.match(name,/^clipresponse:studio:authoring:v1:/);
    await callback({name});
  }};
  const config = {source,canEdit:()=>allowed,locks,backLabel:'Back',breadcrumb:'Lesson',
    actions:{back:()=>session.dispose(),text:context=>{signal=context.signal; writes++;}}};
  assert.equal(await mountAuthoring(root,config),null);
  allowed = true;
  assert.equal(await mountAuthoring(root,{...config,locks:{}}),null);
  await assert.rejects(mountAuthoring(root,config),/focus/);
  button('back').focus = () => {};
  const session = await mountAuthoring(root,config);
  assert.equal(await mountAuthoring(root,config),null);
  button('text').dispatchEvent(new Event('click'));
  assert.equal(writes,1);
  allowed = false;
  button('text').dispatchEvent(new Event('click'));
  assert.equal(writes,1);
  button('back').dispatchEvent(new Event('click'));
  session.dispose();
  assert.equal(signal.aborted,true);
  assert.equal(session.active(),false);
  assert.equal(root.inert,true);
});
