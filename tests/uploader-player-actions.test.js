import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_CLOSED_TOOLTIP,
  createUploaderPlayerActions,
  updateUploaderPlayerActions
} from '../web/uploader-player-actions.js';

function makeElement() {
  return {
    dataset: {},hidden: false,children: [],title: '',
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
  try {callback();}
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
