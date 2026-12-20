import {execFileSync} from 'node:child_process';
import {currentPrototype} from './prototype-target.mjs';

await currentPrototype();
if (process.env.GOOGLE_CLIENT_SECRET || process.env.PROTOTYPE_LOGIN_LINKS_ENABLED !== '1') {
  await import('./deployment-publish.mjs');
} else {
  execFileSync(
    process.execPath,
    ['node_modules/wrangler/bin/wrangler.js', 'deploy', '--no-bundle', '--config', '.wrangler.deploy.jsonc'],
    {stdio: 'inherit'}
  );
}
