import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {cp, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';

test('Cloudflare builds package the login page only for prototype', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'release-assets-'));
  t.after(() => rm(cwd, {recursive: true, force: true}));
  for (const path of ['web', 'scripts', 'shared', 'cloudflare', 'migrations-personal', 'wrangler.jsonc']) {
    await cp(path, join(cwd, path), {recursive: true});
  }
  await mkdir(join(cwd, 'slide-recorder/dist'), {recursive: true});
  await writeFile(join(cwd, 'slide-recorder/dist/index.html'), '<html><head></head></html>');
  for (const mode of ['1', '0']) {
    execFileSync(process.execPath, [resolve('scripts/build-cloudflare.mjs')], {
      cwd, env: {...process.env, PROTOTYPE_BUILD: mode},
    });
    const {assets} = JSON.parse(await readFile(join(cwd, 'dist/lifecycle-release.json'), 'utf8'));
    assert.ok(assets['/index.html']);
    assert.equal(Object.hasOwn(assets, '/prototype-login.html'), mode === '1',
      'Only prototype releases should verify the prototype login page');
    assert.equal(existsSync(join(cwd, 'dist/prototype-login.html')), mode === '1');
  }
});
