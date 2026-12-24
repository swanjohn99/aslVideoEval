import {setTimeout as hold} from 'node:timers/promises';
import {classroomBrowser} from '../../tests/helpers/classroom-browser.mjs';
import {preparePhaseFive} from './phase-five.mjs';
import {tile,correction,seek} from '../../tests/helpers/studio-video.mjs';
import {videoPayload} from '../../tests/media-functional/mp4-helper.mjs';

export const captionTexts=[
  'Keep your palm facing outward while moving your hand slowly. '.repeat(3),
  'UnspacedCaption'.repeat(12),
  'First line\nSecond line'
];
export async function prepareCaption(t,name){
  const {app,session}=await classroomBrowser(t);
  const actor=await session('student');
  const clip=await videoPayload('standard');
  const viewport=name==='caption-mobile'?{width:390,height:844}:{width:1440,height:1000};
  const html=`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"></head>
  <body><main style="padding:12px"><h1>Caption CSS specimen</h1><p>Committed synthetic clip. This is a layout specimen, independent of Studio subtitle visibility.</p>
  <div class="video-shell" style="width:100%;aspect-ratio:16/9"><video id="review-video" muted controls playsinline src="/__review/clip.mp4" style="width:100%;height:100%"></video><p id="review-caption" class="feedback-subtitle"></p></div>
  <p>Use Tab to reach the controls and Enter to change the caption.</p><div id="review-controls"><button id="caption-next">Next caption</button><button id="caption-play">Play or pause</button></div></main>
  <script>const texts=${JSON.stringify(captionTexts)};let current=0;const caption=document.querySelector('#review-caption');caption.textContent=texts[0];document.querySelector('#caption-next').onclick=()=>caption.textContent=texts[++current%texts.length];document.querySelector('#caption-play').onclick=()=>{const video=document.querySelector('#review-video');video.paused?video.play():video.pause();};</script></body></html>`;
  return {browser:actor.context.browser(),url:app.url+'/__review/captions',viewport,
    initialize:async context=>{
      await context.route('**/__review/captions',route=>route.fulfill({contentType:'text/html',body:html}));
      await context.route('**/__review/clip.mp4',route=>route.fulfill({contentType:'video/mp4',body:clip.buffer}));
    }};
}
export async function captions(page,step){
  await page.locator('#review-video').evaluate(el=>el.play());
  for(const text of ['Sentence wrapping','Unspaced caption wrapping','Explicit line breaks']){
    step('Review '+text+' and control visibility',true);
    await hold(2500);
    await page.locator('#caption-next').focus();
    await page.keyboard.press('Enter');
  }
  step('Review keyboard focus and legibility with controls visible',true);
  await page.locator('#caption-play').focus();
  await hold(2000);
}
export async function preparePhaseSix(t,name){
  if(name.startsWith('caption-'))return prepareCaption(t,name);
  const setup=await preparePhaseFive(t,'correction');
  return {...setup,viewport:name==='studio-mobile'?{width:390,height:844}:{width:1440,height:1000}};
}
export async function studioLayout(page,step){
  await page.locator(tile).click();
  const marker=page.locator('[data-evaluation-markers] button');
  await marker.focus();
  await page.keyboard.press('Enter');
  step('Review published note and controls at this viewport',true);
  await hold(3000);
  await seek(page,correction,5);
  await page.locator(correction).evaluate(el=>el.play());
  step('Review correction playback and scrolling - synthetic clip',true);
  await hold(3000);
  await page.locator('#studio-evaluation-published-feedback-note').scrollIntoViewIfNeeded();
  step('Review text readability and clipping after scrolling',true);
  await hold(2000);
}
export const phaseSix={'caption-desktop':captions,'caption-mobile':captions,'studio-desktop':studioLayout,'studio-mobile':studioLayout};
