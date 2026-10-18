const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {findPython, browserOptions} = require('../scripts/dev-runtime.cjs');

test('UI runtime uses a supported project virtual environment on either platform', () => {
  for (const platform of ['darwin', 'win32']) {
    const expected = path.join('/project', '.venv', platform === 'win32' ? 'Scripts' : 'bin', platform === 'win32' ? 'python.exe' : 'python3');
    const python = findPython('/project', {platform, env: {}, run: command => ({status: command === expected ? 0 : 1})});
    assert.equal(python.command, expected);
  }
});

test('UI runtime skips an unsupported virtual environment and finds Python on macOS', () => {
  const python = findPython('/project', {platform: 'darwin', env: {}, run: command => ({status: command === 'python3' ? 0 : 1})});
  assert.deepEqual(python, {command: 'python3', args: []});
});

test('UI runtime supports the Windows Python launcher', () => {
  const python = findPython('/project', {platform: 'win32', env: {}, run: command => ({status: command === 'py' ? 0 : 1})});
  assert.deepEqual(python, {command: 'py', args: ['-3']});
});

test('an explicit interpreter with spaces takes priority and cannot silently fall back', () => {
  const env = {ASL_TEST_PYTHON: '/Class videos/Python', ASL_PYTHON: '/other/Python'};
  const commands = [];
  const python = findPython('/project', {env, run: command => {commands.push(command); return {status: 0};}});
  assert.equal(python.command, env.ASL_TEST_PYTHON);
  assert.deepEqual(commands, [env.ASL_TEST_PYTHON]);
  assert.throws(() => findPython('/project', {env, run: () => ({status: 1})}), /must point to Python 3.10/);
});

test('UI tests use Playwright bundled Chromium without a machine-specific path', () => {
  assert.equal(browserOptions('/downloads', {}).executablePath, undefined);
  assert.equal(browserOptions('/downloads', {ASL_TEST_BROWSER: __filename}).executablePath, __filename);
  assert.throws(() => browserOptions('/downloads', {ASL_TEST_BROWSER: '/missing-browser'}), /does not exist/);
});
