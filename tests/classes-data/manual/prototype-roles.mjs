import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import browserLaunch from '../../../scripts/browser-launch.cjs';
import {
  authenticatePrototype,
  logoutPrototype,
  origin,
  redactPrototypeSecrets,
  resolvePrototypeLoginUrls,
} from './prototype-browser-auth.mjs';

const {isDebugMode, launchBrowser} = browserLaunch;

const loginUrls = resolvePrototypeLoginUrls();
const debug = isDebugMode();
const browser = await launchBrowser(chromium);
const contexts = [];
const errors = [];

async function checkWorkspace(role, view) {
  const context = await browser.newContext({baseURL: origin});
  contexts.push(context);
  const user = await authenticatePrototype(context, role, loginUrls[role]);
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(role + ': ' + redactPrototypeSecrets(error)));
  const revisions = '/api/classes-data/' + role + '/classes/revisions';
  const [response] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === revisions),
    page.goto('/classes'),
  ]);
  assert.equal(response.status(), 200, role + ' class sync failed');
  if (debug) await page.pause();
  assert.equal(await page.locator('meta[name="classes-account"]').getAttribute('content'), user.id);
  const create = page.locator('#add-class');
  if (role === 'student') {
    await page.getByRole('heading', {name: 'My Classes', exact: true}).waitFor();
    assert.equal(await create.isVisible(), false);
  } else {
    await page.locator('#add-class:enabled').waitFor();
  }
  const status = async () => {
    const result = await context.request.get('/api/classes-data/status');
    assert.equal(result.status(), 200);
    const data = await result.json();
    assert.equal(data.account_id, user.id);
    assert.equal(data.user.studio_view, view);
  };
  await status();
  return {id: user.id, status, context};
}

try {
  const teacher = await checkWorkspace('teacher', 'teaching');
  const student = await checkWorkspace('student', 'participating');
  assert.notEqual(student.id, teacher.id);
  assert.equal((await student.context.request.post('/api/auth/logout')).status(), 204);
  assert.equal((await student.context.request.get('/api/classes-data/status')).status(), 401);
  await teacher.status();
  assert.deepEqual(errors, []);
  console.log('Prototype teacher and student workspaces, sync and session isolation passed.');
} catch (error) {
  console.error(redactPrototypeSecrets(error));
  process.exitCode = 1;
} finally {
  await Promise.allSettled(contexts.map(logoutPrototype));
  await browser.close();
}
