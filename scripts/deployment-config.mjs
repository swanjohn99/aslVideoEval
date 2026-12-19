import {readFile, writeFile} from 'node:fs/promises';

const path = '.wrangler.deploy.jsonc';
const config = JSON.parse(await readFile(path, 'utf8'));
if (config.build || config.find_additional_modules || config.rules)
  throw Error('Only the reviewed prebuilt Worker may be deployed.');
config.main = '.deployment-worker/personal-worker.js';
config.no_bundle = true;
config.find_additional_modules = false;
await writeFile(path, JSON.stringify(config, null, 2) + '\n');
