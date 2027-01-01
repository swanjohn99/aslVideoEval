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
const submission=()=>({...defaultAssessment(),response_mode:'both',continuous_recording:true,timed_recording:true,time_limit_seconds:120,max_attempts:3});
test('assessment variants are mutually exclusive with strict response and question validation',()=>{
  for(const value of [submission(),defaultAssessment(),{...submission(),response_mode:'written'},{...defaultAssessment(),response_mode:'choice'}]){
    assert.deepEqual(validateAssessment(value),value);
  }
  assert.equal(defaultAssessment().response_mode,'choice');
  assert.throws(()=>validateAssessment({type:'quiz'}),/assessment type/);
  assert.throws(()=>validateAssessment({...submission(),questions:[]}),/unknown/);
  assert.throws(()=>validateAssessment({...submission(),response_mode:'invalid'}),/response mode/);
  assert.throws(()=>validateAssessment({...submission(),time_limit_seconds:0}),/time limit/);
  assert.throws(()=>validateInstructionalContent({type:'lesson',assessment:submission()}),/Only assignments/);
  assert.throws(()=>validateInstructionalContent({type:'assignment',publication_state:'published',quiz_mode:true,annotations:[]}),/at least one published question/);
  assert.doesNotThrow(()=>validateInstructionalContent({type:'assignment',publication_state:'draft',quiz_mode:true,annotations:[]}));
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
  const comments=[{
    id:'inst-1',
    owner:{scope:'class',classId:'c',itemId:'new:assignment'},
    authorId:'teacher:example',
    authorRole:'teacher',
    purpose:'instruction',
    content:{richText:[{type:'p',children:[{type:'text',text:'Practice'}]}],videos:[{instanceId:'vi-1',assetId:'video:one'}]},
    status:'published',
    createdAt:1,
    updatedAt:1
  }];
  workspace=applyCommand(workspace,{type:'patch',target_id:'new:assignment',fields:{comments,assessment:submission()}}).workspace;
  assert.deepEqual(findEntity(workspace,'new:assignment').comments,comments);
  assert.deepEqual(findEntity(workspace,'new:assignment').assessment,submission());
});
test('canonical assessment affects definition hash and public assessment strips correct answers',async()=>{
  const e=await createExamples(),item=e.assignment;
  assert.equal(await definitionRevision(item),item.definition_revision);
  item.comments=[{
    id:'inst-1',
    owner:{scope:'class',classId:'c',itemId:item.id},
    authorId:'teacher:example',
    authorRole:'teacher',
    purpose:'instruction',
    content:{richText:[],videos:[{instanceId:'vi-1',assetId:'video:one'}]},
    status:'published',
    parentId:null,
    videoInstanceId:null,
    timestampMs:null,
    createdAt:1,
    updatedAt:1
  }];
  item.quiz_mode=true;
  item.annotations=[{
    id:'q-1',
    owner:{scope:'class',classId:'c',itemId:item.id},
    authorId:'teacher:example',
    authorRole:'teacher',
    purpose:'quizQuestion',
    videoInstanceId:'vi-1',
    timestampMs:15000,
    content:{richText:[{type:'p',children:[{type:'text',text:'What was signed?'}]}],videos:[]},
    question:{format:'multiple_choice',options:[{id:'o1',text:'Hello'},{id:'o2',text:'Goodbye'}],correctOptionId:'o1'},
    status:'published',
    createdAt:1,
    updatedAt:1
  }];
  item.definition_revision=await definitionRevision(item);
  await validateWorkspace(e.workspace);
  const before=item.definition_revision;
  assert.deepEqual(publicAssessment(item.assessment),item.assessment);
  item.annotations[0].content.richText[0].children[0].text+='?';
  assert.notEqual(await definitionRevision(item),before);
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
  const discussionHtml=readFileSync(new URL('../../../web/templates/studio-discussion.html',import.meta.url),'utf8');
  assert.match(discussion,/summarizeAssignmentNotice/);
  assert.match(discussionHtml,/data-assignment-notice/);
  assert.match(discussionHtml,/data-video-warning/);
  assert.match(discussionHtml,/data-video-warning-play/);
});

test('workspace validation rejects obsolete archive catalog fields',async()=>{
  const workspace={schema_version:1,teacher_id:'teacher:example',revision:0,classes:[]};
  await validateWorkspace(workspace);
  await assert.rejects(validateWorkspace({...workspace,archive_catalog:[]}));
  await assert.rejects(validateWorkspace({...workspace,archive_catalog_revision:0}));
});


test('comment-native items omit unused legacy prompt fields without invalidating null-default definition hashes',async()=>{
  const {workspace,assignment}=await createExamples();
  assert.equal(Object.hasOwn(assignment,'description'),false);
  assert.equal(Object.hasOwn(assignment,'asset_id'),false);
  await validateWorkspace(workspace);
  const oldRevision=assignment.definition_revision;
  assignment.comments.push({
    id:'instruction',
    owner:{scope:'class',classId:'c',itemId:assignment.id},
    authorId:'teacher:example',
    authorRole:'teacher',
    purpose:'instruction',
    content:{richText:[{type:'p',children:[{type:'text',text:'Read'}]}],videos:[]},
    status:'published',
    parentId:null,
    videoInstanceId:null,
    timestampMs:null,
    createdAt:1,
    updatedAt:1
  });
  assert.notEqual(await definitionRevision(assignment),oldRevision);
  assignment.definition_revision=await definitionRevision(assignment);
  await validateWorkspace(workspace);
});
