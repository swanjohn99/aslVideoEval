import {build} from 'esbuild';
import {copyFile, mkdir} from 'node:fs/promises';

await mkdir(new URL('../web/vendor/', import.meta.url), {recursive: true});
await build({entryPoints: ['node_modules/mediabunny/dist/modules/src/index.js'], bundle: true,
  format: 'esm', platform: 'browser', target: 'es2021', minify: true,
  outfile: 'web/vendor/mediabunny.mjs', legalComments: 'inline',
  banner: {js: '// Mediabunny 1.62.1 — MPL-2.0. See MEDIABUNNY-LICENSE.txt and README.md in this directory.'}});
await copyFile('node_modules/mediabunny/LICENSE', 'web/vendor/MEDIABUNNY-LICENSE.txt');
