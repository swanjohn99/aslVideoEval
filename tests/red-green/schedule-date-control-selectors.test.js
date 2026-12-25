import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {launchBrowser} from '../../scripts/browser-launch.cjs';

const classesHtml = new URL('../../web/classes.html', import.meta.url);
const message = 'RED-GREEN: schedule controls must mount with renamed accessible labels';

async function fixture(t) {
  const browser = await launchBrowser(chromium);
  t.after(() => browser.close());
  const templates = [...(await readFile(classesHtml, 'utf8')).matchAll(
    /<template id="(?:schedule-calendar|organizer)-[^"]+"[\s\S]*?<\/template>/g
  )].map(([template]) => template).join('');
  const page = await browser.newPage({locale: 'en-US'});
  page.setDefaultTimeout(4000);
  await page.route('http://schedule.test/**', async route => {
    const {pathname} = new URL(route.request().url());
    if (pathname === '/') {
      await route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><main>
          <section id="schedule">
            <label>Start <input type="date" value="2026-05-12"></label>
            <label>End <input type="date"></label>
          </section>
          <section id="organizer"></section>
        </main>${templates}`
      });
      return;
    }
    if (!/^\/(?:web|shared)\/.*\.js$/.test(pathname)) {
      await route.abort();
      return;
    }
    await route.fulfill({
      contentType: 'text/javascript',
      body: await readFile(new URL('../..' + pathname, import.meta.url))
    });
  });
  await page.goto('http://schedule.test/');
  return page;
}

async function mountCalendar(page, mutate) {
  await page.evaluate(async mutate => {
    const {mountScheduleCalendar} = await import('/web/schedule-calendar.js');
    const template = document.getElementById('schedule-calendar-template');
    if (mutate) {
      const header = template.content.querySelector('.schedule-calendar-header');
      const [previous, next] = header.querySelectorAll('button');
      for (const [button, label, glyph] of [[previous, 'Move back', '−'], [next, 'Move forward', '+']]) {
        button.setAttribute('aria-label', label);
        button.textContent = glyph;
        const wrapper = document.createElement('span');
        button.replaceWith(wrapper);
        wrapper.append(button);
      }
    }
    const group = document.getElementById('schedule');
    const [start, endInput] = group.querySelectorAll('input');
    const constraints = {
      allowed: () => true,
      inherited: () => null,
      limits: () => ({}),
      markers: []
    };
    mountScheduleCalendar({
      period: {
        group, endInput, clearStart: document.createElement('button'),
        clearEnd: document.createElement('button'), duration: document.createElement('input'),
        maximumWeeks: () => 4, setWeekMarks() {}
      },
      start,
      getConstraints: () => constraints,
      getTimezone: () => 'UTC',
      getValue(side, date) {
        const value = date ?? (side === 'start' ? start : endInput).value;
        return value ? Date.parse(value + 'T12:00:00Z') : null;
      }
    });
  }, mutate);
}

async function mountOrganizer(page, mutate) {
  try {
    await page.evaluate(async mutate => {
      const {createClassOrganizer} = await import('/web/class-organizer-ui.js');
      if (mutate) {
        const template = document.getElementById('organizer-date-toolbar-template');
        const [from, to] = template.content.querySelectorAll('input[type="date"]');
        from.setAttribute('aria-label', 'Beginning of period');
        to.setAttribute('aria-label', 'End of period');
      }
      window.savedRanges = [];
      const organizer = createClassOrganizer({
        host: document.getElementById('organizer'),
        operations: {
          getOrganization: async () => ({labels: [], memberships: [], selection: {statuses: ['inactive']}}),
          saveSelection: async ({range, from, to}) => window.savedRanges.push({range, from, to})
        },
        onChange() {},
        onError(error) { throw Error(error); }
      });
      await organizer.load('teacher', 'teaching', []);
    }, mutate);
  } catch (error) {
    assert.fail(message + '\n' + error.message);
  }
}

test('Calendar navigation and organizer date validation use stable controls', {timeout: 30000}, async t => {
  const page = await fixture(t);
  const calendar = page.locator('.schedule-calendar');
  const trigger = page.locator('#schedule .schedule-calendar-trigger').first();
  const range = page.locator('[data-organizer-focus="date-range"]');

  await mountCalendar(page, false);
  await mountOrganizer(page, false);
  await trigger.click();
  await calendar.getByRole('button', {name: 'Previous month', exact: true}).waitFor({state: 'visible'});
  await calendar.getByRole('button', {name: 'Next month', exact: true}).waitFor({state: 'visible'});
  await range.click();
  await page.getByLabel('From', {exact: true}).waitFor({state: 'visible'});
  await page.getByLabel('To', {exact: true}).waitFor({state: 'visible'});

  await page.reload();
  await mountCalendar(page, true);
  await mountOrganizer(page, true);
  const calendarErrors = [];
  page.on('pageerror', error => calendarErrors.push(error.message));
  await trigger.click();
  assert.deepEqual(calendarErrors, [], message);
  const previous = calendar.locator('[data-calendar-month="previous"]');
  const next = calendar.locator('[data-calendar-month="next"]');
  const month = calendar.locator('.schedule-calendar-header strong');
  assert.equal(await month.textContent(), 'May 2026');
  await next.click();
  assert.equal(await month.textContent(), 'June 2026');
  assert.equal(await next.evaluate(node => node === document.activeElement), true);
  await previous.click();
  assert.equal(await month.textContent(), 'May 2026');
  assert.equal(await previous.evaluate(node => node === document.activeElement), true);
  await previous.press('Escape');
  await calendar.waitFor({state: 'hidden'});
  assert.equal(await trigger.evaluate(node => node === document.activeElement), true);

  await range.click();
  const form = page.locator('.organizer-date-popover form');
  const from = form.locator('[name="from"]');
  const to = form.locator('[name="to"]');
  const apply = form.locator('[type="submit"]');
  assert.equal(await from.evaluate(node => node === document.activeElement), true);
  assert.equal(await apply.isDisabled(), true);
  await from.fill('2026-05-20');
  await to.fill('2026-05-10');
  assert.equal(await form.getByRole('status').textContent(), 'End date must be on or after start date.');
  assert.equal(await apply.isDisabled(), true);
  assert.deepEqual(await page.evaluate(() => window.savedRanges), []);
  await to.fill('2026-05-31');
  assert.equal(await apply.isEnabled(), true);
  await apply.click();
  await form.waitFor({state: 'hidden'});
  assert.deepEqual(await page.evaluate(() => window.savedRanges), [
    {range: 'custom', from: '2026-05-20', to: '2026-05-31'}
  ]);
});
