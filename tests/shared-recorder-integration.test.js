import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const source=path=>readFileSync(new URL('../web/'+path,import.meta.url),'utf8');
test('teacher, library and student entries share the same recorder',()=>{
  const app=source('app.js'),html=source('index.html'),shared=source('student-recorder.js');
  const recorder=source('unified-recorder.js');
  assert.match(app,/openRecorder\('library'\)/);
  assert.match(app,/openRecorder\('section'\)/);
  assert.match(app,/recordStudentSubmission\(\{/);
  assert.doesNotMatch(app,/function startRecording\(|function useRecording\(|storage\.trimAsset\(/);
  assert.doesNotMatch(html,/id="recorder-dialog"/);
  assert.match(shared,/recordCameraVideo as recordStudentSubmission/);
  assert.match(recorder,/createRecordingCountdown/);
  assert.match(recorder,/Do not record audio/);
  assert.match(recorder,/audio:!noAudio\.checked/);
  assert.match(recorder,/continuousRecordingOnly/);
  for (const label of ['Record','Stop','Save','Record again','Close']) assert.match(recorder,new RegExp(`['"]${label}['"]`));
  assert.doesNotMatch(recorder,/titleInput|tagInput|feedbackNote|Save to Library|Attach recording|Submit recording/);
});

test('timed evaluation and standalone Slide Recorder remain separate capture interfaces',()=>{
  const timed=source('timed-evaluation.js');
  const shared=source('student-recorder.js');
  const slide=readFileSync(new URL('../slide-recorder/src/direct-recording.ts',import.meta.url),'utf8');
  assert.match(timed,/new MediaRecorder/);
  assert.match(slide,/getUserMedia/);
  assert.doesNotMatch(timed,/recordCameraVideo/);
  assert.doesNotMatch(slide,/recordCameraVideo/);
  assert.match(shared,/recordCameraVideo as recordStudentSubmission/);
});

test('startup event registrations refer to existing elements and handlers',()=>{
  const app=source('app.js'),html=source('index.html');
  const ids=new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(match=>match[1]));
  for (const match of app.matchAll(/\$\('([^']+)'\)\.addEventListener\(/g)) {
    assert.ok(ids.has(match[1]),`Missing event target #${match[1]}`);
  }
  assert.doesNotMatch(app,/syncRecordSubtitle|cancelRecorder/);
});

for (const retake of [false,true]) {
  test(`failed save ${retake?'then retake uploads the new file':'retry reuses the same upload'}`,async()=>{
    const app=source('app.js');
    const recorder=app.slice(app.indexOf('async function openRecorder('),app.indexOf('function syncCorrectionControl()'));
    let options,saves=0;
    const uploads=[],state={session:{countdown:0},library:[]};
    const context={teacherRecorderActive:false,busy:false,isLmsStudent:false,cloudStorage:false,
      isLmsTeacher:false,state,submission:()=>null,reviewLocked:()=>false,
      hideCorrection(){},pausePreview(){},applyShortcutLabels(){},
      recordStudentSubmission:async value=>{options=value;},
      work:async(_label,operation)=>{try {await operation();} catch {}},
      upload:async file=>{uploads.push(file);return {id:file.name};},
      remember(){},dirty(){},renderLibrary(){},editLibrary(){},uid:()=>String(state.library.length),now:()=>0,
      saveNow:async()=>{if (++saves===1) throw new Error('Temporary save failure');},notify(){},console};
    vm.createContext(context);
    vm.runInContext(recorder+';globalThis.openRecorder=openRecorder;',context);
    await context.openRecorder('library');
    const first=new File(['first'],'first.webm'),second=retake?new File(['second'],'second.webm'):first;
    const metadata={title:'Recorded clip',tags:[]};
    await assert.rejects(options.onSubmit(first,metadata),/could not be saved/);
    await options.onSubmit(second,metadata);
    assert.deepEqual(uploads,retake?[first,second]:[first]);
    assert.equal(state.library.at(-1).asset_id,second.name);
    assert.equal(saves,2);
  });
}


for (const replacing of [false, true]) {
  test(`teacher feedback ${replacing ? 'Replace recording' : 'Record'} opens the student recorder UI`, async () => {
    const app=source('app.js');
    const recorder=app.slice(app.indexOf('async function openRecorder('),app.indexOf('function syncCorrectionControl()'));
    const section={id:'feedback-1',clips:replacing?[{asset_id:'old-clip'}]:[]};
    const submissionItem={id:'submission-1'};
    let options,uploaded=0,saved=0;
    const context={teacherRecorderActive:false,busy:false,isLmsStudent:false,cloudStorage:false,
      isLmsTeacher:true,state:{session:{countdown:9},library:[]},
      submission:()=>submissionItem,feedback:()=>section,reviewLocked:()=>false,
      hasResponseRange:()=>true,ensureFeedback:()=>true,
      hideCorrection(){},pausePreview(){},applyShortcutLabels(){},
      recordStudentSubmission:async value=>{options=value;},
      work:async(_label,operation)=>operation(),
      upload:async()=>{uploaded++;return {id:'new-clip'};},
      attachAsset:(assetId,title)=>{section.clips=[{asset_id:assetId,title}];return true;},
      saveNow:async()=>{saved++;},notify(){},console};
    vm.createContext(context);
    vm.runInContext(recorder+';globalThis.openRecorder=openRecorder;',context);
    await context.openRecorder('section');
    assert.ok(options,'shared recorder should be opened');
    // Omitted presentation overrides inherit the student assignment recorder defaults.
    for (const key of ['title','defaultNoAudio','countdownSeconds','showClipDetails','showFeedbackNote'])
      assert.equal(Object.hasOwn(options,key),false,`Unexpected teacher-only recorder option: ${key}`);
    assert.equal(options.submitLabel,'Save');
    await options.onSubmit(new File(['recorded'],'feedback.webm'));
    assert.equal(section.clips[0].asset_id,'new-clip');
    assert.equal(uploaded,1);
    assert.equal(saved,1);
    options.onClose();
    assert.equal(context.teacherRecorderActive,false);
  });
}
