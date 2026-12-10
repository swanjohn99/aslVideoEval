import test from 'node:test';
import assert from 'node:assert/strict';
import {composeNodeSections,studioEditUrl,isLinkedLibraryItem} from '../../../web/classes-data/views/node-editor.js';
import {assignmentDeadlinePreview} from '../../../web/classes-data/views/schedule-section.js';
import {applyCommand} from '../../../web/classes-data/render-model.js';
const part=key=>({element:{key},changedPatch:()=>({})});
test('node editor composes shared schedule first and configuration-only specialized sections in model order',()=>{
  const item={id:'x',title:'Example'},course={timezone:'UTC'},classSettings=part('class-settings');
  const factories={schedule:(kind,node,parent,settings)=>{assert.equal(node,item);assert.equal(parent,course);if(kind==='class')assert.equal(settings,classSettings);return {...part('schedule'),assignmentDeadline:part('assignment-deadline')};},classSettings:()=>classSettings,assessment:()=>part('assessment')};
  for(const [kind,keys] of [['class',['schedule','class-settings']],['unit',['schedule']],['lesson',['schedule']],['assignment',['schedule','assessment','assignment-deadline']]]){
    const spec={kind,item,course};
    assert.deepEqual(composeNodeSections(spec,factories).map(p=>p.element.key),keys);
    assert.deepEqual(composeNodeSections({...spec,renameOnly:true},factories),[]);
    assert.deepEqual(composeNodeSections({...spec,item:null},factories),[]);
  }
});
test('studioEditUrl builds teaching Studio deep links with edit=1 and from=classes for non-linked lessons and assignments only',()=>{
  const course={id:'c-1'},unit={id:'u-1'},item={id:'i-1'};
  assert.equal(
    studioEditUrl({kind:'lesson',item,unit,course}),
    '/studio?view=teaching&tab=lessons&class=c-1&unit=u-1&edit=1&from=classes&unit_lesson=i-1'
  );
  assert.equal(
    studioEditUrl({kind:'assignment',item,unit,course}),
    '/studio?view=teaching&tab=assignments&class=c-1&unit=u-1&edit=1&from=classes&assignment=i-1'
  );
  assert.equal(studioEditUrl({kind:'class',item,unit,course}),null);
  assert.equal(studioEditUrl({kind:'unit',item,unit,course}),null);
  assert.equal(studioEditUrl({kind:'lesson',item:null,unit,course}),null);
  for(const linked of [
    {...item,source:{mode:'link',library_id:'lib-1'}},
    {...item,reuse_mode:'link',library_id:'lib-1'},
    {...item,library_id:'lib-1'}
  ]){
    assert.equal(isLinkedLibraryItem(linked),true);
    assert.equal(studioEditUrl({kind:'lesson',item:linked,unit,course}),null);
    assert.equal(studioEditUrl({kind:'assignment',item:linked,unit,course}),null);
  }
  for(const copied of [
    {...item,source:{mode:'copy',library_id:'lib-1'}},
    {...item,reuse_mode:'copy',library_id:'lib-1'},
    {...item,reuse_library_id:'lib-1'}
  ]){
    assert.equal(isLinkedLibraryItem(copied),false);
    assert.equal(
      studioEditUrl({kind:'lesson',item:copied,unit,course}),
      '/studio?view=teaching&tab=lessons&class=c-1&unit=u-1&edit=1&from=classes&unit_lesson=i-1'
    );
  }
});
test('class settings are local patch fields',()=>{
  const workspace={classes:[{id:'c',title:'Class',timezone:'UTC',deadline_time:'23:59',units:[]}]};
  const next=applyCommand(workspace,{type:'patch',target_id:'c',fields:{timezone:'America/New_York',deadline_time:'16:00'}});
  assert.equal(next.workspace.classes[0].timezone,'America/New_York');
  assert.equal(next.workspace.classes[0].deadline_time,'16:00');
  assert.equal(workspace.classes[0].timezone,'UTC');
});

test('assignment deadline preview preserves a stored manual cutoff and untouched exact due',()=>{
  const due=Date.UTC(2027,0,19,21,13,42),item={closes_at:due-3600000,close_origin:'manual_close'};
  const result=assignmentDeadlinePreview(item,{due,grace:2,changed:true,timezone:'UTC'});
  assert.equal(result.actual,item.closes_at);
  assert.equal(result.scheduled,due+2*86400000);
  assert.equal(assignmentDeadlinePreview({closes_at:due},{due,grace:1,changed:false,timezone:'UTC'}).actual,due);
  assert.equal(assignmentDeadlinePreview({closes_at:due,close_origin:'scheduled'},{due,grace:1,changed:false,timezone:'UTC'}).actual,due+86400000);
  assert.equal(assignmentDeadlinePreview({closes_at:due},{due:null,grace:1,changed:true,timezone:'UTC'}).actual,null);
});
