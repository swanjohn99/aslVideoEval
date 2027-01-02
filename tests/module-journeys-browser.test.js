import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {chromium} from 'playwright';
import {launchBrowser} from '../scripts/browser-launch.cjs';

async function classesPage(t) {
  const browser = await launchBrowser(chromium, !existsSync(chromium.executablePath()) &&
    existsSync('/usr/bin/chromium') ? {executablePath:'/usr/bin/chromium'} : {});
  t.after(() => browser.close());
  const page = await browser.newPage({timezoneId:'Asia/Tokyo', locale:'en-US'});
  page.setDefaultTimeout(5000);
  const html = (await readFile('web/classes.html', 'utf8')).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  await page.route('**/*', async route => {
    const {origin, pathname} = new URL(route.request().url());
    if (origin !== 'https://classes.test') return route.abort();
    if (pathname === '/') return route.fulfill({contentType:'text/html', body:html});
    if (!/^\/(?:[\w-]+\/)*[\w.-]+\.(js|css)$/.test(pathname)) return route.abort();
    const path = pathname.startsWith('/shared/') ? pathname.slice(1) : 'web' + pathname;
    return existsSync(path) ? route.fulfill({path}) : route.abort();
  });
  await page.goto('https://classes.test/');
  return page;
}

test('student outline crosses opening, due and exclusive grace cutoff in a different browser zone', async t => {
  const page = await classesPage(t);
  const start = Date.parse('2025-03-08T05:00Z');
  const due = Date.parse('2025-03-09T05:00Z');
  const final = Date.parse('2025-03-10T04:00Z');
  await page.clock.install({time:start - 10000});
  await page.clock.pauseAt(start - 1);
  await page.evaluate(async ({start, due}) => {
    const {startStudentClasses} = await import('/classes-data/student-classes-view.js');
    const published = {publication_state:'published'};
    const item = {...published, type:'assignment', id:'a', title:'Practice', starts_at:start, ends_at:due, grace_days:1};
    const unit = {...published, title:'Unit', id:'u', items:[item]};
    const course = {...published, id:'c', title:'Signing', timezone:'America/New_York', units:[unit]};
    const store = data => ({hydrate:async () => data, sync:async () => data, close(){}, flush(){}});
    await startStudentClasses({accountId:'learner', studioStore:store({courses:[course]}),
      preferencesStore:store({preferences:{}}), onError:message => {if (message) throw Error(message);}});
    const {projectStudentStudioData} = await import('/classes-data/student-studio-projection.js');
    const {mountWrittenResponse} = await import('/written-response.js');
    const root = document.createElement('section');
    document.body.prepend(root);
    let server = null;
    window.openAssignment = async () => {
      const [assignment] = projectStudentStudioData([course], [], Date.now()).assignments;
      root.replaceChildren();
      await mountWrittenResponse(root, {assignment, accountId:'learner', studentResponseStore:{
        getResponse:async () => ({server}), markStarted:async () => {},
        async submitWritten({text}){
          const now = Date.now();
          server = {
            student_revision: 1,
            submitted_data: {
              schemaVersion: 2,
              comments: [{
                id: 'written-1',
                owner: {scope: 'class', classId: 'c', itemId: 'a', studentId: 'learner'},
                authorId: 'learner',
                authorRole: 'student',
                purpose: 'writtenSubmission',
                status: 'published',
                content: {richText: [{type: 'p', children: [{type: 'text', text}]}], videos: []},
                parentId: null,
                videoInstanceId: null,
                timestampMs: null,
                createdAt: now,
                updatedAt: now
              }]
            }
          };
          return server;
        }
      }});
    };
    const {createScheduleSection} = await import('/classes-data/views/schedule-section.js');
    const editor = createScheduleSection('assignment', item, course, {unit});
    document.body.append(editor.assignmentDeadline.element);
  }, {start, due});
  const label = page.locator('.classes-student-status');
  await page.locator('button.classes-student-title').first().click();
  await page.locator('button.classes-student-title').filter({hasText:'Unit'}).click();
  assert.match(await page.locator('.classes-student-content-row').innerText(), /Mar 8, 2025 \(due\)/);
  assert.match(await page.locator('[data-cutoff]').innerText(), /Mar 9, 2025/);
  for (const [instant, expected] of [[start-1,'Upcoming'],[start,'Open'],[due,'Late'],[final-1,'Late'],[final,'Closed'],[final+1,'Closed']]) {
    const delta = instant - await page.evaluate(() => Date.now());
    if (delta) await page.clock.fastForward(delta);
    assert.equal(await label.innerText(), expected);
    await page.evaluate(() => window.openAssignment());
    const submit = page.locator('[data-written-submit="true"]');
    assert.equal(await submit.isEnabled(), instant >= start && instant < final);
    if (instant === start) {
      await submit.locator('..').locator('textarea').fill('Accepted answer');
      await submit.click();
      await page.getByText('Written response submitted.', {exact:true}).waitFor();
    }
    if (instant >= final) {
      assert.equal(await page.getByLabel('Written response', {exact:true}).isEditable(), false);
      assert.equal(await page.getByText('Accepted answer', {exact:true}).isVisible(), true);
    }
  }
});

async function teach(page) {
  await page.evaluate(async () => {
    const {createClassOrganizer} = await import('/class-organizer-ui.js');
    const {browserSortHeader} = await import('/class-browser.js');
    const {createClassStore, teacherClassNamespace} = await import('/classes-data/workspace-store.js');
    const store = createClassStore(teacherClassNamespace({accountId:'teacher'}));
    const courses = ['Zeta','Beta','Alpha'].map((name, i) => ({
      id:String(i), name, publication_state:i === 1 ? 'draft' : 'published'
    }));
    const host = document.createElement('section');
    const results = document.createElement('ol');
    const header = document.createElement('div');
    const notice = document.createElement('output');
    document.body.prepend(host, header, results, notice);
    const render = () => {
      results.replaceChildren(...organizer.classes().map(course => {
        const row = document.createElement('li');
        row.textContent = course.name;
        return row;
      }));
      header.replaceChildren(browserSortHeader(organizer, 'classes'));
    };
    let temporary = null;
    const organizer = createClassOrganizer({
      host, onChange:render, onError:message => {notice.textContent = message;},
      beforeChange:() => !window.cancelChange,
      operations:{
        async getOrganization(){
          const meta = (await store.hydrate()).meta;
          const selection = organizer.view === 'teaching' ? meta.organizer_preferences.teaching : temporary;
          return {labels:[], memberships:[], favorites:[], selection};
        },
        async saveSelection(value){
          if (organizer.view === 'participating') {temporary = value; return;}
          if (window.rejectSave) throw Error('Storage unavailable');
          if (window.holdSave) await new Promise(resolve => {window.resumeSave = resolve;});
          await store.setOrganizerPreferences('teaching', value);
        }
      }
    });
    window.switchRole = async role => {
      await organizer.load('teacher', role, role === 'teaching' ? courses : courses.filter(c => c.publication_state === 'published'));
      render();
    };
    window.saved = async () => (await store.hydrate()).meta.organizer_preferences.teaching;
    await window.switchRole('teaching');
  });
}

test('keyboard filters survive retry, queued sorts, IndexedDB reload and role changes', async t => {
  const page = await classesPage(t);
  await teach(page);
  const draft = page.locator('[data-organizer-focus="draft"]');
  const sort = page.locator('[data-sort="name"]');
  const names = () => page.locator('ol > li:visible').allTextContents();
  await page.evaluate(() => {window.cancelChange = true;});
  await draft.focus();
  await page.keyboard.press('Space');
  assert.equal(await draft.getAttribute('aria-pressed'), 'true');
  assert.equal(await page.evaluate(() => window.saved()), undefined);
  await page.evaluate(() => {window.cancelChange = false; window.rejectSave = true;});
  await page.keyboard.press('Enter');
  const retry = page.locator('[data-retry-sync]');
  await retry.waitFor();
  assert.equal(await draft.evaluate(button => button === document.activeElement), true);
  assert.deepEqual(await names(), ['Zeta','Alpha']);
  await page.evaluate(() => {window.rejectSave = false; window.holdSave = true;});
  await retry.click();
  await page.waitForFunction(() => Boolean(window.resumeSave));
  await sort.click();
  await page.evaluate(() => {window.holdSave = false; window.resumeSave();});
  await page.waitForFunction(async () => (await window.saved())?.sort.classes.key === 'name');
  await retry.waitFor({state:'detached'});
  await page.reload();
  await teach(page);
  assert.deepEqual(await names(), ['Alpha','Zeta']);
  assert.equal(await draft.getAttribute('aria-pressed'), 'false');
  await page.evaluate(() => window.switchRole('participating'));
  assert.equal(await draft.count(), 0);
  assert.deepEqual(await names(), ['Zeta','Alpha']);
  await sort.click();
  assert.deepEqual(await names(), ['Alpha','Zeta']);
  await page.evaluate(() => window.switchRole('teaching'));
  assert.deepEqual(await names(), ['Alpha','Zeta']);
  assert.equal(await draft.getAttribute('aria-pressed'), 'false');
  await page.reload();
  await teach(page);
  await page.evaluate(() => window.switchRole('participating'));
  assert.deepEqual(await names(), ['Zeta','Alpha']);
});
