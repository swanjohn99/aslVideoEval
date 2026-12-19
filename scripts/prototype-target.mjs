import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {github} from './deployment-policy.mjs';

export const prototypeTarget = Object.freeze({
  account:'4aa8f0c855aa339832e00e74ca576b8d',
  worker:'clipresponse-prototype', database:'clipresponse-prototype',
  uuid:'6f0e3d57-b896-4bdd-9998-83cfea79f0a6', bucket:'clipresponse-videos-prototype',
  origin:'https://clipresponse-prototype.michelle-boruah.workers.dev'
});

export function assertPrototype(config, account) {
  const t = prototypeTarget, db = config.d1_databases?.[0], bucket = config.r2_buckets?.[0];
  if (account !== t.account || config.name !== t.worker || config.vars?.APP_ORIGIN !== t.origin ||
      config.d1_databases?.length !== 1 || db.binding !== 'DB' || db.database_id !== t.uuid ||
      db.database_name !== t.database || db.migrations_dir !== 'migrations-personal' ||
      config.r2_buckets?.length !== 1 || bucket.binding !== 'VIDEOS' || bucket.bucket_name !== t.bucket ||
      config.services?.length || Object.keys(config.vars).some(key => key.startsWith('STAGING_TEST_')))
    throw Error('Refusing a target outside the dedicated prototype resources.');
}

export async function verifyPrototypeTarget(config, account, api) {
  assertPrototype(config, account);
  const t = prototypeTarget;
  const db = await api('/d1/database/' + t.uuid);
  const bucket = await api('/r2/buckets/' + t.bucket);
  const managed = await api('/r2/buckets/' + t.bucket + '/domains/managed');
  const custom = await api('/r2/buckets/' + t.bucket + '/domains/custom');
  const lifecycle = await api('/r2/buckets/' + t.bucket + '/lifecycle');
  const worker = await api('/workers/scripts/' + t.worker + '/settings');
  const bindings = worker.bindings || [];
  if (db.uuid !== t.uuid || db.name !== t.database || bucket.name !== t.bucket ||
      managed.enabled !== false || !Array.isArray(custom.domains) || custom.domains.some(x => x.enabled) ||
      !Array.isArray(lifecycle.rules) || lifecycle.rules.some(x => x.enabled && x.deleteObjectsTransition) ||
      !lifecycle.rules.some(x => x.enabled && x.conditions?.prefix === '' && x.abortMultipartUploadsTransition?.condition?.maxAge === 604800) ||
      bindings.find(x => x.name === 'DB')?.id !== t.uuid || bindings.find(x => x.name === 'VIDEOS')?.bucket_name !== t.bucket ||
      bindings.find(x => x.name === 'APP_ORIGIN')?.text !== t.origin ||
      bindings.some(x => x.name.startsWith('STAGING_TEST_')))
    throw Error('Prototype remote identity, bindings or private bucket verification failed; no mutation allowed.');
}

export async function cloudflareApi(path) {
  const response = await fetch('https://api.cloudflare.com/client/v4/accounts/' + prototypeTarget.account + path, {
    headers:{Authorization:'Bearer ' + process.env.CLOUDFLARE_API_TOKEN}, signal:AbortSignal.timeout(20000)
  });
  const body = await response.json();
  if (!response.ok || body.success !== true) throw Error('Prototype Cloudflare verification failed: ' + response.status);
  return body.result;
}

export async function currentPrototype() {
  if (!/^[a-f0-9]{40}$/.test(process.env.CANDIDATE || '') ||
      (await github('git/ref/heads/prototype')).object.sha !== process.env.CANDIDATE)
    throw Error('Prototype moved; stop rollout without enabling writes.');
}

export async function activatePrototype({enable, read, disable, current}) {
  try {
    await current();
    await enable();
    const active = await read();
    if (active?.writes_available !== 1) throw Error('Prototype write availability acknowledgement failed.');
    await current();
    return active;
  } catch (error) {
    // The target has already been verified. Closing writes must still work
    // when the source branch moves during the final remote acknowledgement.
    await disable();
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await currentPrototype();
  await verifyPrototypeTarget(JSON.parse(await readFile('.wrangler.deploy.jsonc','utf8')), process.env.CLOUDFLARE_ACCOUNT_ID, cloudflareApi);
}
