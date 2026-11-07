const test = require('node:test');
const assert = require('node:assert/strict');
const {browserOptions} = require('../scripts/dev-runtime.cjs');

test('UI tests use Playwright bundled Chromium without a machine-specific path', () => {
  assert.equal(browserOptions('/downloads', {}).executablePath, undefined);
  assert.equal(browserOptions('/downloads', {ASL_TEST_BROWSER: __filename}).executablePath, __filename);
  assert.throws(() => browserOptions('/downloads', {ASL_TEST_BROWSER: '/missing-browser'}), /does not exist/);
});
