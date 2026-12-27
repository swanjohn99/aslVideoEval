// Shared by Node tests, manual scripts, and Playwright Test. Keep this module browserless.
const fs = require('node:fs');

const CHROME_FALLBACKS = Object.freeze({
  win32: Object.freeze(['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe']),
  darwin: Object.freeze(['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']),
  linux: Object.freeze(['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']),
});

function isDebugMode(env = process.env) {
  if (env.PWDEBUG === undefined || env.PWDEBUG === '0') return false;
  if (env.PWDEBUG === '1') return true;
  throw new Error('PWDEBUG must be 0 or 1');
}

function isHeadless(env = process.env) {
  const debug = isDebugMode(env);
  if (env.HEADED === undefined) return !debug;
  if (env.HEADED === '0') {
    if (debug) throw new Error('HEADED=0 conflicts with PWDEBUG=1 (debug mode requires a visible browser)');
    return true;
  }
  if (env.HEADED === '1') return false;
  throw new Error('HEADED must be 0 (headless) or 1 (visible)');
}

function getSlowMo(env = process.env) {
  if (env.BROWSER_SLOW_MO === undefined) return 0;
  if (typeof env.BROWSER_SLOW_MO !== 'string' || !/^\d+$/.test(env.BROWSER_SLOW_MO)) {
    throw new Error('BROWSER_SLOW_MO must be a non-negative integer (milliseconds)');
  }
  const value = Number(env.BROWSER_SLOW_MO);
  if (!Number.isSafeInteger(value)) {
    throw new Error('BROWSER_SLOW_MO must be a non-negative safe integer (milliseconds)');
  }
  return value;
}

function resolveChromiumExecutable(engine, env = process.env, platform = process.platform, exists = fs.existsSync) {
  if (env.ASL_TEST_BROWSER) {
    if (!exists(env.ASL_TEST_BROWSER)) {
      throw new Error('ASL_TEST_BROWSER does not exist: ' + env.ASL_TEST_BROWSER);
    }
    return env.ASL_TEST_BROWSER;
  }
  if (typeof engine?.executablePath === 'function') {
    const bundled = engine.executablePath();
    if (bundled && exists(bundled)) return undefined;
    const candidates = CHROME_FALLBACKS[platform] || [];
    return candidates.find(candidate => exists(candidate));
  }
  return undefined;
}

function browserLaunchOptions(engine, options = {}, env = process.env, platform = process.platform, exists = fs.existsSync) {
  const headless = isHeadless(env);
  const envSlowMo = getSlowMo(env);
  const resolved = {...options, headless};
  if (options.slowMo === undefined && envSlowMo > 0) {
    resolved.slowMo = envSlowMo;
  }
  if (options.executablePath === undefined) {
    const executablePath = resolveChromiumExecutable(engine, env, platform, exists);
    if (executablePath) resolved.executablePath = executablePath;
  }
  return resolved;
}

function launchBrowser(engine, options = {}, env = process.env) {
  return engine.launch(browserLaunchOptions(engine, options, env));
}

function launchPersistentContext(engine, userDataDir, options = {}, env = process.env) {
  return engine.launchPersistentContext(userDataDir, browserLaunchOptions(engine, options, env));
}

module.exports = {
  isDebugMode,
  isHeadless,
  getSlowMo,
  resolveChromiumExecutable,
  browserLaunchOptions,
  launchBrowser,
  launchPersistentContext,
};
