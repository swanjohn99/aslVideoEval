import {copyTemplate} from '../../scripts/offline-template.mjs';
import {acquire, bounded, cleanup} from '../../scripts/offline-lifecycle.mjs';
import {isHeadless, launchBrowser} from '../../scripts/browser-launch.cjs';
import {assertMediaModeAllowed, mediaBrowserLaunchConfig} from '../../scripts/browser-media-mode.mjs';
import {cp, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {startLocalDevServer} from '../../scripts/dev-local.mjs';
import {buildClassesOffline} from '../../scripts/classes-offline-build.mjs';

// Build the production offline service workers in an isolated directory; the
// local app otherwise deliberately serves only uncached source assets.
async function buildOfflineFixture(stateDir) {
  const root = join(stateDir, 'offline-assets');
  await cp(new URL('../../web/', import.meta.url), root, {recursive: true});
  await cp(new URL('../../shared/', import.meta.url), join(root, 'shared'), {recursive: true});
  await writeFile(join(root, 'runtime-config.js'), "export const mode = 'cloudflare';\nexport const mediaModulesReady = true;\n");
  await buildClassesOffline(root);
  return root;
}

export async function classroomBrowser(t, {offlineShells = false} = {}) {
  const stateDir = await mkdtemp(join(tmpdir(), 'classroom-browser-'));
  let app, browser;
  const contexts = new Set();
  t.after(() => cleanup([
    ['close contexts', () => Promise.all(Array.from(contexts, context => context.close()))],
    ['close Chromium', () => browser?.close(), 30000],
    ['close dev server', () => app?.close()],
    ['remove classroom state', () => rm(stateDir, {recursive:true, force:true, maxRetries:3})]
  ]));
  if (process.env.OFFLINE_EVENTS && process.env.OFFLINE_TEMPLATE) {
    await copyTemplate(process.env.OFFLINE_TEMPLATE, stateDir);
  }
  const offlineWorkerRoot = offlineShells
    ? await bounded('build offline assets', () => buildOfflineFixture(stateDir), 90000) : undefined;
  app = await acquire('start dev server', () =>
    startLocalDevServer({port: 0, stateDir, autoLogin: false, timezone: 'UTC', offlineWorkerRoot}), 60000);
  const mediaConfig = mediaBrowserLaunchConfig(process.env);
  if (mediaConfig.mode === 'camera') {
    assertMediaModeAllowed({
      mode: mediaConfig.mode,
      target: process.env.CLIPRESPONSE_BROWSER_TARGET || 'local',
      headless: isHeadless(process.env),
      env: process.env,
    });
  }
  const installed = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const executablePath = !existsSync(chromium.executablePath()) && process.platform === 'win32' && existsSync(installed)
    ? installed : undefined;
  const launchOptions = {
    ...(executablePath ? {executablePath} : {}),
    ...(mediaConfig.launchArgs.length ? {args: mediaConfig.launchArgs} : {}),
  };
  browser = await acquire('launch Chromium', () => launchBrowser(chromium, launchOptions), 45000);
  async function session(account, storageState) {
    const context = await acquire('create context', () => browser.newContext({
      baseURL: app.url,
      storageState,
      viewport: {width: 1440, height: 1000},
      ...(mediaConfig.contextPermissions.length ? {permissions: mediaConfig.contextPermissions} : {}),
    }));
    contexts.add(context);
    const page = await acquire('open page', () => context.newPage());
    page.setDefaultTimeout(15000);
    if (!storageState) await context.request.get('/__dev/login?as=' + account + '&next=/classes');
    return {context, page};
  }
  return {app, session};
}

// Mount the production writing component without the unrelated Studio shell.
// Class downloads, IndexedDB, response saves and feedback reads use real code
// and the local Worker's authenticated routes; no network responses are mocked.
export async function openWriting(page, classId) {
  await page.goto('/runtime-config.js');
  return page.evaluate(async classId => {
    const {decodeStudentClass} = await import('/classes-data/workspace-compression-worker.js');
    const {createStudentResponseStore} = await import('/classes-data/student-response-store.js');
    const {mountWrittenResponse} = await import('/written-response.js');
    const response = await fetch('/api/classes-data/student/classes/' + classId);
    if (!response.ok) throw Error('Class download failed: ' + response.status);
    const course = await decodeStudentClass(new Uint8Array(await response.arrayBuffer()));
    const assignment = course.units[0].items[0];
    const {user} = await (await fetch('/api/auth/status')).json();
    const store = createStudentResponseStore({accountId: user.id});
    document.body.replaceChildren();
    const root = document.createElement('main');
    document.body.append(root);
    await mountWrittenResponse(root, {
      assignment: {...assignment, class_id: classId, class_blobs: true}, accountId: user.id, studentResponseStore: store
    });
    return {assignmentId: assignment.id, studentId: user.id};
  }, classId);
}

export async function jsonResponse(context, path, options, expected = 200) {
  const response = await context.request.fetch(path, options);
  const body = await response.json();
  if (response.status() !== expected) throw Error(path + ': ' + response.status() + ' ' + JSON.stringify(body));
  return body;
}
