import {createHash} from 'node:crypto';
import {execFileSync, spawnSync} from 'node:child_process';
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

export function dependencyKey(manifest, lock, runtime) {
  return createHash('sha256').update(JSON.stringify([manifest, lock, runtime])).digest('hex');
}

function dependencies() {
  const key = dependencyKey(readFileSync('package.json', 'utf8'), readFileSync('package-lock.json', 'utf8'),
    [process.version, process.platform, process.arch]);
  const stamp = 'node_modules/.preflight-lock';
  const npm = process.env.npm_execpath;
  if (existsSync(stamp) && readFileSync(stamp, 'utf8') === key &&
      spawnSync(process.execPath, [npm, 'ls', '--all', '--include=dev'], {stdio: 'ignore'}).status === 0) {
    console.log('Reusing locked npm dependencies');
    return;
  }
  console.log('Installing locked npm dependencies');
  execFileSync(process.execPath, [npm, 'ci', '--include=dev', '--no-audit', '--no-fund'], {stdio: 'inherit'});
  writeFileSync(stamp, key);
}

export async function ensureBrowser(probe, install) {
  try {
    await probe();
  } catch (error) {
    if (!install || !/Executable doesn't exist|distribution .* is not found/i.test(error.message)) throw error;
    await install();
    await probe();
  }
}

function playwright(...args) {
  execFileSync(process.execPath, ['node_modules/playwright/cli.js', ...args], {stdio: 'inherit'});
}

async function verifyBrowsers(system) {
  const {chromium, firefox, webkit} = await import('playwright');
  const probes = [
    ['chromium', chromium, {}],
    ['chromium', chromium, {executablePath: chromium.executablePath()}],
    ['firefox', firefox, {}],
    ['webkit', webkit, {}],
    ['chrome', chromium, {channel: 'chrome'}]
  ];
  const attempted = new Set();
  for (const [name, engine, options] of probes) {
    const label = options.executablePath ? 'full Chromium' : name;
    const probe = async () => {
      const browser = await engine.launch({headless: true, timeout: 20000, ...options});
      await browser.close();
    };
    const install = () => {
      attempted.add(name);
      playwright('install', '--no-remove', name);
    };
    try {
      const permitted = !attempted.has(name) && (name !== 'chrome' || system);
      await ensureBrowser(probe, permitted ? install : undefined);
      console.log('PASS', label);
    } catch (error) {
      const lines = error.message.split('\n');
      const cause = lines.find(line => /FATAL:|permission denied|operation not permitted|missing dependencies|lib[\w.-]+\.so/i.test(line));
      console.error('FAIL', label, (cause || lines[0]).trim().slice(0, 400));
      process.exitCode = 1;
    }
  }
  if (process.exitCode) console.error('Setup incomplete. Check browser downloads, launch permissions and OS libraries. For system installation use npm run preflight:setup -- --with-system-deps on an authorized host.');
}

async function main(args) {
  if (args.length && (args.length !== 1 || args[0] !== '--with-system-deps')) {
    throw Error('Usage: npm run preflight:setup -- [--with-system-deps]');
  }
  const major = Number(process.versions.node.split('.')[0]);
  if (major < 22) throw Error('Install Node 22 and npm before running setup.');
  if (major !== 22) console.warn('CI uses Node 22. Current runtime:', process.version);
  dependencies();
  const system = args.includes('--with-system-deps');
  if (system && process.platform === 'linux') playwright('install-deps', 'chromium', 'firefox', 'webkit');
  await verifyBrowsers(system);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main(process.argv.slice(2));
}
