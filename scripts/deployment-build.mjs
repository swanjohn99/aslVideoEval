import {execFileSync} from 'node:child_process';
import {readdir, readFile, writeFile} from 'node:fs/promises';
import {prototypeBanner} from './prototype-banner.mjs';

const run = (file, args, cwd = process.cwd()) => execFileSync(process.execPath, [file, ...args], {cwd, stdio:'inherit'});
const root = process.cwd();
run(root + '/slide-recorder/node_modules/typescript/bin/tsc', ['--noEmit','-p','tsconfig.app.json'], root + '/slide-recorder');
run(root + '/slide-recorder/node_modules/vite/bin/vite.js', ['build'], root + '/slide-recorder');
run('scripts/build-cloudflare.mjs', []);
if (process.env.PROTOTYPE_BUILD === '1') {
  const commit = execFileSync('git', ['rev-parse','HEAD'], {encoding:'utf8'}).trim();
  const timestamp = new Date().toISOString();
  // Insert before release hashing/offline closure so the normal release verifier
  // validates the banner together with every other deployed asset.
  for (const name of [...await readdir('dist'), 'slide-recorder/index.html']) {
    if (!name.endsWith('.html')) continue;
    const path = 'dist/' + name;
    const html = await readFile(path, 'utf8');
    await writeFile(path, prototypeBanner(html, commit, timestamp));
  }
  // Both generators are reviewed tooling. They consume application files as data.
  const {writeReleaseManifest} = await import('./lifecycle-release.mjs');
  const {buildClassesOffline} = await import('./classes-offline-build.mjs');
  await writeReleaseManifest();
  await buildClassesOffline();
}
run('node_modules/wrangler/bin/wrangler.js', ['deploy','--dry-run','--outdir','.deployment-worker','--config','wrangler.jsonc']);
