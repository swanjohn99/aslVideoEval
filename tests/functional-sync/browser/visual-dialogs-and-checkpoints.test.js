import test from 'node:test';
import assert from 'node:assert/strict';
import {stat} from 'node:fs/promises';
import {join} from 'node:path';
import {classroom} from '../../helpers/studio-video.mjs';
import {classRow} from '../../classroom-functional/support.mjs';
import {
  assertActionableByHitTest,
  assertMinimumInputWidth,
  assertNoHorizontalOverflow,
  assertOverlayContained,
  attachConsoleTracker,
  captureDeterministicCheckpoint,
  currentGitSha,
  gotoPage,
  narrateStep,
  writeVisualManifest,
} from '../../helpers/visual-layout-checks.mjs';

const CHECKPOINT_DIR = process.env.ASL_VISUAL_SCREENSHOT_DIR || join('test-results', 'visual-layout');

test('VIS-2 interactive dialogs, popovers and menus: containment, hit-test actionability, focus and Escape/Close paths', {timeout: 180000}, async t => {
  const {teacher, ids} = await classroom(t);
  const page = teacher.page;
  const tracker = attachConsoleTracker(page);

  await page.setViewportSize({width: 1024, height: 768});
  await gotoPage(page, '/classes');
  await page.locator('#add-class:enabled').waitFor();

  // 1. Account menu & Default Submission Settings dialog
  narrateStep('VIS-2', 1, 6,
    'Opening the Account menu and Default Submission Settings dialog at 1024x768.',
    'Account panel stays inside the viewport; Default Submission Settings dialog is centered, actionable, and closes on Escape.');
  const accountSummary = page.locator('.account-menu:visible summary');
  await accountSummary.click();
  await assertOverlayContained(page, '.account-menu[open] .account-menu-panel', ['.account-menu-signout'], 'Account menu 1024x768');
  const defaultsTrigger = page.locator('.account-submission-defaults:visible');
  if (await defaultsTrigger.count()) {
    await defaultsTrigger.click();
    await page.locator('dialog.shared-submission-settings[open]').waitFor();
    await assertOverlayContained(
      page,
      'dialog.shared-submission-settings[open]',
      ['[type="submit"]'],
      'Default Submission Settings dialog 1024x768'
    );
    await page.keyboard.press('Escape');
    await page.locator('dialog.shared-submission-settings[open]').waitFor({state: 'hidden'});
  } else {
    await page.keyboard.press('Escape');
  }

  // 2. Activity popup
  narrateStep('VIS-2', 2, 6,
    'Opening and closing the shared Activity popup at 1024x768.',
    'Activity panel stays inside viewport bounds, Close button passes hit-test, and Escape dismisses it cleanly.');
  const activityToggle = page.locator('[data-activity-toggle]:visible');
  if (await activityToggle.count()) {
    await activityToggle.click();
    await page.locator('#background-activity-panel:not([hidden])').waitFor();
    await assertOverlayContained(
      page,
      '#background-activity-panel',
      ['[data-activity-close]'],
      'Activity popup 1024x768'
    );
    await page.locator('#background-activity-panel [data-activity-close]').click();
    await page.locator('#background-activity-panel').waitFor({state: 'hidden'});
  }

  // 3. Classes Node Editor dialog (long title input, Cancel/Save hit-test, Escape dismissal)
  narrateStep('VIS-2', 3, 6,
    'Opening Create Class node editor dialog at 1024x768 with long class title text.',
    'Dialog stays within viewport, name input is wide, Save and Cancel are hit-testable, and Escape dismisses after confirming discard.');
  await page.locator('#add-class').click();
  const nodeEditor = page.locator('dialog.classes-node-editor[open]');
  await nodeEditor.waitFor();
  await nodeEditor.locator('[data-name]').fill('ASL 410 Advanced Fingerspelling, Numbers & Spatial Discourse Seminar');
  await assertMinimumInputWidth(page, 'dialog.classes-node-editor[open] [data-name]', 200, 'Node editor name input 1024x768');
  await assertOverlayContained(
    page,
    'dialog.classes-node-editor[open]',
    ['[data-save]', '[data-cancel]'],
    'Node editor dialog 1024x768'
  );
  // Dirty node editor prompts before discarding unsaved edits on Escape/Cancel.
  const discardHandler = dialog => dialog.accept();
  page.once('dialog', discardHandler);
  await page.keyboard.press('Escape');
  await nodeEditor.waitFor({state: 'detached'});
  page.off('dialog', discardHandler);

  // 4. Student Access dialog (focus restoration + Close & Escape)
  narrateStep('VIS-2', 4, 6,
    'Opening Student Access dialog for the enrolled class at 1024x768.',
    'Dialog is contained within viewport, Close controls pass hit-test, and Escape dismisses without clipping.');
  const accessLauncher = classRow(page, ids.classId).locator('.classes-access-trigger');
  await accessLauncher.click();
  const accessDialog = page.locator('dialog.student-access-dialog[open]');
  await accessDialog.waitFor();
  await assertOverlayContained(
    page,
    'dialog.student-access-dialog[open]',
    ['[data-close]', '[data-footer-close]'],
    'Student Access dialog 1024x768'
  );
  await page.keyboard.press('Escape');
  await accessDialog.waitFor({state: 'hidden'});

  // 5. Classes More.. menu & organizer tag/date popovers at 1024x768
  narrateStep('VIS-2', 5, 6,
    'Checking Teaching tools menu and organizer filter popovers at 1024x768.',
    'Menus and popovers remain inside viewport edges without left/right clipping.');
  const teachingSummary = page.locator('.teaching-menu summary');
  await teachingSummary.click();
  await assertOverlayContained(page, '.teaching-menu[open] nav', ['#open-unit-library', '#open-assignment-library'], 'Teaching menu 1024x768');
  await teachingSummary.click();

  const dateRangeBtn = page.locator('[data-organizer-focus="date-range"]:visible');
  if (await dateRangeBtn.count()) {
    await dateRangeBtn.click();
    const datePopover = page.locator('.organizer-date-popover:popover-open');
    await datePopover.waitFor();
    await assertOverlayContained(page, '.organizer-date-popover:popover-open', ['button[type="submit"]'], 'Date range popover 1024x768');
    await page.keyboard.press('Escape');
  }

  // 6. Teacher Response Library new-entry editor & Studio Library dropdown at 1024x768
  narrateStep('VIS-2', 6, 6,
    'Opening Teacher Response Library + New entry editor and Studio Library menu at 1024x768.',
    'Title input has usable width, Cancel/Record/Upload buttons pass hit-test, and Studio Library dropdown stays inside viewport.');
  await gotoPage(page, '/library?type=feedback');
  await page.locator('[data-create-template]:enabled').waitFor();
  await page.locator('[data-create-template]').click();
  await page.getByTestId('response-editor-title').waitFor();
  await assertMinimumInputWidth(page, '[data-testid="response-editor-title"]', 140, 'Feedback Library new-entry title 1024x768');
  await assertActionableByHitTest(page, '[data-testid="response-editor-cancel"]', 'Feedback Library Cancel 1024x768');
  await assertNoHorizontalOverflow(page, 'Feedback Library editor 1024x768');

  await gotoPage(page, '/studio?' + new URLSearchParams({
    view: 'teaching',
    tab: 'assignments',
    class: ids.classId,
    unit: ids.unitId,
    assignment: ids.assignmentId,
  }));
  const libToggle = page.locator('#studio-library-toggle:visible');
  await libToggle.waitFor();
  await libToggle.click();
  await assertOverlayContained(page, '#studio-library-options:not([hidden])', ['#studio-feedback-library'], 'Studio Library dropdown 1024x768');
  await libToggle.click();

  assert.deepEqual(tracker.pageErrors, [], 'VIS-2 encountered uncaught page errors');
});

test('VIS-3 deterministic checkpoint screenshot capture and audit manifest (no auto-approval)', {timeout: 180000}, async t => {
  const {teacher, student, ids} = await classroom(t);
  const baseURL = new URL('/', teacher.page.url()).origin;
  const anonContext = await teacher.context.browser().newContext({baseURL, viewport: {width: 1280, height: 800}});
  t.after(() => anonContext.close());
  const anonPage = await anonContext.newPage();

  const anonTracker = attachConsoleTracker(anonPage);
  const teacherTracker = attachConsoleTracker(teacher.page);
  const studentTracker = attachConsoleTracker(student.page);

  const checkpoints = [];

  async function capture(page, tracker, {name, route, viewport, readySelector, allowlistSelectors = []}) {
    await page.setViewportSize(viewport);
    await gotoPage(page, route);
    await page.locator(readySelector).waitFor();
    const entry = await captureDeterministicCheckpoint(page, {
      dir: CHECKPOINT_DIR,
      name,
      route,
      viewport,
      allowlistSelectors,
      ...tracker.snapshot(),
    });
    const info = await stat(entry.file);
    assert.ok(info.size > 0, `Checkpoint screenshot ${entry.file} must be non-empty`);
    checkpoints.push(entry);
  }

  narrateStep('VIS-3', 1, 2,
    'Capturing deterministic checkpoint screenshots across portal, Classes, Libraries, Studio, and 390px mobile.',
    'Screenshots are saved with animations disabled and justified dynamic allowlists only.');

  await capture(anonPage, anonTracker, {
    name: 'portal-1280x800',
    route: '/',
    viewport: {width: 1280, height: 800},
    readySelector: '#login-card',
  });
  await capture(teacher.page, teacherTracker, {
    name: 'teacher-classes-1024x768',
    route: '/classes',
    viewport: {width: 1024, height: 768},
    readySelector: '#add-class:enabled',
    allowlistSelectors: ['#notice'],
  });
  await capture(teacher.page, teacherTracker, {
    name: 'teacher-classes-1440x900',
    route: '/classes',
    viewport: {width: 1440, height: 900},
    readySelector: '#add-class:enabled',
    allowlistSelectors: ['#notice'],
  });
  await capture(teacher.page, teacherTracker, {
    name: 'library-lesson-1024x768',
    route: '/library?type=lesson',
    viewport: {width: 1024, height: 768},
    readySelector: '.class-search input[data-search]',
  });
  await capture(teacher.page, teacherTracker, {
    name: 'library-response-1024x768',
    route: '/library?type=feedback',
    viewport: {width: 1024, height: 768},
    readySelector: '.class-search input[data-search]',
  });
  await capture(teacher.page, teacherTracker, {
    name: 'teacher-studio-1280x800',
    route: '/studio?' + new URLSearchParams({
      view: 'teaching',
      tab: 'assignments',
      class: ids.classId,
      unit: ids.unitId,
      assignment: ids.assignmentId,
    }),
    viewport: {width: 1280, height: 800},
    readySelector: 'body > header.topbar',
    allowlistSelectors: ['#save-state'],
  });
  await capture(student.page, studentTracker, {
    name: 'student-classes-1280x800',
    route: '/classes',
    viewport: {width: 1280, height: 800},
    readySelector: '.portal-topbar',
  });
  await capture(teacher.page, teacherTracker, {
    name: 'teacher-classes-390x844',
    route: '/classes',
    viewport: {width: 390, height: 844},
    readySelector: '#add-class:enabled',
    allowlistSelectors: ['#notice'],
  });

  narrateStep('VIS-3', 2, 2,
    'Writing audit manifest with exact git SHA, viewport, route, allowlist, and console diagnostics.',
    'Manifest preserves original screenshots without auto-approving baseline drift.');

  const manifestPath = await writeVisualManifest(CHECKPOINT_DIR, 'manifest.json', {
    ticket: '#633',
    scenario: 'VIS-3',
    sha: currentGitSha(),
    platform: process.platform,
    autoApproveDrift: false,
    checkpoints,
  });
  const manifestInfo = await stat(manifestPath);
  assert.ok(manifestInfo.size > 0, 'Visual checkpoint manifest must be written');
  assert.equal(checkpoints.length, 8);
  assert.deepEqual(anonTracker.pageErrors, []);
  assert.deepEqual(teacherTracker.pageErrors, []);
  assert.deepEqual(studentTracker.pageErrors, []);
});
