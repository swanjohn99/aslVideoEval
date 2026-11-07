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
    assert.equal(await page.locator('body').getAttribute('class'), 'landing-mode');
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
    await app.ok(`/api/classes/${enrolled.id}/members`, {cookie: owner.cookie, body: {emails: [user.email]}}, 201);
    await app.upload(user, {kind: 'submission', assignment_id: enrolledAssignment.id, filename: 'mine.mp4'});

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
      'Empty teaching class — Teacher', 'Teaching class — Teacher', 'Student class — Student',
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
    assert.equal(await page.locator('#video-path').isHidden(), true);
    await page.locator('#video-list .video-list-card').first().waitFor();
    assert.equal(await page.locator('#video-list .video-list-card').count(), 1);
    assert.match(await page.locator('#video-list').textContent(), /Student class.*Student unit.*Student assignment/s);
    await page.locator('#video-list .video-list-card').click();
    assert.equal(await page.locator('#video-list .video-list-card.selected').count(), 1);
    assert.equal(await page.locator('#video-path').isHidden(), true);
    assert.equal(await page.locator('#my-submissions').isVisible(), true);
    assert.equal(await page.locator('#classes-link').isVisible(), true);
    assert.equal(await page.locator('.stage-actions #my-submissions').count(), 1);
    assert.equal(await page.locator('.stage-actions #classes-link').count(), 1);

    // A second selection rerenders the breadcrumb. Header actions must remain
    // owned by the stage rather than being removed with the breadcrumb nodes.
    await page.locator('#video-list .video-list-card').click();
    assert.equal(await page.locator('.stage-actions #my-submissions').count(), 1);
    assert.equal(await page.locator('.stage-actions #classes-link').count(), 1);
    assert.equal(await page.locator('.stage-actions .preview-toggle').count(), 1);

    await page.goto(app.origin + '/studio');
    await page.locator('#video-path select[aria-label="Class"]').waitFor();
    assert.match(page.url(), new RegExp(`view=participating.*class=${enrolled.id}`));
    assert.equal(await page.locator('#video-path select[aria-label="Class"]').inputValue(), enrolled.id);
    assert.deepEqual(errors, []);
  } finally {await browser?.close(); await app.close();}
});
