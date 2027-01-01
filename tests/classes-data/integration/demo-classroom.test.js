import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parseCliArgs, startLocalDevServer} from '../../../scripts/dev-local.mjs';

test('demo preserves classroom edits and isolates student work and reset', async t => {
  const root = await mkdtemp(join(tmpdir(), 'demo-classroom-'));
  const options = {port: 0, demo: true, stateDir: root, defaultAccount: 'student'};
  let app;
  t.after(async () => {
    await app?.close();
    await rm(root, {recursive: true, force: true});
  });
  const ordinary = join(root, 'ordinary');
  await writeFile(ordinary, 'keep');
  app = await startLocalDevServer(options);
  const count = () => app.db.prepare('SELECT count(*) AS n FROM class_blobs').first('n');
  assert.equal(await count(), 4, 'demo starts with four classes');
  assert.throws(() => parseCliArgs(['--demo','--host','0.0.0.0']), /non-loopback/);
  assert.throws(() => parseCliArgs(['--demo','--state-dir',root]), /state-dir/);
  const login = await fetch(app.url, {redirect: 'manual'});
  const cookie = login.headers.get('set-cookie').split(';')[0];
  async function get(path) {
    const response = await fetch(app.url + '/api/classes-data/' + path, {headers: {cookie}});
    assert.equal(response.status, 200, path);
    return response.json();
  }
  const threads = async n => (await get('lessons/c1-u1-l' + n + '/comments?class_id=c1')).student_threads;
  assert.equal((await threads(1)).length, 2);
  const own = await threads(2);
  assert.equal(own.length, 1);
  assert.equal((own[0].teacher_replies ?? own[0].replies).length, 1);
  const {response} = await get('student/responses/c1-u1-a1');
  assert.equal(response.student_id, own[0].student_id);
  assert.equal(await app.db.prepare("SELECT count(*) AS n FROM assignment_response_blobs WHERE assignment_id='c1-u1-a1'").first('n'), 32);
  await app.db.prepare("UPDATE users SET display_name='Edited' WHERE email='student@local.test'").run();
  const name = () => app.db.prepare("SELECT display_name FROM users WHERE email='student@local.test'").first('display_name');
  await app.close();
  app = await startLocalDevServer(options);
  assert.equal(await count(), 4);
  assert.equal(await name(), 'Edited');
  await app.close();
  app = await startLocalDevServer({...options, fresh: true});
  assert.notEqual(await name(), 'Edited');
  assert.equal(await count(), 4);
  assert.equal(await readFile(ordinary, 'utf8'), 'keep');
});
