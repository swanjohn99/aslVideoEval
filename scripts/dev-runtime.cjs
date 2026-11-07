// Shared browser discovery for UI tests.
const fs = require('node:fs');
const path = require('node:path');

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

module.exports = {loadPlaywright, browserOptions};
