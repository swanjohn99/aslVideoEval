import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as hold} from 'node:timers/promises';
import {execFileSync} from 'node:child_process';
import browserLaunch from '../browser-launch.cjs';
import {chromium} from 'playwright';
import {authenticatePrototype, logoutPrototype, origin, resolvePrototypeLoginUrls}
  from '../../tests/classes-data/manual/prototype-browser-auth.mjs';
import {createStepRecorder, timeline, writeReviewIndex} from '../video-review/render.mjs';
import {exercise, openClasses, selectedChecks, verifyRelease} from './suites.mjs';

const env = process.env;
assert.equal(process.argv[2], 'prototype');
assert.equal(env.GITHUB_REF, 'refs/heads/main');
assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch');
assert.equal(env.GITHUB_ACTOR, env.GITHUB_REPOSITORY_OWNER);
const sha = env.PROTOTYPE_SHA;
const rows = selectedChecks(env.PROTOTYPE_SUITE || 'roles').map(file => ({file, status:'Pending'}));
await mkdir('test-results', {recursive:true});
const directory = await mkdtemp('test-results/review-prototype-');
const urls = resolvePrototypeLoginUrls();
const sessions = new Map();
const browser = await browserLaunch.launchBrowser(chromium);
let release;

async function session(role) {
  if (!sessions.has(role)) {
    // Never include the sign-in page or token in the recorded browser context.
    const context = await browser.newContext({baseURL:origin});
    try {
      const user = await authenticatePrototype(context, role, urls[role]);
      assert.equal(user.id, role === 'teacher' ? 'prototype-teacher' : 'prototype-student-1');
      sessions.set(role, {context, user, storageState:await context.storageState()});
    } catch (error) {
      await logoutPrototype(context).catch(() => {});
      await context.close();
      throw error;
    }
  }
  return sessions.get(role);
}

async function record(row) {
  const role = row.file === 'student' ? 'student' : 'teacher';
  const {user, storageState} = await session(role);
  const raw = await mkdtemp(join(tmpdir(), 'review-'));
  const viewport = {width:1440, height:1000};
  const context = await browser.newContext({baseURL:origin, storageState, viewport, recordVideo:{dir:raw, size:viewport}});
  const page = await context.newPage();
  const {events, elapsed, step} = createStepRecorder(row.file);
  const show = text => step(row.file + ' - ' + text, true);
  let pageError = false;
  page.on('pageerror', () => { pageError = true; });
  try {
    show('Open Classes and verify the ' + role + ' account and deployed revision');
    const current = await openClasses(page, role, user, sha);
    release ??= current;
    assert.equal(current, release);
    await exercise(row.file, page, show);
    assert.equal(await verifyRelease(page, sha), release);
    assert.equal(pageError, false);
    row.status = 'PASS';
  } catch (error) {
    row.status = 'FAIL at step ' + events.length + (error.name === 'TimeoutError' ? ' (timeout)' : '');
  } finally {
    show(row.status);
    await hold(1400);
    const length = elapsed();
    try {
      await context.close();
      // Preserve only raw capture and cue timings until the single final encode.
      const source = join(directory, row.file + '.webm');
      await page.video().saveAs(source);
      const seconds = execFileSync('ffprobe', ['-v','error','-show_entries','format=duration',
        '-of','default=nw=1:nk=1',source], {encoding:'utf8'});
      const duration = Math.round(Number(seconds) * 1000);
      assert.ok(duration > 0);
      const cues = timeline(events, length, duration);
      await writeFile(join(directory, row.file + '.srt'), cues.srt);
    } finally {
      await rm(raw, {recursive:true, force:true});
    }
  }
}

const index = () => writeReviewIndex(directory, {title:'# Prototype review',
  intro:'Prototype ' + sha + '\nRelease ' + (release || 'unverified'), columnLabel:'Check', rows});
try {
  await index();
  for (const row of rows) {
    try { await record(row); }
    catch { row.status = 'FAIL during setup or encoding'; }
    await index();
    if (row.status !== 'PASS') {
      process.exitCode = 1;
      if (env.CONTINUE_ON_FAILURE === 'false') break;
    }
  }
} finally {
  for (const {context} of sessions.values()) {
    try {
      await logoutPrototype(context);
      const response = await context.request.get('/api/auth/status');
      assert.ok(response.status() === 401 || (response.ok() && !(await response.json()).user));
    } catch {
      console.error('Could not verify prototype logout');
      process.exitCode = 1;
    }
  }
  await browser.close();
}
