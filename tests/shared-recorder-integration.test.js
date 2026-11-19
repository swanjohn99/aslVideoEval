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
      hideCorrection(){},pausePreview(){},updateHint(){},
      recordStudentSubmission:async value=>{options=value;},
      work:async(_label,operation)=>{try {await operation();} catch {}},
      upload:async file=>{uploads.push(file);return {id:file.name};},
      remember(){},dirty(){},renderLibrary(){},uid:()=>String(state.library.length),now:()=>0,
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
