import test from 'node:test';
import assert from 'node:assert/strict';
import {archiveBoundary} from '../helpers/archive-boundary.mjs';
import {saveCourse} from './fixture.mjs';

test('removing membership blocks archive acquisition and completion while completed personal archives remain verifiable',async t=>{
  const boundary=await archiveBoundary(t);
  const complete=await boundary.finalize();
  assert.equal(complete.status,200);
  const {completion}=await complete.json();
  const before=boundary.snapshot();
  assert.equal((await boundary.remove()).status,200);
  assert.equal((await boundary.acquire()).status,404);
  assert.equal((await boundary.finalize()).status,404);
  assert.equal((await boundary.verify(boundary.envelope,completion)).status,200);
  assert.equal((await boundary.verify(boundary.envelope,completion,'bob')).status,403);
  assert.deepEqual(boundary.snapshot(),before,'Revocation and archive checks must preserve accepted work');
});

test('a class change between acquisition and completion rejects the stale snapshot without modifying student work',async t=>{
  const boundary=await archiveBoundary(t);
  const before=boundary.snapshot();
  await saveCourse(boundary.env,{...boundary.course,title:'Updated class'}, {base:1,saveId:'changed'});
  const result=await boundary.finalize();
  assert.equal(result.status,409);
  assert.equal((await result.json()).error.code,'ARCHIVE_CLASS_CHANGED');
  const fresh=await (await boundary.acquire()).json();
  assert.equal((await boundary.finalize(fresh)).status,200);
  assert.deepEqual(boundary.snapshot(),before);
});
