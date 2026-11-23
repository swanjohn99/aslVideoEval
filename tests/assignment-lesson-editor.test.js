import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {hasAssignmentLessonContent,lessonHasVideo,flattenLessonText,lessonNodeContainsImage}
  from '../web/assignment-lesson.js';

const html=readFileSync(new URL('../web/cloud-portal.html',import.meta.url),'utf8');
const portal=readFileSync(new URL('../web/cloud-portal.js',import.meta.url),'utf8');
const server=readFileSync(new URL('../cloudflare/lms.js',import.meta.url),'utf8');
const library=readFileSync(new URL('../web/teaching-library.js',import.meta.url),'utf8');

test('a single assignment lesson needs a description or one existing/pending media asset',()=>{
  assert.equal(hasAssignmentLessonContent(),false);
  assert.equal(hasAssignmentLessonContent({description:'   '}),false);
  assert.equal(hasAssignmentLessonContent({description:'Practice signs'}),true);
  assert.equal(hasAssignmentLessonContent({assetId:'r2-video'}),true);
  assert.equal(hasAssignmentLessonContent({file:{size:4}}),true);
  assert.equal(hasAssignmentLessonContent({library:{job_id:'background-upload'}}),true);
  assert.equal(lessonHasVideo({library:{description:[{type:'text',text:'Only text'}]}}),false);
  assert.match(server,/text\(body\.description \?\? '', 10000, false\)/);
});

test('assignment uses one lesson card and places extras after title, description, video',()=>{
  const card=html.match(/<section id="lesson-authoring-card"[\s\S]*?<\/section>\s*<div class="actions"/)?.[0];
  assert.ok(card);
  const ids=['assignment-lesson-heading','name-label','description-label',
    'assignment-preview-panel','assignment-video-record','assignment-video-upload',
    'assignment-video-library','assignment-video-assignment-library','assignment-video-save-library',
    'assignment-extras','assignment-continuous-label','create-quiz',
    'assignment-regular-toggle','assignment-timed-toggle','assignment-extra-time',
    'assignment-max-attempts','evaluation-attempts'];
  let previous=-1;
  for(const id of ids) {
    const index=card.indexOf('id="'+id+'"');
    assert.ok(index>previous,id+' is present in the correct order');
    previous=index;
  }
  assert.equal(html.match(/id="assignment-video-preview"/g).length,1);
  assert.match(html,/One lesson per assignment/);
  assert.match(portal,/\$\('assignment-extras'\)\.hidden = !assignment/);
  assert.match(portal,/\$\('assignment-regular-toggle'\)\.onclick=/);
});

test('timed-only controls and attempts remain behind the existing mode toggle',()=>{
  assert.match(portal,/\$\('assignment-extra-time-label'\)\.hidden = !timedAssignmentEnabled/);
  assert.match(portal,/\$\('assignment-attempts-label'\)\.hidden = !timedAssignmentEnabled/);
  assert.match(portal,/\$\('evaluation-attempts'\)\.hidden = !timedAssignmentEnabled/);
  assert.match(portal,/\$\('assignment-regular-toggle'\)\.setAttribute\('aria-pressed'/);
  assert.match(portal,/\$\('assignment-max-attempts'\)\.value = current\?\.max_attempts \?\? 1/);
  assert.match(portal,/if \(timedAssignmentEnabled\) void loadEvaluationAttempts\(current.id\)/);
});

test('both source libraries reuse the same attachment workflow without copying media',()=>{
  assert.match(portal,/teachingLibrary\.open\('unit',\{select:true\}\)/);
  assert.match(portal,/teachingLibrary\.open\('assignment',\{select:true\}\)/);
  assert.match(portal,/await attachSelectedLibraryVideo\(/);
  assert.match(portal,/else await queueAssignmentVideo\(/);
  assert.match(library,/async function saveFromEditor\(\{type,assetId,jobId,localId,title,description=''/);
  assert.match(library,/if\(!assetId&&!jobId&&!hasTeachingDescription\(nodes\)\)/);
});

test('structured Library descriptions are never inserted as unsafe HTML',()=>{
  const nodes=[
    {type:'p',children:[{type:'strong',children:[{type:'text',text:'Practice <b>ASL</b>'}]}]},
    {type:'p',children:[{type:'img',src:'data:image/jpeg;base64,AA=='},{type:'text',text:'Again'}]}
  ];
  assert.equal(flattenLessonText(nodes),'Practice <b>ASL</b>\nAgain');
  assert.equal(lessonNodeContainsImage(nodes[1]),true);
  assert.equal(lessonNodeContainsImage(nodes[0]),false);
  assert.match(portal,/form\.elements\.description\.value = plain\.slice\(0,10000\)/);
});
