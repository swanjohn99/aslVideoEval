import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_CLOSED_TOOLTIP,
  createUploaderPlayerActions,
  updateUploaderPlayerActions,
  refreshUploaderPlayerLock,
  checkPlayerReplacementLock
} from '../web/uploader-player-actions.js';

function makeElement() {
  return {
    dataset: {},hidden: false,children: [],title: '',listeners:{},
    addEventListener(name,listener) {this.listeners[name]=listener;},
    append(...children) {this.children.push(...children);},
    setAttribute(name,value) {this[name]=value;},
    querySelectorAll(selector) {
      if (selector === '[data-uploader-action]')
        return this.children.filter(child => child.dataset.uploaderAction);
      return [];
    },
    querySelector(selector) {
      if (selector === '[data-uploader-closed]')
        return this.children.find(child => Object.hasOwn(child.dataset,'uploaderClosed')) || null;
      return null;
    }
  };
}

function withPlayer(callback) {
  const previous = globalThis.document;
  globalThis.document = {createElement: () => makeElement()};
  try {return callback();}
  finally {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  }
}

test('closed player uses neutral default tooltip and hides only record/upload',()=>{
  withPlayer(()=>{
    const actions = createUploaderPlayerActions();
    const label = actions.querySelector('[data-uploader-closed]');
    assert.equal(label.title,'Re-recording or re-uploading is no longer allowed.');
    assert.equal(label.title,DEFAULT_CLOSED_TOOLTIP);
    updateUploaderPlayerActions(actions,{isUploader:true,closed:true,hasVideo:true});
    const buttons=Object.fromEntries(actions.querySelectorAll('[data-uploader-action]')
      .map(button=>[button.dataset.uploaderAction,button]));
    assert.equal(actions.hidden,false);
    assert.equal(label.hidden,false);
    assert.equal(buttons.record.hidden,true);
    assert.equal(buttons.upload.hidden,true);
    assert.equal(buttons.download.hidden,false);
    assert.equal(label.textContent,'Record/upload closed');
  });
});

test('interface tooltip override persists across ordinary refreshes and can reset',()=>{
  withPlayer(()=>{
    const actions=createUploaderPlayerActions({closedTooltip:'This session has ended.'});
    const label=actions.querySelector('[data-uploader-closed]');
    assert.equal(label.title,'This session has ended.');
    updateUploaderPlayerActions(actions,{isUploader:true,closed:true});
    assert.equal(label.title,'This session has ended.');
    updateUploaderPlayerActions(actions,{isUploader:true,closed:true,
      closedTooltip:'Review has started.'});
    assert.equal(label.title,'Review has started.');
    updateUploaderPlayerActions(actions,{isUploader:true,closed:false,closedTooltip:null});
    assert.equal(label.title,DEFAULT_CLOSED_TOOLTIP);
    assert.equal(label.hidden,true);
    updateUploaderPlayerActions(actions,{isUploader:true,closed:true,closedTooltip:''});
    assert.equal(label.title,DEFAULT_CLOSED_TOOLTIP);
  });
});

test('toolbar visibility remains controlled by uploader permission',()=>{
  withPlayer(()=>{
    const actions=createUploaderPlayerActions();
    updateUploaderPlayerActions(actions,{isUploader:false,closed:true});
    assert.equal(actions.hidden,true);
    updateUploaderPlayerActions(actions,{isUploader:true,closed:false,hasVideo:false});
    assert.equal(actions.hidden,false);
    assert.equal(actions.querySelector('[data-uploader-closed]').hidden,true);
    assert.equal(actions.querySelectorAll('[data-uploader-action]')
      .find(button=>button.dataset.uploaderAction==='download').hidden,true);
  });
});

test('new player selection reads D1 once and hides Record/Upload on a lock',async()=>{
  const actions=withPlayer(()=>createUploaderPlayerActions({
    checkReplacementLock:async destination=>{
      assert.deepEqual(destination,{kind:'library',resourceId:'clip-1'});
      return {replacement_not_allowed:true};
    }
  }));
  updateUploaderPlayerActions(actions,{
    isUploader:true,hasVideo:true,destination:{kind:'library',resourceId:'clip-1'}
  });
  const result=await refreshUploaderPlayerLock(actions);
  assert.equal(result.locked,true);
  const buttons=Object.fromEntries(actions.querySelectorAll('[data-uploader-action]')
    .map(button=>[button.dataset.uploaderAction,button]));
  assert.equal(buttons.record.hidden,true);
  assert.equal(buttons.upload.hidden,true);
  assert.equal(buttons.download.hidden,false);
  assert.equal(actions.querySelector('[data-uploader-closed]').hidden,false);
});

test('late D1 response from previous video never locks the newly selected video',async()=>{
  const resolvers=new Map();
  const actions=withPlayer(()=>createUploaderPlayerActions({
    checkReplacementLock:destination=>new Promise(resolve=>resolvers.set(destination.resourceId,resolve))
  }));
  updateUploaderPlayerActions(actions,{isUploader:true,destination:{kind:'asset',resourceId:'old'}});
  const first=refreshUploaderPlayerLock(actions);
  await Promise.resolve();
  updateUploaderPlayerActions(actions,{isUploader:true,destination:{kind:'asset',resourceId:'new'}});
  const second=refreshUploaderPlayerLock(actions);
  await Promise.resolve();
  resolvers.get('old')({replacement_not_allowed:true});
  assert.equal((await first).status,'stale');
  assert.equal(actions.querySelector('[data-uploader-closed]').hidden,true);
  resolvers.get('new')({replacement_not_allowed:false});
  assert.equal((await second).locked,false);
  assert.equal(actions.querySelector('[data-uploader-closed]').hidden,true);
});

test('click refreshes D1 without cancelling user activation; offline and unconfigured skip',async()=>{
  let offline=false,locked=false,queries=0;
  const actions=withPlayer(()=>createUploaderPlayerActions({
    checkReplacementLock:async()=>{queries++;return {replacement_not_allowed:locked};},
    isOffline:()=>offline
  }));
  const record=actions.querySelectorAll('[data-uploader-action]')
    .find(button=>button.dataset.uploaderAction==='record');
  let prevented=false;
  const click=()=>actions.listeners.click({
    target:record,preventDefault(){prevented=true;},
    stopImmediatePropagation(){prevented=true;}
  });
  updateUploaderPlayerActions(actions,{isUploader:true,destination:{kind:'asset',resourceId:'clip'}});
  await refreshUploaderPlayerLock(actions);
  assert.equal(queries,1);
  locked=true;
  click();
  await refreshUploaderPlayerLock(actions);
  assert.equal(queries,2);
  assert.equal(prevented,false);
  assert.equal(record.hidden,true);
  // An already known permanent lock cannot be undone by an offline read.
  offline=true;
  updateUploaderPlayerActions(actions,{isUploader:true,destination:{kind:'asset',resourceId:'clip'}});
  assert.equal(record.hidden,true);
  updateUploaderPlayerActions(actions,{isUploader:true,destination:null});
  assert.equal(record.hidden,false);
  click();
  assert.equal(queries,2);
});

test('all players use the same encoded, authenticated lookup endpoint',async()=>{
  const requests=[];
  const result=await checkPlayerReplacementLock(async path=>{
    requests.push(path);
    return {replacement_not_allowed:false};
  },{kind:'unit_video',resourceId:'unit/123'});
  assert.equal(result.replacement_not_allowed,false);
  assert.deepEqual(requests,['/api/media/replacement-lock?kind=unit_video&resource_id=unit%2F123']);
  await assert.rejects(checkPlayerReplacementLock(null,{kind:'asset',resourceId:'x'}),TypeError);
});
