import {cp, mkdir, writeFile} from 'node:fs/promises';
await mkdir('dist', {recursive: true});
await cp('web', 'dist', {recursive: true});
// Bundle local-only Slide Recorder in the same Worker assets.
await cp('slide-recorder/dist', 'dist/slide-recorder', {recursive: true});
await writeFile('dist/runtime-config.js', "export const mode = 'cloudflare';\n");
