import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as hold} from 'node:timers/promises';
import {formatStatus} from '../browser-test-output.mjs';
import {journeys, prepare} from './journeys.mjs';
import {createStepRecorder, publish, writeReviewIndex} from './render.mjs';

import {phaseFive, preparePhaseFive, roles} from './phase-five.mjs';
import {phaseSix,preparePhaseSix} from './phase-six.mjs';
import {recorder, prepareRecorder} from './recorder.mjs';
import {libraryImport, prepareLibraryImport} from './library-import.mjs';
const available = {...journeys, ...phaseFive, ...phaseSix, recorder, 'library-import': libraryImport};
const selected = process.argv[2] || 'all';
if (selected !== 'all' && !Object.hasOwn(available, selected)) throw Error('Unknown review journey');
await mkdir('test-results', {recursive: true});
const directory = await mkdtemp('test-results/review-');
console.log('Review output', directory);
const names = selected === 'all' ? Object.keys(available) : [selected];
const rows = names.map(name => ({
  name, file: name + ('-' + (roles[name] || (name === 'feedback' || name === 'recorder' || name === 'library-import' ? 'teacher' : 'student'))), status: 'Pending'
}));

const continueOnFailure = !['0', 'false'].includes(String(process.env.CONTINUE_ON_FAILURE ?? 'true').toLowerCase());

async function index() {
  await writeReviewIndex(directory, {
    title: '# Manual review required',
    intro: 'Open each MP4 with the matching SRT. Record a human verdict separately against this revision.',
    footer: ['', 'If present, also open recorder-export.mp4. It is the recorder output with synthetic inputs. The session video alone cannot verify that export.'],
    columnLabel: 'Journey and role',
    rows,
  });
}

async function record(row, setup, raw) {
  const viewport = setup.viewport || {width: 1440, height: 1000};
  const context = await setup.browser.newContext({storageState: setup.storageState, viewport,
    recordVideo: {dir: raw, size: viewport}});
  if (setup.initialize) await setup.initialize(context);
  const {events, elapsed, step} = createStepRecorder(row.file);
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  let unexpectedPage = false;
  context.on('page', () => {unexpectedPage = true;});
  try {
    step('START ' + row.file + ' · Open Studio');
    await page.goto(setup.url);
    await hold(1300);
    await available[row.name](page, step, {...setup, directory});
    if (unexpectedPage) throw Error('Unexpected page');
    row.status = 'PASS';
  } catch (error) {
    // Browser exceptions may contain private URLs. Only report a controlled category and step.
    row.status = 'FAIL · ' + (error.name === 'TimeoutError' ? 'Timeout' : 'Interaction failed') +
      ' at step ' + events.length;
  } finally {
    console.log(formatStatus(row.status.startsWith('FAIL') ? 'FAIL' : 'PASS', row.file, elapsed()));
    step(row.status + ' · ' + row.file + ' · ' + elapsed() + ' ms');
    await hold(1600);
    const length = elapsed();
    await context.close();
    row.media = await publish(await page.video().path(), directory, row.file, events, length);
  }
}

async function run(row) {
  const raw = await mkdtemp(join(tmpdir(), 'review-'));
  const cleanup = [];
  console.log(formatStatus('START', row.file));
  row.status = 'Setup failed';
  try {
    const test = {after: fn => cleanup.unshift(fn)};
    const setup = await (row.name === 'library-import' ? prepareLibraryImport(test) : Object.hasOwn(phaseSix,row.name) ? preparePhaseSix(test,row.name) : row.name === 'recorder' ? prepareRecorder(test) : Object.hasOwn(phaseFive, row.name) ? preparePhaseFive(test, row.name) : prepare(test, row.name));
    row.status = 'Capture failed';
    await record(row, setup, raw);
  } catch (error) {
    row.problem = row.status === 'Setup failed' ? 'Classroom setup' : 'Recording or encoding';
    console.error(row.file, row.problem, error.code || error.name, 'Review evidence incomplete');
  } finally {
    await rm(raw, {force: true, recursive: true});
    for (const close of cleanup) await close();
  }
  if (row.status === 'PASS' && !row.media?.intervals.length) row.status = 'Missing review evidence';
  if (row.status !== 'PASS') process.exitCode = 1;
}

await index();
for (const row of rows) {
  await run(row);
  await index();
  if (!continueOnFailure && row.status !== 'PASS') break;
}
