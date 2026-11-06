import {cp, mkdir, writeFile} from 'node:fs/promises';
await mkdir('dist', {recursive: true});
await cp('web', 'dist', {recursive: true});
await writeFile('dist/runtime-config.js', "export const mode = 'cloudflare';\n");
