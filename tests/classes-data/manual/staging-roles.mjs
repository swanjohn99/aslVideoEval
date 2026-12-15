import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {STAGING_TEST_AUTH_ORIGIN as origin} from '../../../cloudflare/staging-test-auth.js';

const secret = process.env.STAGING_TEST_AUTH_SECRET?.trim();
assert.ok(secret, 'Missing STAGING_TEST_AUTH_SECRET');
const browser = await chromium.launch({headless: true});
const contexts = [];
const errors = [];

async function checkWorkspace(role, view) {
  const context = await browser.newContext({baseURL: origin});
  contexts.push(context);
  const auth = await context.request.post('/api/auth/test-session', {
    headers: {Authorization: 'Bearer ' + secret},
    data: {user: role},
    maxRedirects: 0,
  });
  assert.equal(auth.status(), 200, role + ' test login failed');
  const {user} = await auth.json();
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(role + ': ' + error.message));
  const revisions = '/api/classes-data/' + role + '/classes/revisions';
  const [response] = await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === revisions),
    page.goto('/classes'),
  ]);
  assert.equal(response.status(), 200, role + ' class sync failed');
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
  console.log('Teacher and student workspaces, sync and session isolation passed.');
} finally {
  await Promise.allSettled(contexts.map(context => context.request.post('/api/auth/logout')));
  await browser.close();
}
