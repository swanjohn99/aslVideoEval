import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('closed offline template isolates migrated data, writes and sessions', {timeout:180000}, async t => {
  const {prepareTemplate, copyTemplate} = await import('../scripts/offline-template.mjs');
  const {startLocalDevServer} = await import('../scripts/dev-local.mjs');
  const root = await mkdtemp(join(tmpdir(),'offline-template-'));
  t.after(() => rm(root,{recursive:true,force:true,maxRetries:4}));
  const seed = join(root,'seed');
  await prepareTemplate(seed);
  let migrations;
  for (const name of ['first','second']) {
    const stateDir = join(root,name);
    await copyTemplate(seed,stateDir);
    const app = await startLocalDevServer({port:0,stateDir,autoLogin:false,timezone:'UTC'});
    try {
      const count = table => app.db.prepare('SELECT COUNT(*) AS n FROM '+table).first('n');
      const applied = await count('d1_migrations');
      assert.ok(applied > 0);
      migrations ??= applied;
      assert.equal(applied,migrations);
      assert.equal(await count('sessions'),0);
      assert.equal(await app.db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name='probe'").first('n'),0);
      if (name === 'first') {
        await app.db.exec('CREATE TABLE probe (id INTEGER PRIMARY KEY)');
        const response = await fetch(app.url+'/__dev/login?as=teacher&next=/classes',{redirect:'manual'});
        assert.ok(response.headers.get('set-cookie'));
        await response.body?.cancel();
        assert.ok(await count('sessions') > 0);
      }
    } finally { await app.close(); }
  }
});

test('template copy fails visibly when the seed is missing', async t => {
  const {copyTemplate} = await import('../scripts/offline-template.mjs');
  const root = await mkdtemp(join(tmpdir(),'offline-missing-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  await assert.rejects(copyTemplate(join(root,'missing'),join(root,'copy')), {code:'ENOENT'});
});
