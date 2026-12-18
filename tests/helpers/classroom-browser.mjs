import {launchBrowser} from '../../scripts/browser-launch.cjs';
import {mkdtemp, rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {startLocalDevServer} from '../../scripts/dev-local.mjs';

export async function classroomBrowser(t) {
  const stateDir = await mkdtemp(join(tmpdir(), 'classroom-browser-'));
  let app, browser;
  const contexts = new Set();
  t.after(async () => {
    for (const context of contexts) await context.close();
    await browser?.close();
    await app?.close();
    await rm(stateDir, {recursive: true, force: true});
  });
  app = await startLocalDevServer({port: 0, stateDir, autoLogin: false, timezone: 'UTC'});
  const installed = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const executablePath = !existsSync(chromium.executablePath()) && process.platform === 'win32' && existsSync(installed)
    ? installed : undefined;
  browser = await launchBrowser(chromium, executablePath ? {executablePath} : {});
  async function session(account, storageState) {
    const context = await browser.newContext({baseURL: app.url, storageState, viewport: {width: 1440, height: 1000}});
    contexts.add(context);
    const page = await context.newPage();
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
