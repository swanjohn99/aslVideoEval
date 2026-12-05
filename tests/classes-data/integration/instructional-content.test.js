import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {defaultAssessment,validateAssessment,validateInstructionalContent,publicAssessment} from '../../../shared/classes-data/instructional-content.js';
import {definitionRevision,classRecords,validateWorkspace} from '../../../shared/classes-data/model.js';
import {buildClassView} from '../../../cloudflare/classes-data/views/projection.js';
import {reconcileClass} from '../../../cloudflare/classes-data/save/planner.js';
import {applyCommand,findEntity} from '../../../web/classes-data/render-model.js';
import {createExamples,fixtureActors} from '../../helpers/classes-data-contracts.js';
const quiz=()=>({type:'quiz',written_response_enabled:true,questions:[
  {id:'q:one',timestamp_ms:15000,type:'multiple_choice',question:'What was signed?',choices:['Hello','Goodbye'],correct_choice:0},
  {id:'q:two',timestamp_ms:42000,type:'written_response',question:'Translate the sentence.'}
]});
const submission=()=>({...defaultAssessment(),response_mode:'both',continuous_recording:true,timed_recording:true,time_limit_seconds:120,max_attempts:3});
test('assessment variants are mutually exclusive with strict response and question validation',()=>{
  for(const value of [quiz(),submission(),defaultAssessment()])assert.deepEqual(validateAssessment(value),value);
  assert.throws(()=>validateAssessment({...quiz(),response_mode:'video'}),/unknown/);
  assert.throws(()=>validateAssessment({...submission(),questions:[]}),/unknown/);
  assert.throws(()=>validateAssessment({...submission(),response_mode:'written'}),/Written-only/);
  assert.throws(()=>validateAssessment({...submission(),time_limit_seconds:0}),/time limit/);
  assert.throws(()=>validateAssessment({...quiz(),questions:quiz().questions.reverse()}),/ordered/);
  assert.throws(()=>validateAssessment({...quiz(),questions:[{...quiz().questions[0],correct_choice:2}]}),/correct choice/);
  assert.throws(()=>validateInstructionalContent({type:'assignment',assessment:quiz(),quiz_config:{}}),/exactly one/);
  assert.throws(()=>validateInstructionalContent({type:'lesson',assessment:submission()}),/exactly one/);
  assert.throws(()=>validateInstructionalContent({type:'assignment',publication_state:'published',asset_id:null,assessment:quiz()}),/video reference/);
  assert.throws(()=>validateInstructionalContent({type:'assignment',publication_state:'published',asset_id:'video:one',assessment:defaultAssessment('quiz')}),/at least one/);
  assert.doesNotThrow(()=>validateInstructionalContent({type:'assignment',publication_state:'draft',asset_id:null,assessment:defaultAssessment('quiz')}));
});
test('new lesson and assignment use common JSON content fields; only assignments add assessment',async()=>{
  const e=await createExamples(),unit=e.course.units[0];
  let workspace=e.workspace;
  for(const kind of ['lesson','assignment']){
    const entity={id:'new:'+kind,title:'New '+kind};
    workspace=applyCommand(workspace,{type:'create',kind,target_id:unit.id,entity}).workspace;
    const item=findEntity(workspace,entity.id);
    assert.equal(item.description,null);assert.equal(item.asset_id,null);assert.equal(item.publication_state,'draft');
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
test('canonical assessment affects definition hash, legacy hashes are unchanged, student projection strips correct answers',async()=>{
  const e=await createExamples(),item=e.assignment;
  assert.equal(await definitionRevision(item),item.definition_revision);
  item.asset_id='video:one';item.assessment=quiz();
  item.definition_revision=await definitionRevision(item);
  await validateWorkspace(e.workspace);
  const before=item.definition_revision;
  const records=[];for await(const record of buildClassView(classRecords(e.course),{assets:new Map([['video:one',{public:true,public_id:'student:video',state:'ready'}]])}))records.push(record);
  const projected=records.find(r=>r.value.id===item.id).value;
  assert.deepEqual(projected.assessment,publicAssessment(item.assessment));
  assert.equal(projected.asset_id,'student:video');
  assert.equal(Object.hasOwn(projected.assessment.questions[0],'correct_choice'),false);
  item.assessment.questions[0].correct_choice=1;
  assert.notEqual(await definitionRevision(item),before);
  item.quiz_config={};
  item.definition_revision=await definitionRevision(item);
  await assert.rejects(validateWorkspace(e.workspace),/exactly one/);
});
test('assessment change with existing accepted student activity produces a draft replacement',async()=>{
  const e=await createExamples(),next=structuredClone(e.course);
  next.units[0].items[1].assessment=submission();
  const activity=[{student_id:fixtureActors.student.id,command:{class_id:e.course.id,assignment_id:e.assignment.id,version:1,definition_revision:e.assignment.definition_revision,kind:'submitted'}}];
  const result=await reconcileClass(e.course,next,{clock:{now:e.now},activity},'save:assessment');
  const [,original,replacement]=result.course.units[0].items;
  assert.equal(original.definition_revision,e.assignment.definition_revision);
  assert.equal(replacement.publication_state,'draft');
  assert.equal(replacement.predecessor_id,original.id);
  assert.deepEqual(replacement.assessment,submission());
});
test('Classes2 authoring uses one instructional editor and assignment-only assessment editor',()=>{
  const source=readFileSync(new URL('../../../web/classes-data/preview.js',import.meta.url),'utf8');
  assert.match(source,/if\(isInstructionalContent\(kind\)\)/);
  assert.equal((source.match(/createInstructionalEditor\(item\)/g)||[]).length,1);
  assert.match(source,/if\(kind==='assignment'\)\{assessment=createAssessmentEditor\(item\)/);
});
