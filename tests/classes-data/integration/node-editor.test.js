import test from 'node:test';
import assert from 'node:assert/strict';
import {composeNodeSections} from '../../../web/classes-data/views/node-editor.js';
import {applyCommand} from '../../../web/classes-data/render-model.js';
const part=key=>({element:{key},changedPatch:()=>({})});
test('node editor composes shared schedule first and specialized sections in model order',()=>{
  const item={id:'x',title:'Example'},course={timezone:'UTC'},classSettings=part('class-settings');
  const factories={schedule:(kind,node,parent,settings)=>{assert.equal(node,item);assert.equal(parent,course);if(kind==='class')assert.equal(settings,classSettings);return part('schedule');},classSettings:()=>classSettings,instructional:()=>part('instructional'),assessment:()=>part('assessment')};
  for(const [kind,keys] of [['class',['schedule','class-settings']],['unit',['schedule']],['lesson',['schedule','instructional']],['assignment',['schedule','instructional','assessment']]]){
    const spec={kind,item,course};
    assert.deepEqual(composeNodeSections(spec,factories).map(p=>p.element.key),keys);
    assert.deepEqual(composeNodeSections({...spec,renameOnly:true},factories),[]);
    assert.deepEqual(composeNodeSections({...spec,item:null},factories),[]);
  }
});
test('class settings are local patch fields and do not create a lifecycle action',()=>{
  const workspace={classes:[{id:'c',title:'Class',timezone:'UTC',deadline_time:'23:59',units:[]}]};
  const next=applyCommand(workspace,{type:'patch',target_id:'c',fields:{timezone:'America/New_York',deadline_time:'16:00'}});
  assert.equal(next.workspace.classes[0].timezone,'America/New_York');
  assert.equal(next.workspace.classes[0].deadline_time,'16:00');
  assert.deepEqual(next.actions,[]);
  assert.equal(workspace.classes[0].timezone,'UTC');
});
