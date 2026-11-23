import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {lifecycleMiniflareFixture} from './helpers/lifecycle-miniflare.mjs';
import {unitLessonsRoute,unitLessonRows} from '../cloudflare/unit-lessons.js';

const teacher={id:'lesson-teacher'};
const student={id:'lesson-student'};
const desc=text=>[{type:'p',children:[{type:'text',text}]}];
const url=(unit='unit',id=null)=>'https://example.test/api/units/'+unit+'/lessons'+(id?'/'+id:'');
async function route(db,actor,method,path,body){
  const req=new Request(path,{method,...(body?{body:JSON.stringify(body),headers:{'Content-Type':'application/json'}}:{})});
  const response=await unitLessonsRoute(req,{DB:db},actor,new URL(req.url).pathname);
  return {status:response.status,body:await response.json()};
}
async function fixture(t){
  const app=await lifecycleMiniflareFixture();
  t.after(()=>app.close());
  const db=app.db,now=Date.now();
  for(const user of [teacher,student])
    await db.prepare('INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at) VALUES(?,?,?,?,?,?,?)')
      .bind(user.id,user.id+'@example.test',user.id,'salt','hash',now,now).run();
  await db.prepare('INSERT INTO classes(id,name,owner_id,created_at) VALUES(?,?,?,?)')
    .bind('class','ASL',teacher.id,now).run();
  await db.prepare('INSERT INTO units(id,class_id,title,position) VALUES(?,?,?,?)')
    .bind('unit','class','Introduction',0).run();
  await db.prepare('INSERT INTO class_memberships(id,class_id,email,user_id,created_at) VALUES(?,?,?,?,?)')
    .bind('member','class',student.id+'@example.test',student.id,now).run();
  for(const id of ['original','replacement'])
    await db.prepare('INSERT INTO assets(id,owner_id,kind,object_key,filename,mime,size,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)')
      .bind(id,teacher.id,'reference','videos/'+id+'.mp4',id+'.mp4','video/mp4',120,now,now).run();
  await db.prepare('INSERT INTO teaching_library_entries(id,owner_id,library_type,asset_id,title,description_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)')
    .bind('library-unit',teacher.id,'unit','original','Greetings',JSON.stringify(desc('Original description')),now,now).run();
  await db.prepare('INSERT INTO teaching_library_entries(id,owner_id,library_type,asset_id,title,description_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)')
    .bind('library-assignment',teacher.id,'assignment','original','Assignment practice',JSON.stringify(desc('Assignment text')),now,now).run();
  return db;
}
const libraryLesson=(id,library_entry_id,extra={})=>({
  id,library_entry_id,source_title:'not trusted',title_override:null,
  description_override:null,asset_override_id:null,video_removed:false,
  pending_job_id:null,...extra
});

test('Library title and rich-text description inherit dynamically but a Unit override wins',async t=>{
  const db=await fixture(t);
  let result=await route(db,teacher,'PUT',url(),{
    expected_revision:0,title:'Renamed introduction',lessons:[
      libraryLesson('first','library-unit',{title_override:'My custom greeting'}),
      libraryLesson('second','library-assignment',{description_override:desc('Custom body')})
    ]
  });
  assert.equal(result.status,200);
  assert.equal(result.body.revision,1);
  assert.equal((await db.prepare('SELECT title FROM units WHERE id=?').bind('unit').first()).title,
    'Renamed introduction');
  const list=await route(db,student,'GET',url());
  assert.equal(list.status,200);
  assert.deepEqual(list.body.lessons.map(item=>item.title),['My custom greeting','Assignment practice']);
  assert.deepEqual(list.body.lessons.map(item=>item.asset_id),['original','original']);
  assert.deepEqual(list.body.lessons[0].description,desc('Original description'));
  assert.deepEqual(list.body.lessons[1].description,desc('Custom body'));
  await db.prepare('UPDATE teaching_library_entries SET title=?,description_json=? WHERE id=?')
    .bind('Updated original',JSON.stringify(desc('Updated description')),'library-unit').run();
  const changed=(await route(db,teacher,'GET',url())).body.lessons;
  assert.equal(changed[0].title,'My custom greeting');
  assert.deepEqual(changed[0].description,desc('Updated description'));
  assert.equal((await db.prepare('SELECT count(*) AS n FROM assets').first()).n,2);
});
test('Unit lesson removal and video replacement do not alter Library records or duplicate assets',async t=>{
  const db=await fixture(t);
  let changed=await route(db,teacher,'PUT',url(),{expected_revision:0,
    lessons:[libraryLesson('a','library-unit',{
      title_override:'Unit title',description_override:[],
      asset_override_id:'replacement'
    })]});
  assert.equal(changed.status,200);
  let listing=(await route(db,teacher,'GET',url())).body.lessons;
  assert.equal(listing[0].title,'Unit title');
  assert.deepEqual(listing[0].description,[]);
  assert.equal(listing[0].asset_id,'replacement');
  const library=await db.prepare('SELECT title,asset_id,description_json FROM teaching_library_entries WHERE id=?')
    .bind('library-unit').first();
  assert.equal(library.title,'Greetings');assert.equal(library.asset_id,'original');
  assert.deepEqual(JSON.parse(library.description_json),desc('Original description'));
  assert.equal((await db.prepare('SELECT count(*) AS n FROM assets').first()).n,2);
  changed=await route(db,teacher,'PUT',url(),{expected_revision:1,lessons:[]});
  assert.equal(changed.status,200);
  assert.deepEqual((await unitLessonRows({DB:db},['unit'])),[]);
  assert.equal((await db.prepare('SELECT count(*) AS n FROM teaching_library_entries').first()).n,2);
});
test('A video-only lesson persists locally pending R2 and can bind the same asset later',async t=>{
  const db=await fixture(t);
  const plain={id:'pending',library_entry_id:null,source_title:'Pending video',
    source_description:[],source_asset_id:null,title_override:null,
    description_override:null,asset_override_id:null,video_removed:false,
    pending_job_id:'job-one'};
  let result=await route(db,teacher,'PUT',url(),{expected_revision:0,lessons:[plain]});
  assert.equal(result.status,200);
  let row=(await route(db,teacher,'GET',url())).body.lessons[0];
  assert.equal(row.pending_job_id,'job-one');
  assert.equal(row.asset_id,null);
  const bound=await route(db,teacher,'PATCH',url('unit','pending'),{
    expected_job_id:'job-one',asset_id:'replacement'
  });
  assert.equal(bound.status,200);
  row=(await route(db,student,'GET',url())).body.lessons[0];
  assert.equal(row.asset_id,'replacement');
  assert.equal(row.pending_job_id,null);
  result=await route(db,teacher,'PATCH',url('unit','pending'),{
    expected_job_id:'job-one',asset_id:'replacement'
  });
  assert.equal(result.status,200);
  assert.equal(result.body.already_synced,true);
  assert.equal((await db.prepare('SELECT count(*) AS n FROM assets').first()).n,2);
});
test('Validation rejects empty lessons, foreign changes and stale revisions',async t=>{
  const db=await fixture(t);
  let result=await route(db,student,'PUT',url(),{expected_revision:0,lessons:[]});
  assert.equal(result.status,403);
  result=await route(db,teacher,'PUT',url(),{expected_revision:0,
    lessons:[libraryLesson('empty','library-unit',{description_override:[],video_removed:true})]});
  assert.equal(result.status,400);
  result=await route(db,teacher,'PUT',url(),{expected_revision:0,
    lessons:[libraryLesson('okay','library-unit')]});
  assert.equal(result.status,200);
  result=await route(db,teacher,'PUT',url(),{expected_revision:0,lessons:[]});
  assert.equal(result.status,409);
  assert.equal((await route(db,student,'GET',url())).body.lessons.length,1);
  result=await route(db,student,'PATCH',url('unit','okay'),{
    expected_job_id:'job',asset_id:'replacement'
  });
  assert.equal(result.status,403);
});
test('An old pending upload cannot overwrite a newer video choice',async t=>{
  const db=await fixture(t);
  const item={id:'pending',source_title:'Pending',source_description:[],
    library_entry_id:null,source_asset_id:null,pending_job_id:'job-old',
    asset_override_id:null,description_override:null,title_override:null,video_removed:false};
  let r=await route(db,teacher,'PUT',url(),{expected_revision:0,lessons:[item]});
  assert.equal(r.status,200);
  r=await route(db,teacher,'PUT',url(),{expected_revision:1,lessons:[
    {...item,pending_job_id:'job-new'}
  ]});
  assert.equal(r.status,200);
  r=await route(db,teacher,'PATCH',url('unit','pending'),{
    expected_job_id:'job-old',asset_id:'original'});
  assert.equal(r.status,409);
  assert.equal((await route(db,teacher,'GET',url())).body.lessons[0].pending_job_id,'job-new');
});
test('Classes Unit editor contains rich inline description, Library sources, and a closing Save',()=>{
  const html=readFileSync(new URL('../web/cloud-portal.html',import.meta.url),'utf8');
  const portal=readFileSync(new URL('../web/cloud-portal.js',import.meta.url),'utf8');
  const editor=readFileSync(new URL('../web/unit-lesson-editor.js',import.meta.url),'utf8');
  for(const id of ['unit-lesson-dialog','unit-lesson-description','unit-lesson-inline-description',
    'unit-lesson-save-library','unit-lesson-add-from-unit','unit-lesson-add-from-assignment',
    'unit-lesson-rows','unit-lesson-save'])
    assert.match(html,new RegExp('id="'+id+'"'));
  assert.match(portal,/unitLessonEditor\.open/);
  assert.match(editor,/dialog\.close\(\)/);
  assert.match(editor,/storage\.saveVideo\(file,\{kind:'reference'/);
  assert.match(editor,/storage\.mediaSession\.awaitSynced\(job\.job_id\)/);
  assert.match(editor,/saveLessonFromUnit/);
});
