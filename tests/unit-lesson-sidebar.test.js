import test from 'node:test';
import assert from 'node:assert/strict';
import {unitTeachingEntries,adjacentUnitEntry} from '../web/unit-lesson-sidebar.js';

const classes=[{id:'c1',name:'ASL 1',units:[{id:'u1',title:'First'},{id:'u2',title:'Second'}]},
  {id:'c2',name:'ASL 2',units:[{id:'u3',title:'Third'}]}];
const lesson=(id,unit_id,position,content={})=>({id,unit_id,class_id:unit_id==='u3'?'c2':'c1',
  position,title:id,...content});
const order=entries=>entries.map(entry=>entry.type+':'+entry.item.id);

test('text-only and video lessons remain ordered together within their parent unit',()=>{
  const entries=unitTeachingEntries({classes,lessons:[
    lesson('four','u2',1,{description:[{type:'text',text:'Lesson'}]}),
    lesson('third','u1',2,{asset_id:'asset3'}),
    lesson('second','u1',1,{description:[{type:'img',src:'data:image/jpeg;base64,QQ=='}]}),
    lesson('first','u1',0,{asset_id:'asset1'}),
    lesson('fifth','u3',0,{asset_id:'asset5'})]});
  assert.deepEqual(order(entries),['lesson:first','lesson:second','lesson:third','lesson:four','lesson:fifth']);
  assert.deepEqual(adjacentUnitEntry(entries,'first',1)?.item.id,'second');
  assert.deepEqual(adjacentUnitEntry(entries,'second',1)?.item.id,'third');
  assert.equal(adjacentUnitEntry(entries,'third',1),null);
});

test('legacy unit discussion tiles are grouped after ordered lessons of the same unit',()=>{
  const entries=unitTeachingEntries({classes,
    lessons:[lesson('text','u1',0,{description:[{type:'text',text:'Read'}]}),
      lesson('video','u2',0,{asset_id:'a'})],
    unitVideos:[{id:'older',unit_id:'u1',created_at:10},{id:'newer',unit_id:'u1',created_at:20}]});
  assert.deepEqual(order(entries),['lesson:text','unit:older','unit:newer','lesson:video']);
});

test('empty draft lessons do not generate tiles; a pending video does',()=>{
  const entries=unitTeachingEntries({classes,lessons:[
    lesson('draft','u1',0,{}),
    lesson('pending','u1',1,{pending_job_id:'job'}),
    lesson('text','u1',2,{description:[{type:'text',text:'Text only'}]})]});
  assert.deepEqual(order(entries),['lesson:pending','lesson:text']);
});
