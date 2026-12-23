import {chromium} from 'playwright';
import {createInterface} from 'node:readline/promises';
import browserLaunch from '../../../scripts/browser-launch.cjs';
import {authenticateStaging, logoutStaging, origin, stagingSecret} from './staging-browser-auth.mjs';

const [selection, ...extra] = process.argv.slice(2);
if (extra.length || !['teacher', 'student', 'both'].includes(selection)) {
  throw new Error('Choose teacher, student, or both.');
}
const secret = stagingSecret();
const browser = await browserLaunch.launchBrowser(chromium, {}, {...process.env, HEADED: process.env.HEADED ?? '1'});
const contexts = [];
const terminal = createInterface({input: process.stdin, output: process.stdout});
try {
  for (const role of selection === 'both' ? ['teacher', 'student'] : [selection]) {
    const context = await browser.newContext({baseURL: origin, viewport: null});
    contexts.push(context);
    await authenticateStaging(context, role, secret);
    const page = await context.newPage();
    await page.goto('/classes');
    if (new URL(page.url()).origin !== origin || new URL(page.url()).pathname !== '/classes') {
      throw new Error(role + ' did not reach Classes.');
    }
    console.log(role + ' staging browser opened.');
  }
  const disconnected = new Promise(resolve => browser.once('disconnected', resolve));
  const stop = new Promise(resolve => terminal.once('SIGINT', resolve));
  await Promise.race([
    terminal.question('Press Enter to log out and close the browsers. '),
    disconnected,
    stop,
  ]);
} finally {
  terminal.close();
  await Promise.allSettled(contexts.map(logoutStaging));
  await browser.close();
}
