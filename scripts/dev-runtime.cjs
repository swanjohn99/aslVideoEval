// Shared interpreter discovery for browser tests and optional developer hooks.
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

function findPython(root, {env = process.env, platform = process.platform, run = spawnSync} = {}) {
  const override = env.ASL_TEST_PYTHON || env.ASL_PYTHON;
  const candidates = override ? [[override]] : [
    [path.join(root, '.venv', platform === 'win32' ? 'Scripts' : 'bin', platform === 'win32' ? 'python.exe' : 'python3')],
    ...(platform === 'win32' ? [['py', '-3']] : []),
    ['python3'], ['python'],
  ];
  for (const [command, ...args] of candidates) {
    const result = run(command, [...args, '-c', 'import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)'], {
      env, encoding: 'utf8', windowsHide: true, timeout: 10000,
    });
    if (!result.error && result.status === 0) return {command, args};
  }
  throw new Error(override ? `ASL_TEST_PYTHON/ASL_PYTHON must point to Python 3.10 or newer: ${override}` : 'Install Python 3.10 or newer, or set ASL_TEST_PYTHON to its executable.');
}

function loadPlaywright() {
  if (process.env.ASL_TEST_NODE_MODULES) return require(path.join(process.env.ASL_TEST_NODE_MODULES, 'playwright'));
  try {return require('playwright');}
  catch (error) {
    throw new Error('Playwright is required for UI tests. Run npm install, then npx playwright install chromium.', {cause: error});
  }
}

function browserOptions(downloadsPath, env = process.env) {
  const options = {
    headless: true, downloadsPath,
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
  };
  if (env.ASL_TEST_BROWSER) {
    if (!fs.existsSync(env.ASL_TEST_BROWSER)) throw new Error(`ASL_TEST_BROWSER does not exist: ${env.ASL_TEST_BROWSER}`);
    options.executablePath = env.ASL_TEST_BROWSER;
  }
  return options;
}

module.exports = {findPython, loadPlaywright, browserOptions};
