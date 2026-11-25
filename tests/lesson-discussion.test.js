import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
test('Studio mounts shared lesson discussion for lesson selection',()=>{
  const app=read('web/app.js');
  assert.match(app,/unitDiscussion=mountUnitDiscussion\(root,\{\s*entry:\{\.\.\.selectedUnitLesson,is_unit_lesson:true\}/);
  assert.doesNotMatch(app,/mountUnitLesson\(root/);
});
test('lesson comments allow text-only content, and route media through the lesson target',()=>{
  const ui=read('web/unit-discussion.js'),server=read('cloudflare/lms.js'),migration=read('migrations-personal/0118_lesson_discussions.sql');
  assert.match(ui,/hasVideo\|\|next\?\.is_unit_lesson/);
  assert.match(ui,/feedback_video_id: entryDraft.targetId/);
  assert.match(server,/JOIN unit_lesson_comments cm ON cm.asset_id=a.id/);
  assert.match(server,/video\.lesson_id&&!video\.asset_id\?null:body\.timestamp/);
  assert.match(migration,/lesson_id TEXT NOT NULL REFERENCES unit_lessons\(id\) ON DELETE CASCADE/);
  assert.match(migration,/timestamp REAL CHECK\(timestamp IS NULL OR timestamp>=0\)/);
});
