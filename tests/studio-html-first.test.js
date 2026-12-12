import test from 'node:test';
import assert from 'node:assert/strict';
import {studioAssignmentDeadline,studioMultiVersionGroups} from '../web/studio-assignment-deadline.js';
import {readFileSync} from 'node:fs';
import {loadedLocalVideoSource, localVideoFilename, mountLocalVideoDownload} from '../web/video-actions.js';
const source = path => readFileSync(new URL('../'+path,import.meta.url),'utf8');
const html=source('web/index.html'), app=source('web/app.js'), discussion=source('web/unit-discussion.js');
const build=source('scripts/build-cloudflare.mjs'), css=source('web/teacher-studio-navigation.css');
test('cloud build starts in current Studio layout; standalone is unchanged',()=>{
  assert.match(build,/data-studio-startup/);
  assert.match(build,/workspace teacher-right-navigation teacher-content-compact/);
  assert.match(html,/id="studio-startup" aria-label="Opening Studio" hidden/);
  assert.match(css,/html\[data-studio-startup\] \.workspace > :not\(#studio-startup\)/);
  assert.match(app,/render\(\); viewChanged\(\);\s+\$\('studio-startup'\)\.hidden = true;\s+document\.documentElement\.removeAttribute\('data-studio-startup'\)/);
  assert.match(app,/showStudioStartupError\(error\)/);
});
test('stable discussion and common cards use native templates',()=>{
  for(const id of ['studio-discussion-template','studio-content-card-template','studio-comment-card-template','studio-review-group-template'])
    assert.ok(html.includes('<template id="'+id+'">'),id);
  assert.doesNotMatch(discussion,/root\.innerHTML\s*=/);
  for(const id of ['studio-discussion-template','studio-comment-card-template','studio-review-group-template'])
    assert.ok(discussion.includes("cloneTemplate('"+id+"')"),id);
  assert.match(app,/\$\('studio-content-card-template'\)\.content\.firstElementChild\.cloneNode\(true\)/);
  assert.match(app,/\$\('video-list-panel'\)\.addEventListener\('click'/);
});

test('Studio deadline uses the projected due date, class timezone and calendar-day grace across DST',()=>{
  const due=Date.parse('2027-03-13T22:00:00Z');
  const cutoff=Date.parse('2027-03-14T21:00:00Z');
  const item={ends_at:due,closes_at:cutoff,grace_days:1,schedule_timezone:'America/New_York'};
  const deadline=studioAssignmentDeadline(item,'UTC',due);
  assert.match(deadline.label,/Mar 13, 2027, 5:00 PM EST · \+1 day grace/);
  assert.match(deadline.tooltip,/Final submission date: Mar 14, 2027, 5:00 PM EDT/);
  assert.equal(deadline.closed,false);
  assert.equal(studioAssignmentDeadline(item,'UTC',cutoff).closed,true);
  assert.match(studioAssignmentDeadline({...item,closes_at:due},'UTC',due).tooltip,/Submissions close early:/);
  assert.doesNotMatch(studioAssignmentDeadline({...item,grace_days:0,closes_at:due},'UTC',due-1).label,/grace/);
  assert.equal(studioAssignmentDeadline({ends_at:null,grace_days:3}),null);
});
test('ordinary and singleton replacement assignments do not repeat their titles in group headings',()=>{
  assert.deepEqual([...studioMultiVersionGroups([
    {groupId:'a',assignmentId:'a'},{groupId:'a',assignmentId:'a'},
    {groupId:'b',assignmentId:'b2'},
    {groupId:'c',assignmentId:'c'},{groupId:'c',assignmentId:'c2'}
  ])],['c']);
  assert.match(html,/class="teacher-content-deadline" hidden/);
  assert.match(app,/compact&&!multiVersionGroups.has\(groupId\)/);
});

test('Studio midnight due label uses inclusive date and tooltip preserves actual cutoff',()=>{
  const due=Date.UTC(2027,0,11,5),item={ends_at:due,closes_at:due,grace_days:0,schedule_timezone:'America/New_York',closed:true};
  const d=studioAssignmentDeadline(item,'UTC',due-1);
  assert.match(d.label,/Due Jan 10, 2027 \(end of day\)/);
  assert.match(d.tooltip,/Exact scheduled cutoff: Jan 11, 2027, 12:00 AM EST/);
  assert.equal(d.closed,false);
});


test('Studio local downloads are independent playback buttons and use the loaded source',()=>{
  const actions=source('web/video-actions.js');
  assert.match(html,/id="fullscreen"[^>]*>Full screen<\/button><button id="download-current-video"/);
  assert.match(html,/data-fullscreen>Full screen<\/button>\s*<button[^>]*data-download-video/);
  assert.match(discussion,/mountLocalVideoDownload\(\$\('\[data-download-video\]'\)/);
  assert.match(app,/mountLocalVideoDownload\(\$\('download-current-video'\)/);
  assert.match(actions,/source\?\.startsWith\('blob:'\)/);
  assert.match(actions,/fetch\(target\.source\)/);
  assert.doesNotMatch(actions,/storage\.videoBlob|authorizeMedia|\/api\//);
});

test('local source requires a connected, ready player with matching Blob src',()=>{
  const player={isConnected:true,hidden:false,readyState:1,currentSrc:'blob:cached',getAttribute:()=> 'blob:cached'};
  assert.equal(loadedLocalVideoSource(player),'blob:cached');
  assert.equal(loadedLocalVideoSource({...player,readyState:0}),null);
  assert.equal(loadedLocalVideoSource({...player,hidden:true}),null);
  assert.equal(loadedLocalVideoSource({...player,error:{}}),null);
  assert.equal(loadedLocalVideoSource({...player,currentSrc:'blob:old'}),null);
  assert.equal(loadedLocalVideoSource({...player,currentSrc:'/media/asset',getAttribute:()=>'/media/asset'}),null);
  assert.equal(localVideoFilename('response.mp4','video/webm'),'response.webm');
  assert.equal(localVideoFilename('response','video/quicktime'),'response.mov');
});

test('local download uses original bytes and refuses stale or remote sources',async()=>{
  const original={observer:globalThis.MutationObserver,fetch:globalThis.fetch,document:globalThis.document,setTimeout:globalThis.setTimeout};
  const first=new Blob(['first-original'],{type:'video/webm'});
  const second=new Blob(['second-original'],{type:'video/mp4'});
  const firstUrl=URL.createObjectURL(first),secondUrl=URL.createObjectURL(second);
  let src=firstUrl,assetId='first',click,reads=[],saved=[],notices=[],hold=false,release;
  const player={isConnected:true,hidden:false,readyState:1,get currentSrc(){return src;},getAttribute:()=>src,
    addEventListener(){},removeEventListener(){}};
  const button={isConnected:true,addEventListener(name,handler){click=handler;},removeEventListener(){}};
  let mounted;
  try {
    globalThis.MutationObserver=class{observe(){}disconnect(){}};
    globalThis.fetch=async url=>{
      reads.push(url);
      if(hold)await new Promise(resolve=>{release=resolve;});
      return original.fetch(url);
    };
    globalThis.document={body:{append(){}},createElement:()=>({click(){saved.push({url:this.href,name:this.download});},remove(){}})};
    globalThis.setTimeout=()=>0;
    mounted=mountLocalVideoDownload(button,{players:[player],getTarget:()=>({player,assetId,filename:assetId}),notify:(...args)=>notices.push(args)});
    assert.equal(button.hidden,false);
    await click({stopPropagation(){}});
    assert.deepEqual(reads,[firstUrl]);
    assert.equal(saved[0].name,'first.webm');
    assert.equal(await (await original.fetch(saved[0].url)).text(),'first-original');
    hold=true;
    const pending=click({stopPropagation(){}});
    assert.equal(button.disabled,true);
    src=secondUrl;assetId='second';mounted.sync();release();await pending;
    assert.equal(saved.length,1);
    assert.equal(notices.at(-1)[1],true);
    hold=false;
    src='/media/second';mounted.sync();
    assert.equal(button.hidden,true);
    await click({stopPropagation(){}});
    assert.deepEqual(reads,[firstUrl,firstUrl]);
    src=secondUrl;mounted.sync();
    await click({stopPropagation(){}});
    assert.equal(saved[1].name,'second.mp4');
    assert.equal(await (await original.fetch(saved[1].url)).text(),'second-original');
  } finally {
    mounted?.destroy();
    for(const url of [firstUrl,secondUrl,...saved.map(file=>file.url)])URL.revokeObjectURL(url);
    globalThis.MutationObserver=original.observer;globalThis.fetch=original.fetch;
    globalThis.document=original.document;globalThis.setTimeout=original.setTimeout;
  }
});

test('archive UI preview is student-only and uses isolated sample markup',()=>{
  assert.match(html,/<div class="assignment-picker"><span id="video-path" class="video-path"><\/span><button id="studio-archive-preview-open"[^>]* hidden>Archived classes<\/button>/);
  assert.match(html,/<dialog id="studio-archive-preview"/);
  assert.match(html,/data-archive-header-preview hidden/);
  assert.match(html,/disabled title="Import will be implemented separately">Import archive from file/);
  assert.match(html,/Back to online mode/);
  assert.match(app,/\$\('studio-archive-preview-open'\)\.hidden = !\(cloudStorage && isLmsStudent\)/);
  const preview=app.slice(app.indexOf("const archivePreview = $('studio-archive-preview');"),app.indexOf("archivePreview.addEventListener('keydown'")).replace(/^\s*\/\/.*$/gm,'');
  assert.ok(preview.includes("openDialog('studio-archive-preview')"));
  assert.ok(preview.includes("archivePreview.addEventListener('close', resetArchivePreview)"));
  assert.doesNotMatch(preview,/\b(?:fetch|storage|indexedDB|navigateStudioContext|navigateStudioAssignment|localStorage)\s*[.(]/);
  const styles=source('web/style.css');
  assert.match(styles,/\.studio-archive-preview-header\{background:var\(--ui-warning-surface\)/);
});
