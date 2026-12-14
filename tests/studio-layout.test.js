import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {normalizeStudioLayout,readStudioLayout,studioWidthLimits,clampStudioWidth,studioDragWidth,bindStudioVideoAspect,DEFAULT_STUDIO_LAYOUT} from '../web/studio-layout.js';

test('layout defaults, persisted settings and unavailable storage',()=>{
  assert.deepEqual(normalizeStudioLayout(null),DEFAULT_STUDIO_LAYOUT);
  assert.deepEqual(readStudioLayout({getItem:()=>'{ "side":"left","share":0.42 }'}),{side:'left',share:.42});
  assert.deepEqual(readStudioLayout({getItem:()=>'{'}),DEFAULT_STUDIO_LAYOUT);
  assert.deepEqual(readStudioLayout({getItem(){throw Error('blocked')}}),DEFAULT_STUDIO_LAYOUT);
  assert.deepEqual(normalizeStudioLayout({side:'unknown',share:Infinity}),DEFAULT_STUDIO_LAYOUT);
});
test('divider clamps both panel widths and mirrors drag direction',()=>{
  assert.deepEqual(studioWidthLimits(1000),{available:992,min:260,max:672});
  assert.equal(clampStudioWidth(1000,100),260);
  assert.equal(clampStudioWidth(1000,900),672);
  assert.equal(studioDragWidth('right',350,-50),400);
  assert.equal(studioDragWidth('left',350,50),400);
  const {max,available}=studioWidthLimits(801);
  assert.equal(available-max,320);
});
test('actual video aspect changes with metadata, and cleanup removes listeners',()=>{
  const player=new EventTarget(), values=new Map();
  const shell={style:{setProperty:(k,v)=>values.set(k,v),removeProperty:k=>values.delete(k)}};
  player.videoWidth=1920;player.videoHeight=1080;
  const cleanup=bindStudioVideoAspect(player,shell);
  assert.equal(Number(values.get('--studio-video-aspect')),16/9);
  player.videoWidth=720;player.videoHeight=1280;
  player.dispatchEvent(new Event('resize'));
  assert.equal(Number(values.get('--studio-video-aspect')),9/16);
  player.dispatchEvent(new Event('emptied'));
  assert.equal(values.size,0);
  cleanup();player.dispatchEvent(new Event('loadedmetadata'));
  assert.equal(values.size,0);
});
test('workspace owns the divider and teacher navigation grid, not the live player',()=>{
  const html=readFileSync(new URL('../web/index.html',import.meta.url),'utf8');
  const css=readFileSync(new URL('../web/teacher-studio-navigation.css',import.meta.url),'utf8');
  const app=readFileSync(new URL('../web/app.js',import.meta.url),'utf8');
  assert.match(html,/<main class="workspace">[\s\S]*?<div id="studio-panel-divider" role="separator"/);
  assert.match(css,/grid-template-columns:minmax\(0,1fr\) 8px var\(--studio-side-size\)/);
  assert.match(css,/grid-template-columns:var\(--studio-side-size\) 8px minmax\(0,1fr\)/);
  assert.match(css,/aspect-ratio:var\(--studio-video-aspect,16\/9\)/);
  assert.match(app,/mountStudioLayout\(document.querySelector\('\.workspace'\)\)/);
});

test('Studio has no persistent shortcut or review footer and retains shortcut labels',()=>{
  const html=readFileSync(new URL('../web/index.html',import.meta.url),'utf8');
  const app=readFileSync(new URL('../web/app.js',import.meta.url),'utf8');
  const css=readFileSync(new URL('../web/style.css',import.meta.url),'utf8');
  const navigation=readFileSync(new URL('../web/teacher-studio-navigation.css',import.meta.url),'utf8');
  for (const source of [html,app,css,navigation]) assert.doesNotMatch(source,/\bbottom-bar\b|\bcontext-hint\b|\breview-progress\b/);
  assert.match(app,/function applyShortcutLabels\(\)/);
  assert.match(app,/unitDiscussion\?\.refreshShortcutLabels\?\.\(\)/);
  assert.match(css,/\.workspace\{[^}]*flex:1 1 auto;min-height:0/);
});
