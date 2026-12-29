import {createHash} from 'node:crypto';
import {readFile,readdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {schemaFingerprint} from './select-staging-schema.mjs';
import {CONTENT_LIFECYCLE_CONTRACTS} from '../web/lifecycle-contracts.js';

export const sha256=value=>createHash('sha256').update(value).digest('hex');
async function sources(dir){
  return (await readdir(dir,{withFileTypes:true})).filter(entry=>entry.isFile()&&/\.(js|mjs|jsonc|css|html)$/.test(entry.name))
    .map(entry=>join(dir,entry.name).replaceAll('\\','/')).sort();
}
const GENERATED_RELEASE_ASSETS=new Set(['release-id.js','classes-offline-sw.js','library-offline-sw.js','studio-offline-sw.js']);
export async function releaseManifest(){
  const assets={};
  for(const name of (await readdir('dist')).sort()){
    if(/\.(js|mjs|css|html)$/.test(name)&&!GENERATED_RELEASE_ASSETS.has(name))assets['/'+name]=sha256(await readFile(join('dist',name)));
  }
  const schema_fingerprint=await schemaFingerprint('migrations-personal');
  const source_hashes={};
  for(const path of [...await sources('cloudflare'),...await sources('web'),...await sources('scripts'),'wrangler.jsonc'])source_hashes[path]=sha256(await readFile(path));
  const identity={schema_fingerprint,contracts:CONTENT_LIFECYCLE_CONTRACTS,assets,source_hashes};
  return {release_id:sha256(JSON.stringify(identity)),...identity,
    media_modules_ready:(await readFile('dist/runtime-config.js','utf8')).includes('mediaModulesReady = true')};
}
export async function writeReleaseManifest(){
  const manifest=await releaseManifest();
  await writeFile('dist/release-id.js','export const RELEASE_ID = '+JSON.stringify(manifest.release_id)+';\n');
  await writeFile('dist/lifecycle-release.json',JSON.stringify(manifest,null,2)+'\n');
  console.log('Lifecycle release '+manifest.release_id+'; schema '+manifest.schema_fingerprint+'; activation unchanged.');
  return manifest;
}
