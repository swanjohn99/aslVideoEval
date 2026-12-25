import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as hold} from 'node:timers/promises';
import {chromium} from 'playwright';
import browserLaunch from '../browser-launch.cjs';
import {formatStatus} from '../browser-test-output.mjs';
import {createStepRecorder, publish, writeReviewIndex} from './render.mjs';
import {
  authenticateStaging,
  logoutStaging,
  origin as stagingOrigin,
  stagingSecret,
} from '../../tests/classes-data/manual/staging-browser-auth.mjs';
import {
  authenticatePrototype,
  logoutPrototype,
  origin as prototypeOrigin,
  redactPrototypeSecrets,
  resolvePrototypeLoginUrls,
} from '../../tests/classes-data/manual/prototype-browser-auth.mjs';
import {
  authenticateLocalDev,
  logoutLocalDev,
  resolveLocalDevOrigin,
} from '../../tests/classes-data/manual/local-dev-browser-auth.mjs';

const {launchBrowser} = browserLaunch;

const target = process.argv[2];
if (!['staging', 'prototype', 'local-dev'].includes(target)) {
  throw new Error('Expected live review target "staging", "prototype", or "local-dev", got: ' + String(target));
}
const continueOnFailure = !['0', 'false'].includes(String(process.env.CONTINUE_ON_FAILURE ?? 'true').toLowerCase());

await mkdir('test-results', {recursive: true});
const directory = await mkdtemp('test-results/review-' + target + '-');
console.log('Live review output', directory);

const rows = [
  {role: 'teacher', view: 'teaching', file: target + '-teacher', status: 'Pending'},
  {role: 'student', view: 'participating', file: target + '-student', status: 'Pending'},
];

const baseURL = target === 'staging' ? stagingOrigin : target === 'prototype' ? prototypeOrigin : resolveLocalDevOrigin();
const secret = target === 'staging' ? stagingSecret() : null;
const loginUrls = target === 'prototype' ? resolvePrototypeLoginUrls() : null;

async function writeIndex() {
  const refSummary = target === 'local-dev' && (process.env.CODE_BRANCH || process.env.TEST_BRANCH)
    ? ' Code ref: `' + (process.env.CODE_BRANCH || 'local') + '` (`' + (process.env.CODE_BRANCH_SHA || 'working-tree')
      + '`), Test ref: `' + (process.env.TEST_BRANCH || 'local') + '` (`' + (process.env.TEST_BRANCH_SHA || 'working-tree') + '`).'
    : '';
  const targetLabel = target === 'local-dev' ? 'local dev server (`' + baseURL + '`)' : 'deployed `' + target + '` target';
  await writeReviewIndex(directory, {
    title: '# Manual review required (' + target + ')',
    intro: 'Non-destructive role verification recorded against the ' + targetLabel + '.' + refSummary + ' Open each MP4 with its matching SRT.',
    columnLabel: 'Role',
    rows,
  });
}

async function authenticateRole(context, role) {
  if (target === 'staging') return authenticateStaging(context, role, secret);
  if (target === 'prototype') return authenticatePrototype(context, role, loginUrls[role]);
  return authenticateLocalDev(context, role, baseURL);
}

async function logoutRole(context) {
  if (target === 'staging') return logoutStaging(context);
  if (target === 'prototype') return logoutPrototype(context);
  return logoutLocalDev(context, baseURL);
}

const browser = await launchBrowser(chromium);

async function runRole(row) {
  const raw = await mkdtemp(join(tmpdir(), 'review-' + target + '-'));
  const viewport = {width: 1440, height: 1000};
  const context = await browser.newContext({baseURL, viewport, recordVideo: {dir: raw, size: viewport}});
  const {events, elapsed, step} = createStepRecorder(row.file);
  let page;
  console.log(formatStatus('START', row.file));
  try {
    step('START ' + row.file + ' · Authenticate ' + row.role);
    const user = await authenticateRole(context, row.role);
    page = await context.newPage();
    page.setDefaultTimeout(20000);
    const pageErrors = [];
    page.on('pageerror', error => {
      pageErrors.push(target === 'prototype' ? redactPrototypeSecrets(error) : error.message);
    });

    step('Open Classes workspace', true);
    const revisionsPath = '/api/classes-data/' + row.role + '/classes/revisions';
    const [revisionsResponse] = await Promise.all([
      page.waitForResponse(r => new URL(r.url()).pathname === revisionsPath),
      page.goto('/classes'),
    ]);
    assert.equal(revisionsResponse.status(), 200, row.role + ' class sync failed');
    assert.equal(await page.locator('meta[name="classes-account"]').getAttribute('content'), user.id);

    const createBtn = page.locator('#add-class');
    if (row.role === 'student') {
      await page.locator('#classes-header-controls h1').waitFor();
      assert.equal(await createBtn.isVisible(), false, 'Student must not see teacher Create class button');
    } else {
      await page.locator('#add-class:enabled').waitFor();
    }
    await hold(1200);

    step('Verify account status and role isolation', true);
    const statusRes = await context.request.get('/api/classes-data/status');
    assert.equal(statusRes.status(), 200);
    const statusData = await statusRes.json();
    assert.equal(statusData.account_id, user.id);
    assert.equal(statusData.user.studio_view, row.view);
    assert.deepEqual(pageErrors, [], 'Unexpected page errors');
    await hold(1000);

    row.status = 'PASS';
  } catch (error) {
    row.status = 'FAIL · ' + (error.name === 'TimeoutError' ? 'Timeout' : 'Verification failed') + ' at step ' + events.length;
    row.problem = target === 'prototype' ? redactPrototypeSecrets(error) : (error.message || error.name);
    process.exitCode = 1;
  } finally {
    console.log(formatStatus(row.status.startsWith('FAIL') ? 'FAIL' : 'PASS', row.file, elapsed()));
    step(row.status + ' · ' + row.file + ' · ' + elapsed() + ' ms');
    await hold(1200);
    const length = elapsed();
    await logoutRole(context).catch(() => {});
    await context.close();
    if (page) {
      try {
        row.media = await publish(await page.video().path(), directory, row.file, events, length);
      } catch (encodeError) {
        row.problem = 'Encoding failed: ' + encodeError.message;
        process.exitCode = 1;
      }
    }
    await rm(raw, {force: true, recursive: true});
  }
}

try {
  await writeIndex();
  for (const row of rows) {
    await runRole(row);
    await writeIndex();
    if (!continueOnFailure && row.status !== 'PASS') break;
  }
} finally {
  await browser.close();
}
