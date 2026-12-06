import {cp, mkdir, writeFile, access} from 'node:fs/promises';
import {writeReleaseManifest} from './lifecycle-release.mjs';
import {buildClasses2Offline} from './classes2-offline-build.mjs';
await mkdir('dist', {recursive: true});
await cp('web', 'dist', {recursive: true});
await cp('shared/classes-data', 'dist/shared/classes-data', {recursive: true});
// Bundle local-only Slide Recorder in the same Worker assets.
await cp('slide-recorder/dist', 'dist/slide-recorder', {recursive: true});
const modules = ['browser-media-store.js','upload-manager.js','cloudflare-media-transport.js','playback-manager.js','cached-player.js'];
const modulesPresent = (await Promise.all(modules.map(file => access('web/' + file).then(() => true, () => false)))).every(Boolean);
// Enable the new protocol only after PR1↔PR2 routing and PR3 grants pass E2E checks.
const mediaModulesReady = modulesPresent && process.env.CLIPRESPONSE_MEDIA_V2_ENABLED === '1';
await writeFile('dist/runtime-config.js', "export const mode = 'cloudflare';\nexport const mediaModulesReady = " + mediaModulesReady + ";\n");
await buildClasses2Offline();
await writeReleaseManifest();
