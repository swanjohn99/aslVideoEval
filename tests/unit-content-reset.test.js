import test from 'node:test';
import assert from 'node:assert/strict';
import {lifecycleMiniflareFixture,seedLegacyLifecycleData} from './helpers/lifecycle-miniflare.mjs';
import {unitLessonsRoute,unitLessonWorkspace} from '../cloudflare/unit-lessons.js';

const request=(path,method='GET',body)=>new Request('https://example.test'+path,{
  method,headers:{'content-type':'application/json'},
  ...(body?{body:JSON.stringify(body)}:{})
});

test('reset archives existing children and preserves submissions and class structure',async t=>{
  const fixture=await lifecycleMiniflareFixture({beforeFoundation:seedLegacyLifecycleData,
    beforeReset:async db=>{
      const now=Date.now();
      await db.prepare('INSERT INTO unit_feedback_videos(id,unit_id,asset_id,title,created_at) VALUES(?,?,?,?,?)')
        .bind('old-video','unit','asset','Old unit video',now).run();
      await db.prepare("INSERT INTO unit_lessons(id,unit_id,base_title,base_description_json,created_at,updated_at) VALUES(?,?,?,'[]',?,?)")
        .bind('old-lesson','unit','Old lesson',now,now).run();
    }});
  t.after(()=>fixture.close());
  const db=fixture.db;
  const assignment=await db.prepare("SELECT archived_at,unit_id FROM assignments WHERE id='assignment'").first();
  assert.ok(assignment.archived_at);
  assert.equal(assignment.unit_id,'unit');
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM submissions WHERE assignment_id='assignment'").first()).n,1);
  assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM units WHERE id='unit'").first()).n,1);
  assert.ok((await db.prepare("SELECT archived_at FROM unit_lessons WHERE id='old-lesson'").first()).archived_at);
  assert.ok((await db.prepare("SELECT archived_at FROM unit_feedback_videos WHERE id='old-video'").first()).archived_at);
  const newLesson=await unitLessonsRoute(request('/api/units/unit/lessons','PUT',{
    revision:0,title:'Unit',lessons:[{id:'new-lesson',base_title:'Fresh lesson',
      description_override:[{type:'p',children:[{type:'text',text:'New teaching content'}]}],video_mode:'remove'}]
  }),{DB:db},{id:'teacher'},'/api/units/unit/lessons');
  assert.equal(newLesson.status,200,JSON.stringify(await newLesson.json()));
  const visible=await unitLessonWorkspace({DB:db},{id:'teacher'},'teaching');
  assert.deepEqual(visible.map(item=>item.id),['new-lesson']);
  await assert.rejects(db.prepare("DELETE FROM assignments WHERE id='assignment'").run(),/Archived assignment must be preserved/);
});
