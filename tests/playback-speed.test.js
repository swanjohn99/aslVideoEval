import test from 'node:test';
import assert from 'node:assert/strict';
import {attachPlaybackSpeedControls, PLAYBACK_SPEEDS} from '../web/playback-speed.js';

function element() {
  return {attributes:{},children:[],classList:{add(){}},
    setAttribute(key,value){this.attributes[key]=value;},
    addEventListener(name,callback){this[name]=callback;},
    replaceChildren(...children){this.children=children;}};
}
test('shared playback controls expose only the five requested speeds, default to 1x and update related video',()=>{
  const video={...element(),ownerDocument:{createElement:element},after(controls){this.controls=controls;}};
  const correction={}, changes=[];
  const controls=attachPlaybackSpeedControls(video,{relatedVideos:[correction],onChange:rate=>changes.push(rate)});
  assert.deepEqual(PLAYBACK_SPEEDS,[0.75,1,2,2.5,3]);
  assert.deepEqual(controls.children.map(button=>button.textContent),['0.75x','1x','2x','2.5x','3x']);
  assert.equal(video.controls,controls);
  assert.equal(video.playbackRate,1);
  assert.equal(controls.children[1].attributes['aria-pressed'],'true');
  controls.children[3].click();
  assert.equal(video.playbackRate,2.5);
  assert.equal(video.defaultPlaybackRate,2.5);
  assert.equal(correction.playbackRate,2.5);
  assert.equal(controls.children[1].attributes['aria-pressed'],'false');
  assert.equal(controls.children[3].attributes['aria-pressed'],'true');
  assert.deepEqual(changes,[1,2.5]);
});
test('shared playback controls can mount into an existing transport',()=>{
  const container=element();
  const video={...element(),ownerDocument:{createElement:element}};
  assert.equal(attachPlaybackSpeedControls(video,{container,initialRate:3}),container);
  assert.equal(video.playbackRate,3);
  assert.equal(container.children[4].attributes['aria-pressed'],'true');
});
