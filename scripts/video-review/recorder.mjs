import {createServer} from '../../slide-recorder/node_modules/vite/dist/node/index.js';
import {chromium} from 'playwright';
import {launchBrowser} from '../browser-launch.cjs';
import {initialize} from './recorder-input.mjs';
import {setTimeout as hold} from 'node:timers/promises';
import {join} from 'node:path';

export async function prepareRecorder(t) {
  const server = await createServer({root: 'slide-recorder', server: {port: 4173, strictPort: true}});
  await server.listen();
  t.after(() => server.close());
  const browser = await launchBrowser(chromium);
  t.after(() => browser.close());
  return {browser, url: 'http://127.0.0.1:4173/slide-recorder/', initialize};
}
export async function recorder(page, step, setup) {
  step('Synthetic inputs - review composition and dock separation', true);
  await page.getByRole('button', {name:'Start',exact:true}).click();
  const controls = page.getByRole('region', {name:'Recording controls'});
  const download = page.waitForEvent('download', {timeout:60000});
  await controls.getByRole('button', {name:'Record',exact:true}).click();
  await controls.getByRole('button', {name:'Pause',exact:true}).waitFor();
  await hold(2000);
  await controls.getByRole('button', {name:'Page only',exact:true}).click();
  step('Review transition to page only', true);
  await hold(2000);
  await controls.getByRole('button', {name:'Pause',exact:true}).click();
  await controls.getByRole('button', {name:'Resume',exact:true}).click();
  await hold(2000);
  await controls.getByRole('button', {name:'Stop',exact:true}).click();
  const exported = await download;
  if (await exported.failure()) throw Error('Recorder export failed');
  await exported.saveAs(join(setup.directory, 'recorder-export.mp4'));
  step('Open recorder-export.mp4 to review cropping and unwanted controls', true);
  await hold(1500);
}
