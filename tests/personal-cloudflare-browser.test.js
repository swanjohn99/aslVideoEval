import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {personalCloudflareFixture} from './helpers/personal-cloudflare.mjs';

test('Google is the only login action and cancellation offers another attempt', async () => {
  const app = await personalCloudflareFixture({bindings: {GOOGLE_CLIENT_ID: 'test.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'test-secret', APP_ORIGIN: 'https://personal.test'}});
  let browser;
  try {
    browser = await chromium.launch({headless: true, ...(process.env.ASL_TEST_BROWSER ? {executablePath: process.env.ASL_TEST_BROWSER} : {channel: 'chrome'})});
    const page = await browser.newPage(), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(app.origin + '/login');
    await page.locator('#google-sign-in:not([hidden])').waitFor();
    assert.equal(await page.getByRole('link', {name: 'Continue with Google'}).getAttribute('href'), '/api/auth/google/start');
    assert.equal(await page.locator('input[type=password], .turnstile, #signup-form').count(), 0);
    assert.equal(await page.getByRole('heading', {name: 'Video assignments and feedback for language courses'}).isVisible(), true);
    assert.equal(await page.getByRole('heading', {name: 'Your feedback library grows with you'}).isVisible(), true);
    assert.equal(await page.locator('.product-preview').isVisible(), true);
    assert.match(await page.locator('body').getAttribute('class'), /(?:^|\s)landing-mode(?:\s|$)/);
    await page.goto(app.origin + '/login?error=google_cancelled');
    await page.getByText('Sign-in was cancelled. You can try again.', {exact: true}).waitFor();
    assert.deepEqual(errors, []);
  } finally {await browser?.close(); await app.close();}
});

test('Review supports class-scoped and global participating video navigation', async () => {
  const app = await personalCloudflareFixture();
  let browser;
  try {
    const user = await app.account('review-user'), owner = await app.account('review-owner');
    const empty = await app.ok('/api/classes', {cookie: user.cookie, body: {name: 'Empty teaching class'}}, 201);
    const taught = await app.ok('/api/classes', {cookie: user.cookie, body: {name: 'Teaching class'}}, 201);
    const taughtUnit = await app.ok('/api/units', {cookie: user.cookie, body: {class_id: taught.id, title: 'Teaching unit'}}, 201);
    const taughtAssignment = await app.ok('/api/assignments', {cookie: user.cookie, body: {unit_id: taughtUnit.id, title: 'Teaching assignment'}}, 201);
    const enrolled = await app.ok('/api/classes', {cookie: owner.cookie, body: {name: 'Student class'}}, 201);
    const enrolledUnit = await app.ok('/api/units', {cookie: owner.cookie, body: {class_id: enrolled.id, title: 'Student unit'}}, 201);
    const enrolledAssignment = await app.ok('/api/assignments', {cookie: owner.cookie, body: {unit_id: enrolledUnit.id, title: 'Student assignment'}}, 201);
    const emptyAssignment = await app.ok('/api/assignments', {cookie: owner.cookie, body: {unit_id: enrolledUnit.id, title: 'ZZ Empty assignment'}}, 201);
    const recent = await app.ok('/api/classes', {cookie: owner.cookie, body: {name: 'Recent class'}}, 201);
    const recentUnit = await app.ok('/api/units', {cookie: owner.cookie, body: {class_id: recent.id, title: 'Recent unit'}}, 201);
    const recentAssignment = await app.ok('/api/assignments', {cookie: owner.cookie, body: {unit_id: recentUnit.id, title: 'Recent assignment'}}, 201);
    await app.ok(`/api/classes/${enrolled.id}/members`, {cookie: owner.cookie, body: {emails: [user.email]}}, 201);
    await app.ok(`/api/classes/${recent.id}/members`, {cookie: owner.cookie, body: {emails: [user.email]}}, 201);
    await app.upload(user, {kind: 'submission', assignment_id: enrolledAssignment.id, filename: 'mine.mp4'});
    await app.db.prepare('UPDATE submissions SET created_at=? WHERE assignment_id=?').bind(1000, enrolledAssignment.id).run();
    await app.upload(user, {kind: 'submission', assignment_id: recentAssignment.id, filename: 'recent.mp4'});
    await app.db.prepare('UPDATE submissions SET created_at=? WHERE assignment_id=?').bind(2000, recentAssignment.id).run();

    browser = await chromium.launch({headless: true, ...(process.env.ASL_TEST_BROWSER ? {executablePath: process.env.ASL_TEST_BROWSER} : {channel: 'chrome'})});
    const context = await browser.newContext();
    await context.addCookies([{name: 'still_session', value: user.cookie.split('=')[1], url: app.origin}]);
    const page = await context.newPage(), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(app.origin + '/studio');
    await page.locator('#video-path select[aria-label="Class"]').waitFor();
    await page.waitForURL(/view=teaching/);
    assert.match(page.url(), /view=teaching/, JSON.stringify({errors, saveState: await page.locator('#save-state').textContent(), toast: await page.locator('#toast').textContent()}));
    assert.equal(await page.locator('#classes-link').textContent(), 'Classes');
    assert.equal(await page.locator('#classes-link').getAttribute('href'), '/classes');
    const classPicker = page.locator('#video-path select[aria-label="Class"]');
    assert.deepEqual(await classPicker.locator('option').allTextContents(), [
      'Empty teaching class — Teacher', 'Teaching class — Teacher', 'Recent class — Student', 'Student class — Student',
    ]);

    await classPicker.selectOption(empty.id);
    await page.getByText('No units yet', {exact: true}).waitFor();
    await page.goto(`${app.origin}/studio?view=participating&class=${taught.id}&assignment=${taughtAssignment.id}`);
    await page.locator('#video-path select[aria-label="Class"]').waitFor();
    await page.waitForURL(new RegExp(`view=teaching.*class=${taught.id}.*assignment=${taughtAssignment.id}`));
    assert.equal(await page.locator('#classes-link').textContent(), 'Classes');
    await page.locator('#video-path select[aria-label="Class"]').selectOption(enrolled.id);
    await page.waitForURL(/view=participating/);
    await page.locator('#my-submissions:not([hidden])').click();
    await page.waitForURL(/\/studio\?view=participating$/);
    assert.equal(await page.locator('#my-submissions-dialog').count(), 0);
    await page.locator('#video-path select[aria-label="Class"]').waitFor({state: 'visible'});
    await page.locator('#video-list .video-list-card').first().waitFor();
    assert.equal(await page.locator('#video-list .video-list-card').count(), 2);
    assert.match(await page.locator('#video-list .video-list-card').first().textContent(), /Recent class.*Recent unit.*Recent assignment/s);
    assert.equal(await page.locator('#video-path select[aria-label="Class"]').inputValue(), recent.id);
    assert.equal(await page.locator('#video-path select[aria-label="Unit"]').inputValue(), recentUnit.id);
    assert.equal(await page.locator('#video-path select[aria-label="Assignment"]').inputValue(), recentAssignment.id);
    const initialOrder = await page.locator('#video-list .video-list-context').allTextContents();
    await page.locator('#video-list .video-list-card').nth(1).click();
    assert.equal(await page.locator('#video-list .video-list-card.selected').count(), 1);
    assert.equal(await page.locator('#video-path select[aria-label="Class"]').inputValue(), enrolled.id);
    assert.equal(await page.locator('#video-path select[aria-label="Assignment"]').inputValue(), enrolledAssignment.id);
    assert.deepEqual(await page.locator('#video-list .video-list-context').allTextContents(), initialOrder);
    assert.equal(await page.locator('#my-submissions').isVisible(), true);
    assert.equal(await page.locator('#classes-link').isVisible(), true);
    assert.equal(await page.locator('.stage-actions #my-submissions').count(), 1);
    assert.equal(await page.locator('.stage-actions #classes-link').count(), 1);

    // A second selection rerenders the breadcrumb. Header actions must remain
    // owned by the stage rather than being removed with the breadcrumb nodes.
    await page.locator('#video-list .video-list-card').first().click();
    assert.equal(await page.locator('.stage-actions #my-submissions').count(), 1);
    assert.equal(await page.locator('.stage-actions #classes-link').count(), 1);
    assert.equal(await page.locator('.stage-actions .preview-toggle').count(), 1);

    // Breadcrumb choices promote their assignment without filtering the list.
    await page.locator('#video-path select[aria-label="Class"]').selectOption(enrolled.id);
    assert.match(await page.locator('#video-list .video-list-context').first().textContent(), /Student class.*Student assignment/s);
    assert.equal(await page.locator('#video-list .video-list-card').count(), 2);
    await page.locator('#my-submissions').click();
    assert.match(await page.locator('#video-list .video-list-context').first().textContent(), /Recent class.*Recent assignment/s);
    assert.equal(new URL(page.url()).search, '?view=participating');

    // An empty breadcrumb target gets a first-position upload tile while the
    // existing player upload remains available and targets the same file input.
    await page.locator('#video-path select[aria-label="Class"]').selectOption(enrolled.id);
    await page.locator('#video-path select[aria-label="Assignment"]').selectOption(emptyAssignment.id);
    const emptyTile = page.locator('#video-list .empty-submission-card');
    await emptyTile.waitFor();
    assert.match(await emptyTile.textContent(), /No submission yet.*Empty assignment/s);
    assert.equal(await page.locator('#video-list .video-list-card').count(), 3);
    assert.equal(await page.locator('#student-upload').isEnabled(), true);
    await page.evaluate(() => {
      window.__studentFileClicks = 0;
      document.querySelector('#student-video-file').addEventListener('click', () => window.__studentFileClicks++);
    });
    await emptyTile.getByRole('button', {name: 'Upload'}).evaluate(button => button.click());
    await page.locator('#student-upload').evaluate(button => button.click());
    assert.equal(await page.evaluate(() => window.__studentFileClicks), 2);
    await app.upload(user, {kind: 'submission', assignment_id: emptyAssignment.id, filename: 'new.mp4'});
    await page.reload();
    await page.locator('#video-list .video-list-card').first().waitFor();
    assert.equal(await page.locator('#video-list .empty-submission-card').count(), 0);
    assert.match(await page.locator('#video-list .video-list-context').first().textContent(), /Student class.*Empty assignment/s);
    assert.equal(new URL(page.url()).search, '?view=participating');

    await page.setViewportSize({width: 760, height: 800});
    assert.equal(await page.locator('#video-list-panel').isVisible(), true);
    assert.equal(await page.locator('#video-path').isVisible(), true);

    await page.goto(app.origin + '/studio');
    await page.locator('#video-path select[aria-label="Class"]').waitFor();
    assert.match(page.url(), new RegExp(`view=participating.*class=${enrolled.id}`));
    assert.equal(await page.locator('#video-path select[aria-label="Class"]').inputValue(), enrolled.id);
    assert.deepEqual(errors, []);
  } finally {await browser?.close(); await app.close();}
});
