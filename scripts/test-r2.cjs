const fs = require('node:fs');
const path = require('node:path');
const {spawn} = require('node:child_process');
const {randomUUID} = require('node:crypto');
const {findPython, loadPlaywright, browserOptions} = require('./dev-runtime.cjs');
const root = path.resolve(__dirname, '..');
const output = path.join(root, 'test-results', 'r2-' + randomUUID());
fs.mkdirSync(output, {recursive: true});
const python = findPython(root);
const server = spawn(python.command, [...python.args, '-u', '-m', 'tests.r2_ui_server', path.join(output, 'data')], {cwd: root});
let log = '', browser;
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
  for (const role of ['student', 'teacher']) {
    const context = await browser.newContext({viewport: {width: 1440, height: 1000}});
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(base + '/login');
    await page.locator('#login-form input[name=username]').fill(role);
    await page.locator('#login-form input[name=password]').fill(role + '-password');
    await page.locator('#login-form button').click();
    if (role === 'teacher') {
      await page.locator('#upload-r2').click();
      await expect(page.locator('#r2-folder-fields')).toBeHidden();
      await expect(page.locator('#r2-lms-folders')).toBeVisible();
      await page.locator('#r2-confirm').click();
      await expect(page.locator('#r2-result')).toContainText('local video is preserved');
      await page.locator('#r2-confirm').click();
      await expect(page.locator('#r2-result')).toContainText('Uploaded to asl-lms/');
      await expect(page.locator('#r2-result')).toContainText('/evaluated/');
    } else {
      const upload = page.getByRole('button', {name: 'Upload to R2', exact: true});
      await upload.click();
      await expect(page.locator('.assignment [role=status]')).toContainText('local video is preserved');
      await upload.click();
      await expect(page.locator('.assignment [role=status]')).toContainText('Uploaded to asl-lms/');
      await expect(page.locator('.assignment [role=status]')).toContainText('/submissions/');
    }
    await page.screenshot({path: path.join(output, role + '.png'), fullPage: true});
    if (errors.length) throw new Error(errors.join('\n'));
    await context.close();
  }
  console.log('R2 student and teacher upload UI passed, including failure and retry. Screenshots: ' + output);
})().catch(error => {console.error(error); process.exitCode = 1;}).finally(async () => {await browser?.close(); server.kill();});
