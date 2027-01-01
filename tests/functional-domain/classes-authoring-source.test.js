import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveClassesAuthoringSource,launchClassesAuthoringSource} from '../../web/classes-data/classes-authoring-source.js';

const target={accountId:'teacher',classId:'class-1',unitId:'unit-1',itemId:'item-1',kind:'lesson'};
const identity={accountId:'teacher',workspace:'classes',documentId:'class-1',nodeId:'item-1'};
function fixture(){
  const item={id:target.itemId,type:'lesson',kind:'lesson',title:'Original'};
  const unit={id:target.unitId,content_items:[item]};
  const course={id:target.classId,units:[unit]};
  const state={revision:1};
  const current={accountId:target.accountId,editable:true,dashboard:{classes_teaching:[course]},classStates:{[course.id]:state}};
  return {current,course,unit,item,state};
}

test('resolve the exact current path, local drafts, and a title-independent identity',()=>{
  const {current,course,unit,item,state}=fixture();
  state.revision=0;
  state.dirty=true;
  const before=resolveClassesAuthoringSource(current,target);
  assert.deepEqual(before.source,identity);
  assert.equal(before.course,course);
  assert.equal(before.unit,unit);
  assert.equal(before.item,item);
  assert.equal(before.state,state);
  const next=structuredClone(current);
  const renamed=next.dashboard.classes_teaching[0].units[0].content_items[0];
  renamed.title='Renamed';
  assert.notEqual(renamed,item);
  const resolved=resolveClassesAuthoringSource(next,target);
  assert.equal(resolved.item,renamed);
  assert.deepEqual(resolved.source,identity);

  renamed.type=renamed.kind='assignment';
  assert.equal(resolveClassesAuthoringSource(next,{...target,kind:'assignment'}).item,renamed);
});

test('reject deleted, moved, wrong-kind, unauthorized or unavailable working targets',()=>{
  for(const change of [
    f=>{f.current.dashboard.classes_teaching=[];},
    f=>{f.course.units=[];},
    f=>{f.unit.content_items=[];},
    f=>{f.course.units=[{id:'new-unit',content_items:[f.item]}];},
    f=>{f.current.dashboard.classes_teaching=[{id:'new-course',units:[f.unit]}];},
    f=>{f.item.type='assignment';},
    f=>{f.item.type='unit';},
    f=>{f.current.accountId='different-teacher';},
    f=>{f.current.accountId='';},
    f=>{f.current.editable=false;},
    f=>{f.current.dashboard=null;},
    f=>{f.course.read_only=true;},
    f=>{f.course.archived_at=1;},
    f=>{delete f.current.classStates[f.course.id];},
    f=>{f.state.marked_for_deletion=true;},
    f=>{f.state.rejected={reason:'invalid'};},
    f=>{f.state.conflict={reason:'revision'};}
  ]){
    const f=fixture();
    change(f);
    assert.throws(()=>resolveClassesAuthoringSource(f.current,{...target,requireEdit:true}),/Studio|read-only/);
  }
  assert.throws(()=>resolveClassesAuthoringSource(fixture().current,{...target,kind:'unit'}),/Studio/);
});

test('linked ancestry allows viewing only materialized instructions and copies retain edit access',()=>{
  for(const level of ['course','unit','item']){
    for(const link of [{source:{mode:'link'}},{reuse_mode:'link'},{library_id:'template'}]){
      const f=fixture();
      Object.assign(f[level],link);
      assert.throws(()=>resolveClassesAuthoringSource(f.current,target),/saved instructions are no longer available/);
      f.item.comments=[];
      const view=resolveClassesAuthoringSource(f.current,target);
      assert.equal(view.readOnly,true);
      assert.deepEqual(view.source,identity);
      assert.throws(()=>resolveClassesAuthoringSource(f.current,{...target,requireEdit:true}),/Studio/);
    }
    for(const copy of [{source:{mode:'copy'}},{reuse_mode:'copy'}]){
      const f=fixture();
      Object.assign(f[level],{library_id:'template',...copy});
      assert.deepEqual(resolveClassesAuthoringSource(f.current,{...target,requireEdit:true}).source,identity);
    }
  }
});

test('archived and read-only classes allow viewing the saved occurrence',()=>{
  for(const permission of [{read_only:true},{archived_at:1}]){
    const f=fixture();
    Object.assign(f.course,permission);
    const view=resolveClassesAuthoringSource(f.current,target);
    assert.equal(view.readOnly,true);
    assert.equal(view.item,f.item);
    assert.deepEqual(view.source,identity);
  }
});

test('legacy launch keeps its save policy and resolves again before URL construction',async()=>{
  const f=fixture();
  let current=f.current,saves=0;
  const launches=[];
  const ops={current:()=>current,online:()=>true,save:async id=>{
    assert.equal(id,target.classId);
    saves++;
    current=structuredClone(current);
    current.classStates[id]={revision:2};
    current.dashboard.classes_teaching[0].units[0].content_items[0].title='Renamed during save';
  },launch:async(url,accountId)=>{launches.push({url,accountId});}};
  await launchClassesAuthoringSource(target,ops);
  assert.equal(saves,0);
  f.state.dirty=true;
  await launchClassesAuthoringSource(target,ops);
  assert.equal(saves,1);
  assert.equal(launches.length,2);
  assert.deepEqual(launches[1],launches[0]);
  assert.equal(launches[0].accountId,target.accountId);
  assert.deepEqual(Object.fromEntries(new URL(launches[0].url,'http://localhost').searchParams),
    {view:'teaching',tab:'lessons',class:target.classId,unit:target.unitId,edit:'1',from:'classes',unit_lesson:target.itemId});
  current.classStates[target.classId].pending=true;
  await assert.rejects(()=>launchClassesAuthoringSource(target,{...ops,online:()=>false}),/Go online/);
  assert.equal(saves,1);
  current.classStates[target.classId].sending=true;
  await launchClassesAuthoringSource(target,ops);
  assert.equal(saves,1);
  assert.equal(launches.length,2);
});

test('save completion cannot launch a stale path, changed owner, or unsaved result',async()=>{
  for(const change of [
    f=>{f.unit.content_items=[];},
    f=>{f.current.accountId='other';},
    f=>{f.current.editable=false;},
    f=>{f.state.conflict={reason:'revision'};},
    f=>{f.unit.source={mode:'link'};}
  ]){
    const f=fixture();
    f.state.dirty=true;
    const ops={current:()=>f.current,online:()=>true,save:async()=>{f.state.dirty=false;change(f);},
      launch:()=>assert.fail('Stale source must not launch')};
    await assert.rejects(()=>launchClassesAuthoringSource(target,ops),/Studio|read-only|saved instructions are no longer available/);
  }
  for(const status of [{dirty:true},{pending:true},{sending:true},{revision:0}]){
    const f=fixture();
    f.state.dirty=true;
    await launchClassesAuthoringSource(target,{current:()=>f.current,online:()=>true,
      save:async()=>{f.state.dirty=false;Object.assign(f.state,status);},
      launch:()=>assert.fail('Unconfirmed save must not launch')});
  }
});
