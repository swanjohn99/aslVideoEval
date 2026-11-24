import test from 'node:test';
import assert from 'node:assert/strict';
import {attachPlaybackSpeedControls, PLAYBACK_SPEEDS} from '../web/playback-speed.js';

function element() {
  return {attributes:{},children:[],classList:{add(){}},
    setAttribute(key,value){this.attributes[key]=value;},
    addEventListener(name,callback){this[name]=callback;},
    replaceChildren(...children){this.children=children;}};
}
test('shared playback controls expose all nine requested speeds, default to 1x and update related video',()=>{
  const video={...element(),ownerDocument:{createElement:element},after(controls){this.controls=controls;}};
  const correction={}, changes=[];
  const controls=attachPlaybackSpeedControls(video,{relatedVideos:[correction],onChange:rate=>changes.push(rate)});
  assert.deepEqual(PLAYBACK_SPEEDS,[0.25,0.5,0.75,1,1.25,1.5,2,2.5,3]);
  assert.deepEqual(controls.children.map(button=>button.textContent),['0.25x','0.5x','0.75x','1x','1.25x','1.5x','2x','2.5x','3x']);
  assert.equal(video.controls,controls);
  assert.equal(video.playbackRate,1);
  assert.equal(controls.children[3].attributes['aria-pressed'],'true');
  controls.children[7].click();
  assert.equal(video.playbackRate,2.5);
  assert.equal(video.defaultPlaybackRate,2.5);
  assert.equal(correction.playbackRate,2.5);
  assert.equal(controls.children[3].attributes['aria-pressed'],'false');
  assert.equal(controls.children[7].attributes['aria-pressed'],'true');
  assert.deepEqual(changes,[1,2.5]);
});
test('shared playback controls can mount into an existing transport',()=>{
  const container=element();
  const video={...element(),ownerDocument:{createElement:element}};
  assert.equal(attachPlaybackSpeedControls(video,{container,initialRate:3}),container);
  assert.equal(video.playbackRate,3);
  assert.equal(container.children[8].attributes['aria-pressed'],'true');
});

test('all speed buttons set the correct rate and selected state',()=>{
  const video={...element(),ownerDocument:{createElement:element},after(){}};
  const controls=attachPlaybackSpeedControls(video);
  for (const [index,rate] of PLAYBACK_SPEEDS.entries()) {
    controls.children[index].click();
    assert.equal(video.playbackRate,rate);
    assert.equal(video.defaultPlaybackRate,rate);
    assert.deepEqual(controls.children.map(button=>button.attributes['aria-pressed']),
      PLAYBACK_SPEEDS.map(value=>String(value===rate)));
  }
});
