// Shared by Node tests and Playwright Test. Keep this module browserless.
function isHeadless(env = process.env) {
  if (env.HEADED === undefined || env.HEADED === '0') return true;
  if (env.HEADED === '1') return false;
  throw new Error('HEADED must be 0 (headless) or 1 (visible)');
}

function launchBrowser(engine, options = {}, env = process.env) {
  return engine.launch({...options, headless: isHeadless(env)});
}

module.exports = {isHeadless, launchBrowser};
