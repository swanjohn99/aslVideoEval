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
  assert.deepEqual(controls.children.map(button=>button.textContent),['0.25x','0.5x','0.75x','1x','1.25x','1.5x','2x','2.5x','3x','Full screen']);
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
    assert.deepEqual(controls.children.slice(0,9).map(button=>button.attributes['aria-pressed']),
      PLAYBACK_SPEEDS.map(value=>String(value===rate)));
  }
});

test('standalone feedback embeds the exact shared implementation and style',async()=>{
  const {readFileSync}=await import('node:fs');
  const read=name=>readFileSync(new URL('../web/'+name,import.meta.url),'utf8');
  const html=read('student.html');
  const moduleSource=read('playback-speed.js').replace(/^export /gm,'').trimEnd();
  assert.equal(html.split('/* BEGIN GENERATED PLAYBACK SPEED JS */\n')[1].split('\n/* END GENERATED PLAYBACK SPEED JS */')[0],moduleSource);
  const stylesheet=read('video-interface.css');
  const css=stylesheet.slice(stylesheet.indexOf('/* Shared playback-only')).trimEnd();
  assert.equal(html.split('/* BEGIN GENERATED PLAYBACK SPEED CSS */\n')[1].split('\n/* END GENERATED PLAYBACK SPEED CSS */')[0],css);
  assert.match(html,/attachPlaybackSpeedControls\(original,/);
  assert.match(html,/attachPlaybackSpeedControls\(video\)/);
});
test('all ordinary player entry points use shared speed controls',async()=>{
  const {readFileSync}=await import('node:fs');
  const read=name=>readFileSync(new URL('../web/'+name,import.meta.url),'utf8');
  for(const name of ['app.js','teaching-library.js','lesson-content-editor.js','unit-discussion.js','lms.js','unit-lesson-view.js','cloud-portal.js','student-recorder.js','unified-recorder.js','quiz-editor.js','quiz-student.js']){
    assert.match(read(name),/import \{attachPlaybackSpeedControls\} from '\.\/playback-speed\.js';/,name);
    assert.match(read(name),/attachPlaybackSpeedControls\(/,name);
  }
  assert.doesNotMatch(read('student-recorder.js'),/createUploaderPlayerActions/);
  assert.match(read('unified-recorder.js'),/previewSpeeds\.hidden = !ready && !saving/);
  assert.match(read('quiz-student.js'),/player\.addEventListener\('seeking',enforceCheckpoint\)/);
  assert.doesNotMatch(read('quiz-student.js'),/player\.controls\s*=\s*true/);
  assert.doesNotMatch(read('timed-evaluation.js'),/attachPlaybackSpeedControls/);
});

test('shared fullscreen suppresses the native icon and toggles the correct target',async()=>{
  const doc={createElement:element,fullscreenElement:null,async exitFullscreen(){this.fullscreenElement=null;}};
  const video={...element(),ownerDocument:doc,after(){}};
  const target={...element(),async requestFullscreen(){doc.fullscreenElement=this;}};
  const existing=element();
  const controls=attachPlaybackSpeedControls(video,{fullscreenTarget:target,fullscreenButton:existing});
  assert.equal(controls.children.length,9);
  assert.equal(video.attributes.controlslist,'nofullscreen');
  await existing.click();
  assert.equal(doc.fullscreenElement,target);
  await existing.click();
  assert.equal(doc.fullscreenElement,null);
  const preview=attachPlaybackSpeedControls(video);
  assert.equal(preview.children[9].textContent,'Full screen');
});
