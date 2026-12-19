import test from 'node:test';
import assert from 'node:assert/strict';
import {libraryNode,libraryStudioUrl} from '../../web/classes-data/library-catalog.js';

const name='Library authoring lookup rejects linked targets and detached nodes';
const message='RED-GREEN: '+name;

test(name,()=>{
  const linkedLesson={id:'linked-l1',type:'lesson',title:'Linked Lesson',library_id:'src-l1',reuse_mode:'link',source:{mode:'link',library_id:'src-l1'}};
  const copiedLesson={id:'copied-l1',type:'lesson',title:'Copied Lesson',library_id:'src-l1',source:{mode:'copy',library_id:'src-l1'}};
  const unit={id:'unit-1',library_type:'unit',title:'Unit 1',items:[linkedLesson,copiedLesson]};
  const nestedInLinkedUnit={id:'nested-a1',type:'assignment',title:'Hidden Under Link'};
  const classEntry={
    id:'class-1',
    library_type:'class',
    title:'Class 1',
    units:[{id:'u-link',title:'Linked Unit',library_id:'src-u1',reuse_mode:'link',items:[nestedInLinkedUnit]}]
  };

  let rejectedLinked=false;
  try{libraryNode(unit,linkedLesson.id);}catch(error){rejectedLinked=/Owned Library item/.test(error?.message||'');}
  assert.equal(rejectedLinked,true,message);
  assert.equal(libraryStudioUrl(unit,{id:'detached-l1',type:'lesson',title:'Detached'}),null,message);
  assert.equal(libraryStudioUrl(classEntry,nestedInLinkedUnit),null,message);
  assert.equal(libraryNode(unit,copiedLesson.id),copiedLesson,message);
  assert.notEqual(libraryStudioUrl(unit,copiedLesson),null,message);
});
