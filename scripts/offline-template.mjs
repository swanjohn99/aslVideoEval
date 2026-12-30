import {cp} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {acquire, bounded} from './offline-lifecycle.mjs';

// Only the offline suite coordinator builds the template. Close Miniflare before
// starting any test workers so no live SQLite files are ever copied.
export async function prepareTemplate(stateDir) {
  const {startLocalDevServer} = await import('./dev-local.mjs');
  const app = await acquire('prepare offline database', () =>
    startLocalDevServer({port:0, stateDir, autoLogin:false, timezone:'UTC'}), 90000);
  await bounded('close database template', () => app.close(), 30000);
}

export function copyTemplate(seed, stateDir) {
  return bounded('copy offline database', () => cp(join(seed,'d1'),join(stateDir,'d1'),
    {recursive:true,force:false,errorOnExist:true}));
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await prepareTemplate(process.env.OFFLINE_TEMPLATE);
}
