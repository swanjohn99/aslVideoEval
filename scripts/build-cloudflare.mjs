import {cp, mkdir, writeFile, access} from 'node:fs/promises';
await mkdir('dist', {recursive: true});
await cp('web', 'dist', {recursive: true});
// Bundle local-only Slide Recorder in the same Worker assets.
await cp('slide-recorder/dist', 'dist/slide-recorder', {recursive: true});
const modules = ['browser-media-store.js','upload-manager.js','cloudflare-media-transport.js','playback-manager.js'];
const mediaModulesReady = (await Promise.all(modules.map(file => access('web/' + file).then(() => true, () => false)))).every(Boolean);
await writeFile('dist/runtime-config.js', "export const mode = 'cloudflare';\\nexport const mediaModulesReady = " + mediaModulesReady + ";\\n");
