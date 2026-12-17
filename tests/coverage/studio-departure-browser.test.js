import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {startLocalDevServer} from '../../scripts/dev-local.mjs';
import {jsonResponse} from '../helpers/classroom-browser.mjs';
import {createPublishedAssignment, studioPath} from '../classroom-functional/support.mjs';

test('native Studio departure confirmation preserves the student composer when navigation is cancelled', {timeout: 120000}, async t => {
  const stateDir = mkdtempSync(join(tmpdir(), 'coverage-studio-departure-'));
  let app, browser;
  t.after(async () => {
    try {await browser?.close();}
    finally {try {await app?.close();} finally {rmSync(stateDir, {recursive: true, force: true});}}
  });
  app = await startLocalDevServer({port: 0, stateDir, autoLogin: false, timezone: 'UTC'});
  browser = await chromium.launch({headless: process.env.COVERAGE_HEADED !== '1'});
  const session = async account => {
    const context = await browser.newContext({baseURL: app.url, viewport: {width: 1440, height: 1000}});
    await context.request.get('/__dev/login?as=' + account + '&next=/classes');
    const page = await context.newPage(); page.setDefaultTimeout(15000);
    return {context, page};
  };
  const teacher = await session('teacher'), student = await session('student');
  const ids = await createPublishedAssignment(teacher);
  const invitation = await jsonResponse(teacher.context, '/api/classes-data/teacher/classes/' + ids.classId + '/invitation');
  await student.page.goto(invitation.path);
  await student.page.locator('#coupon').fill('123');
  await student.page.locator('#join').click();
  await student.page.getByText('You joined Functional ASL.', {exact: true}).waitFor();
  await student.page.goto(studioPath(ids, 'participating'));
  const studio = student.page.locator('#unit-discussion');
  await studio.getByRole('button', {name: '+ Add response', exact: true}).click();
  const editor = studio.locator('[contenteditable="true"]');
  const marker = 'Synthetic private draft must survive cancelled departure.';
  await editor.fill(marker);
  const prompt = student.page.waitForEvent('dialog');
  const navigation = student.page.reload().catch(() => null);
  const dialog = await prompt;
  assert.equal(dialog.type(), 'beforeunload');
  await dialog.dismiss(); await navigation;
  assert.equal(await editor.innerText(), marker, 'cancelling the native confirmation must keep the student text intact');
  const persisted = await student.page.evaluate(marker => Object.keys(localStorage)
    .filter(key => key.startsWith('clipresponse:studio-composer-draft:'))
    .some(key => JSON.parse(localStorage.getItem(key)).body.includes(marker)), marker);
  assert.equal(persisted, true, 'the production departure handler must persist the composer locally');
  await editor.fill('');
  student.page.once('dialog', next => next.accept());
  await student.page.goto('/classes');
  assert.equal(new URL(student.page.url()).pathname, '/classes');
});
