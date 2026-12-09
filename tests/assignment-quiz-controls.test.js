import test from 'node:test';
import assert from 'node:assert/strict';
import {createAssessmentEditor} from '../web/classes-data/assessment-editor.js';
import {defaultAssessment,validateAssessment} from '../shared/classes-data/instructional-content.js';

// Minimal DOM for exercising the real Classes2 configuration controls.
function withEditor(item,fn){
  const original=globalThis.document;
  const node=tag=>({tag,textContent:'',children:[],dataset:{},checked:false,value:'',
    append(...children){this.children.push(...children);},setAttribute(name,value){this[name]=value;}});
  globalThis.document={createElement:node,createElementNS:(_ns,tag)=>node(tag),createTextNode:text=>({...node('#text'),textContent:text})};
  try{return fn(createAssessmentEditor(item));}
  finally{if(original===undefined)delete globalThis.document;else globalThis.document=original;}
}
const all=node=>[node,...node.children.flatMap(all)];

test('Classes2 exposes four response guidance choices without changing the default',()=>{
  withEditor({assessment:defaultAssessment()},editor=>{
    const nodes=all(editor.element);
    assert.deepEqual(nodes.filter(n=>n.type==='radio').map(n=>n.value),['video','written','both','choice']);
    assert.ok(nodes.some(n=>n.textContent.includes('Both video and written response tools remain available')));
    assert.deepEqual(editor.changedPatch(),{});
    const radios=nodes.filter(n=>n.type==='radio');
    for(const radio of radios)radio.checked=radio.value==='written';
    assert.equal(editor.changedPatch().assessment.response_mode,'written');
  });
});

test('Classes2 recording limits and attempts remain independent of response guidance',()=>{
  withEditor({assessment:{...defaultAssessment(),response_mode:'written',timed_recording:true,time_limit_seconds:90,continuous_recording:true,max_attempts:2}},editor=>{
    const nodes=all(editor.element),limit=nodes.find(n=>n['aria-label']==='Time limit in seconds');
    const attempts=nodes.find(n=>n.placeholder==='Unlimited');
    assert.equal(editor.getValue().time_limit_seconds,90);
    assert.equal(editor.getValue().continuous_recording,true);
    assert.equal(editor.getValue().max_attempts,2);
    attempts.value='';
    assert.equal(editor.changedPatch().assessment.max_attempts,null);
    limit.value='0';
    assert.throws(()=>editor.getValue());
    editor.setDisabled(true);
    assert.equal(limit.disabled,true);
    assert.equal(attempts.disabled,true);
  });
});

test('quiz checkpoints are authored in Studio and untouched Classes2 configuration does not replace them',()=>{
  const quiz={...defaultAssessment('quiz'),questions:[{id:'q1',timestamp_ms:1000,type:'multiple_choice',question:'Choose one',choices:['A','B'],correct_choice:0}]};
  withEditor({assessment:quiz},editor=>{
    assert.ok(all(editor.element).some(n=>n.textContent.includes('authored directly on the video in Studio')));
    assert.deepEqual(editor.changedPatch(),{});
  });
  assert.deepEqual(validateAssessment(quiz,{published:true}),quiz);
  assert.throws(()=>validateAssessment(defaultAssessment('quiz'),{published:true}));
  assert.throws(()=>validateAssessment({...quiz,questions:[{...quiz.questions[0],correct_choice:2}]},{published:true}));
});
