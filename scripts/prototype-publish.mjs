import {execFileSync} from 'node:child_process';
import {mkdtemp, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {currentPrototype} from './prototype-target.mjs';

await currentPrototype();
if (!process.env.GOOGLE_CLIENT_SECRET) throw Error('Dedicated prototype OAuth secret is required.');
const dir = await mkdtemp(join(tmpdir(), 'prototype-secrets-'));
try {
  const path = join(dir, 'secrets.json');
  await writeFile(path, JSON.stringify({GOOGLE_CLIENT_SECRET:process.env.GOOGLE_CLIENT_SECRET}), {mode:0o600});
  execFileSync(process.execPath, ['node_modules/wrangler/bin/wrangler.js','deploy','--no-bundle','--config','.wrangler.deploy.jsonc','--secrets-file',path], {stdio:'inherit'});
} finally {
  await rm(dir, {recursive:true, force:true});
}
