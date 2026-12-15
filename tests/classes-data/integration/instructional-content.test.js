import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {defaultAssessment,validateAssessment,validateInstructionalContent,publicAssessment,summarizeAssignmentNotice,EXPECTED_RESPONSE_FORMAT_OPTIONS} from '../../../shared/classes-data/instructional-content.js';
import {definitionRevision,validateWorkspace} from '../../../shared/classes-data/model.js';
import {applyCommand,findEntity} from '../../../web/classes-data/render-model.js';
async function createExamples(){
  let workspace={schema_version:1,teacher_id:'teacher:example',revision:0,classes:[]};
  workspace=applyCommand(workspace,{type:'create',kind:'class',entity:{id:'c',title:'Class'}}).workspace;
  workspace=applyCommand(workspace,{type:'create',kind:'unit',target_id:'c',entity:{id:'u',title:'Unit'}}).workspace;
  workspace=applyCommand(workspace,{type:'create',kind:'assignment',target_id:'u',entity:{id:'a',title:'Assignment'}}).workspace;
  const course=workspace.classes[0],assignment=course.units[0].items[0];
  assignment.definition_revision=await definitionRevision(assignment);
  return {workspace,course,assignment};
}
const quiz=()=>({type:'quiz',written_response_enabled:true,questions:[
  {id:'q:one',timestamp_ms:15000,type:'multiple_choice',question:'What was signed?',choices:['Hello','Goodbye'],correct_choice:0},
  {id:'q:two',timestamp_ms:42000,type:'written_response',question:'Translate the sentence.'}
]});
const submission=()=>({...defaultAssessment(),response_mode:'both',continuous_recording:true,timed_recording:true,time_limit_seconds:120,max_attempts:3});
test('assessment variants are mutually exclusive with strict response and question validation',()=>{
  for(const value of [quiz(),submission(),defaultAssessment(),{...submission(),response_mode:'written'},{...defaultAssessment(),response_mode:'choice'}]){
    assert.deepEqual(validateAssessment(value),value);
  }
  assert.equal(defaultAssessment().response_mode,'choice');
  assert.throws(()=>validateAssessment({...quiz(),response_mode:'video'}),/unknown/);
  assert.throws(()=>validateAssessment({...submission(),questions:[]}),/unknown/);
  assert.throws(()=>validateAssessment({...submission(),response_mode:'invalid'}),/response mode/);
  assert.throws(()=>validateAssessment({...submission(),time_limit_seconds:0}),/time limit/);
  assert.throws(()=>validateAssessment({...quiz(),questions:quiz().questions.reverse()}),/ordered/);
  assert.throws(()=>validateAssessment({...quiz(),questions:[{...quiz().questions[0],correct_choice:2}]}),/correct choice/);
  assert.throws(()=>validateInstructionalContent({type:'assignment',assessment:quiz(),quiz_config:{}}),/exactly one/);
  assert.throws(()=>validateInstructionalContent({type:'lesson',assessment:submission()}),/exactly one/);
  assert.throws(()=>validateInstructionalContent({type:'assignment',publication_state:'published',asset_id:null,assessment:quiz()}),/video reference/);
  assert.throws(()=>validateInstructionalContent({type:'assignment',publication_state:'published',asset_id:'video:one',assessment:defaultAssessment('quiz')}),/at least one/);
  assert.doesNotThrow(()=>validateInstructionalContent({type:'assignment',publication_state:'draft',asset_id:null,assessment:defaultAssessment('quiz')}));
});
test('summarizeAssignmentNotice formats UDL expected response guidance and video recording restrictions',()=>{
  assert.equal(EXPECTED_RESPONSE_FORMAT_OPTIONS.length,4);
  const restricted=summarizeAssignmentNotice(submission());
  assert.equal(restricted.hasRestrictions,true);
  assert.equal(restricted.responseFormatLabel,'Video and written response');
  assert.deepEqual(restricted.restrictions,['Time limit: 120 seconds','Continuous recording (no pause)','3 attempts max']);
  assert.equal(restricted.summaryText,'Expected response: Video and written response · Time limit: 120 seconds · Continuous recording (no pause) · 3 attempts max');

  const choiceOnly=summarizeAssignmentNotice(defaultAssessment('submission'));
  assert.equal(choiceOnly.hasRestrictions,false);
  assert.equal(choiceOnly.responseFormatLabel,"Video or written response — student's choice");
  assert.equal(choiceOnly.summaryText,"Expected response: Video or written response — student's choice");

  const oneAttempt=summarizeAssignmentNotice({...defaultAssessment('submission'),response_mode:'video',max_attempts:1});
  assert.equal(oneAttempt.hasRestrictions,true);
  assert.deepEqual(oneAttempt.restrictions,['1 attempt only']);

  const quizNotice=summarizeAssignmentNotice(quiz());
  assert.equal(quizNotice.hasRestrictions,false);
  assert.deepEqual(quizNotice.noticeItems,[]);
});
test('new lesson and assignment use common JSON content fields; only assignments add assessment',async()=>{
  const e=await createExamples(),unit=e.course.units[0];
  let workspace=e.workspace;
  for(const kind of ['lesson','assignment']){
    const entity={id:'new:'+kind,title:'New '+kind};
    workspace=applyCommand(workspace,{type:'create',kind,target_id:unit.id,entity}).workspace;
    const item=findEntity(workspace,entity.id);
    assert.equal(Object.hasOwn(item,'description'),false);assert.equal(Object.hasOwn(item,'asset_id'),false);
    assert.deepEqual(item.comments,[]);assert.equal(item.publication_state,'draft');
    assert.equal(Object.hasOwn(item,'assessment'),kind==='assignment');
  }
  const description={type:'doc',content:[{type:'paragraph',content:[{type:'text',text:'Practice',marks:[{type:'bold'}]}]},{type:'image',attrs:{asset_id:'image:one'}},{type:'attachment',attrs:{asset_id:'attachment:one'}}]};
  for(const kind of ['lesson','assignment']){
    workspace=applyCommand(workspace,{type:'patch',target_id:'new:'+kind,fields:{description,asset_id:'video:one'}}).workspace;
    assert.deepEqual(findEntity(workspace,'new:'+kind).description,description);
  }
  workspace=applyCommand(workspace,{type:'patch',target_id:'new:assignment',fields:{assessment:quiz()}}).workspace;
  assert.deepEqual(findEntity(workspace,'new:assignment').assessment,quiz());
  workspace=applyCommand(workspace,{type:'patch',target_id:'new:assignment',fields:{assessment:submission()}}).workspace;
  assert.deepEqual(findEntity(workspace,'new:assignment').assessment,submission());
  assert.throws(()=>applyCommand(workspace,{type:'patch',target_id:'new:assignment',fields:{assessment:quiz(),quiz:{}}}),/exactly one/);
});
test('canonical assessment affects definition hash and public assessment strips correct answers',async()=>{
  const e=await createExamples(),item=e.assignment;
  assert.equal(await definitionRevision(item),item.definition_revision);
  item.asset_id='video:one';item.assessment=quiz();
  item.definition_revision=await definitionRevision(item);
  await validateWorkspace(e.workspace);
  const before=item.definition_revision;
  assert.equal(Object.hasOwn(publicAssessment(item.assessment).questions[0],'correct_choice'),false);
  item.assessment.questions[0].correct_choice=1;
  assert.equal(await definitionRevision(item),before);
  item.assessment.questions[0].question+='?';
  assert.notEqual(await definitionRevision(item),before);
  item.quiz_config={};
  item.definition_revision=await definitionRevision(item);
  await assert.rejects(validateWorkspace(e.workspace),/exactly one/);
});
test('Classes keeps assignment response guidance and delegates instructional authoring to Studio',()=>{
  const source=readFileSync(new URL('../../../web/classes-data/views/node-editor.js',import.meta.url),'utf8');
  assert.doesNotMatch(source,/createInstructionalEditor/);
  const editorHtml=readFileSync(new URL('../../../web/templates/node-editor.html',import.meta.url),'utf8');
  assert.match(editorHtml,/Edit in Studio/);
  assert.match(source,/if\(kind==='assignment'\)\{/);
  assert.match(source,/sections\.push\(schedule\.assignmentDeadline\)/);
  const assessment=readFileSync(new URL('../../../web/classes-data/assessment-editor.js',import.meta.url),'utf8');
  assert.doesNotMatch(assessment,/quizQuestionEditor/);
  assert.doesNotMatch(assessment,/Add checkpoint question/);
  assert.match(assessment,/Expected response format/);
  assert.match(assessment,/EXPECTED_RESPONSE_FORMAT_OPTIONS/);
  assert.doesNotMatch(assessment,/response\.value!=='written'/);

  const discussion=readFileSync(new URL('../../../web/unit-discussion.js',import.meta.url),'utf8');
  assert.match(discussion,/summarizeAssignmentNotice/);
  assert.match(discussion,/data-assignment-notice/);
  assert.match(discussion,/data-video-warning/);
  assert.match(discussion,/data-video-warning-play/);
  assert.match(discussion,/notice\.hasRestrictions && !videoWarningDismissed/);
  assert.match(discussion,/classList\.add\('is-slim'\)/);
});

test('workspace validation rejects obsolete archive catalog fields',async()=>{
  const workspace={schema_version:1,teacher_id:'teacher:example',revision:0,classes:[]};
  await validateWorkspace(workspace);
  await assert.rejects(validateWorkspace({...workspace,archive_catalog:[]}));
  await assert.rejects(validateWorkspace({...workspace,archive_catalog_revision:0}));
});


test('comment-native items omit unused legacy prompt fields without invalidating null-default definition hashes',async()=>{
  const {workspace,assignment}=await createExamples();
  const oldShape={...assignment,description:null,asset_id:null};
  assert.equal(await definitionRevision(oldShape),assignment.definition_revision);
  await validateWorkspace(workspace);
  assignment.comments.push({id:'instruction',comment_kind:'text',body:'Read',status:'published'});
  assert.notEqual(await definitionRevision(assignment),oldShape.definition_revision);
  assignment.definition_revision=await definitionRevision(assignment);
  await validateWorkspace(workspace);
});
