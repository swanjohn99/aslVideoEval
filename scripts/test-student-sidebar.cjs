const fs = require('node:fs');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {randomUUID} = require('node:crypto');
const {findPython, loadPlaywright, browserOptions} = require('./dev-runtime.cjs');

const root = path.resolve(__dirname, '..');
const output = path.join(root, 'test-results', 'student-sidebar-' + randomUUID());
fs.mkdirSync(output, {recursive: true});
const python = findPython(root);
const server = spawn(python.command, [...python.args, '-u', '-m', 'tests.student_sidebar_ui_server', path.join(output, 'data')], {cwd: root});
let log = '';
let browser;
server.stdout.on('data', chunk => log += chunk);
server.stderr.on('data', chunk => log += chunk);

(async () => {
  for (let attempt = 0; attempt < 100 && !/http:\/\/127\.0\.0\.1:\d+/.test(log); attempt++) {
    if (server.exitCode !== null) throw new Error(log);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const base = log.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  if (!base) throw new Error('Fixture did not start: ' + log);
  const {chromium} = loadPlaywright();
  const {expect} = process.env.ASL_TEST_NODE_MODULES ? require(path.join(process.env.ASL_TEST_NODE_MODULES, 'playwright/test')) : require('playwright/test');
  browser = await chromium.launch(browserOptions(output));
  const page = await browser.newPage({viewport: {width: 1440, height: 1000}});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(base + '/login');
  await page.locator('#login-form input[name=username]').fill('student');
  await page.locator('#login-form input[name=password]').fill('student-password');
  await page.locator('#login-form button').click();

  const cards = page.locator('#student-submissions .student-submission');
  await expect(cards).toHaveCount(1);
  await expect(cards.locator('strong')).toHaveText('Introduce yourself');
  await expect(page.locator('#student-upload-status')).toHaveText('Playing from the local video cache.');
  await expect.poll(() => page.locator('#student-video').getAttribute('src')).toMatch(/^blob:/);
  await expect.poll(() => page.evaluate(async () => (await (await caches.open('still-local-media-v1')).keys()).length)).toBeGreaterThan(0);
  await page.locator('#student-breadcrumb select[aria-label="Assignment"]').selectOption({label: 'Favorite food'});
  await expect(page.locator('#student-assignment-title')).toHaveText('Favorite food');
  await expect(cards).toHaveCount(1);
  await expect(page.locator('#student-submissions')).not.toContainText('No videos');

  await cards.locator('.student-submission-select').click();
  await expect(page.locator('#student-assignment-title')).toHaveText('Introduce yourself');
  await expect(page.locator('#student-breadcrumb select[aria-label="Assignment"]')).toHaveValue(await page.locator('#student-breadcrumb select[aria-label="Assignment"] option', {hasText: 'Introduce yourself'}).getAttribute('value'));
  await page.screenshot({path: path.join(output, 'student-sidebar.png'), fullPage: true});
  if (errors.length) throw new Error(errors.join('\n'));
  console.log('Student sidebar retained all videos across breadcrumb changes. Screenshot: ' + output);
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(async () => {
  await browser?.close();
  server.kill();
});
