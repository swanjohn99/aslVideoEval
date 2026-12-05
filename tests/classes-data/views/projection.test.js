import test from 'node:test';
import assert from 'node:assert/strict';
import {classRecords} from '../../../shared/classes-data/model.js';
import {createExamples} from '../../helpers/classes-data-contracts.js';
import {buildClassView,publicViewBytes,participationStatus,buildCatalogRecords,catalogPages,searchCatalog} from '../../../cloudflare/classes-data/views/index.js';
const collect=async source=>{const out=[];for await(const v of source)out.push(v);return out;};
const fixture=async()=>{const {course,now}=await createExamples();return {course,now};};
const descriptor=(kind)=>({doc_id:'doc:one',kind,raw_bytes:0,raw_sha256:'a'.repeat(64),generation_id:'gen:one',pages:[]});
test('future and ended publications remain visible, hidden ancestors and private fields never enter bytes',async()=>{
  const {course,now}=await fixture();
  course.ends_at=now-1;
  course.units[0].items[1].quiz={answer_key:'SECRET'};
  course.units[0].items[1].description={type:'doc',private_notes:'SECRET',content:[
    {type:'paragraph',content:[{type:'text',text:'public',marks:[{type:'bold',attrs:{secret:'SECRET'}},{type:'link',attrs:{href:'https://private.invalid'}}]}]},
    {type:'attachment',attrs:{asset_id:'private:asset',url:'https://private.invalid'}},
    {type:'image',attrs:{asset_id:'public:asset',url:'https://private.invalid'}},
    {type:'privateNote',content:[{type:'text',text:'SECRET'}]}
  ]};
  const policy={assets:new Map([['public:asset',{public:true,public_id:'synthetic:one',state:'pending',url:'https://private.invalid'}]])};
  const records=await collect(buildClassView(classRecords(course),policy));
  const bytes=JSON.stringify(records);
  assert.deepEqual(records.map(r=>r.value.id),['class:one','unit:one','lesson:one','assignment:one']);
  assert.equal(records[0].value.deadline_time,'16:00');
  for(const secret of ['SECRET','private.invalid','private:asset','student:one','student:two','tag:asl','Hidden child','answer_key','favorite'])assert.ok(!bytes.includes(secret),secret);
  assert.match(bytes,/synthetic:one/);assert.match(bytes,/pending/);
  assert.equal(records[3].value.description.content[0].content[0].marks[0].type,'bold');
  const before=Buffer.concat(await collect(publicViewBytes(classRecords(course),policy)));
  course.revision++;course.favorite=false;course.tags=['tag:other'];course.units[0].items[1].submission_student_ids=[];
  const after=Buffer.concat(await collect(publicViewBytes(classRecords(course),policy)));
  assert.deepEqual(before,after);
  course.publication_state='draft';
  assert.deepEqual(await collect(buildClassView(classRecords(course),policy)),[]);
});
test('independent assignment window after class end; exact cutoff and roster',async()=>{
  const {course,now}=await fixture(),unit=course.units[0],item=unit.items[1];
  course.ends_at=now-1;
  const p={course,unit,item,membership:true,eligible:true,now};
  assert.equal(participationStatus(p).eligible,true);
  assert.equal(participationStatus({...p,eligible:false}).eligible,false);
  assert.equal(participationStatus({...p,now:item.closes_at}).eligible,false);
  assert.equal(participationStatus({...p,now:course.starts_at-1}).eligible,false);
});
test('archive pages are bounded and preserve repeated title descendants, owner tags and replacement links',async()=>{
  const {course}=await fixture();
  const original=course.units[0].items[1];
  course.units[0].items.push({...original,id:'replacement:one',predecessor_id:original.id,version:2});
  for(let i=0;i<600;i++)course.units[0].items.push({...course.units[0].items[0],id:'lesson:large:'+i,title:'Repeated title'});
  const owner=await collect(buildCatalogRecords(classRecords(course),{teacher_id:'teacher:fixture',descriptor:descriptor('archived-class'),owner:true,tagNames:{'tag:asl':'Language'}}));
  const shared=await collect(buildCatalogRecords(classRecords(course),{teacher_id:'teacher:fixture',descriptor:descriptor('class-view')}));
  assert.equal(owner.find(x=>x.id==='replacement:one').predecessor_id,original.id);
  assert.ok(owner.some(x=>x.id==='lesson:hidden'));assert.ok(!shared.some(x=>x.id==='lesson:hidden'));
  assert.ok(shared.every(x=>!('tags' in x)&&!('favorite' in x)&&!('predecessor_id' in x)));
  const pages=await collect(catalogPages(owner));assert.ok(pages.length>2);assert.ok(pages.every(p=>p.length<=256));
  assert.deepEqual(pages.flat(),owner);
  assert.equal((await collect(searchCatalog(owner,{query:'Repeated title'}))).length,600);
  assert.equal((await collect(searchCatalog(owner,{query:'language',tagIds:['tag:asl'],favoritesOnly:true}))).length,owner.length);
});

test('future publications stay readable without roster membership and synthetic assets retain only public states',async()=>{
  const {course,now}=await fixture();
  course.starts_at=now+1000;
  course.units[0].starts_at=now+2000;
  const item=course.units[0].items[1];
  item.starts_at=now+3000;item.submission_student_ids=[];
  item.description={type:'doc',content:['ready','pending','failed'].map(state=>({
    type:'image',attrs:{asset_id:'asset:'+state,url:'https://private.invalid',private_notes:'SECRET'}
  }))};
  const assets=new Map(['ready','pending','failed'].map(state=>['asset:'+state,{
    public:true,public_id:'public:'+state,state,private_notes:'SECRET'
  }]));
  const records=await collect(buildClassView(classRecords(course),{assets}));
  const projected=records.find(r=>r.value.id===item.id).value;
  assert.deepEqual(projected.description.content.map(n=>n.attrs),['ready','pending','failed'].map(state=>({
    asset_id:'public:'+state,state
  })));
  assert.ok(!JSON.stringify(records).includes('SECRET'));
  assert.equal(participationStatus({course,unit:course.units[0],item,membership:true,eligible:false,now}).eligible,false);
});

test('student catalog search applies private organizer preferences without changing shared rows',async()=>{
  const {course}=await fixture();
  const rows=await collect(buildCatalogRecords(classRecords(course),{teacher_id:'teacher:fixture',descriptor:descriptor('class-view')}));
  const before=JSON.stringify(rows);
  const preferences=new Map([[course.id,{tags:['tag:mine'],tag_names:['My language'],favorite:true}]]);
  assert.equal((await collect(searchCatalog(rows,{query:'my language',tagIds:['tag:mine'],favoritesOnly:true,preferences}))).length,rows.length);
  assert.equal((await collect(searchCatalog(rows,{query:'my language',favoritesOnly:true}))).length,0);
  assert.equal(JSON.stringify(rows),before);
});
