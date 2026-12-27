import test from 'node:test';
import assert from 'node:assert/strict';
import {classroomBrowser} from '../../helpers/classroom-browser.mjs';
import {classroom} from '../../helpers/studio-video.mjs';
import {addClassChild, classRow, contentRow, createClassContent} from '../../classroom-functional/support.mjs';
import {
  DESKTOP_VIEWPORTS,
  MOBILE_VIEWPORT,
  ZOOM_200_VIEWPORT,
  assertActionableByHitTest,
  assertControlsWithinViewport,
  assertMinimumInputWidth,
  assertNoHorizontalOverflow,
  assertNoPairwiseOverlap,
  assertOverlayContained,
  attachConsoleTracker,
  gotoPage,
  narrateStep,
} from '../../helpers/visual-layout-checks.mjs';

const LONG_CLASS_TITLE = 'ASL 302 Advanced Expressive Narrative & Discourse Analysis — Fall Cohort';
const LONG_UNIT_TITLE = 'Unit 4: Classifier Predicates, Spatial Referencing & Perspective Shifts';
const LONG_ASSIGNMENT_TITLE = 'Signed Narrative Evaluation with Multi-Character Role Shifting and Feedback';

test('VIS-1 negative controls: geometry checks catch #626-class defects without false positives on intended scrolling or overlays', {timeout: 120000}, async t => {
  const {session} = await classroomBrowser(t);
  const {page} = await session('teacher');
  await page.setViewportSize({width: 1024, height: 768});
  await page.goto('/runtime-config.js');

  narrateStep('VIS-1 negative', 1, 2,
    'Loading seeded negative fixtures for breadcrumb overlap, crushed search input, clipped menu, horizontal overflow, and obscured action.',
    'Every seeded #626-class defect must be rejected by its corresponding geometry assertion.');

  await page.setContent(`
    <style>
      body { margin: 0; font-family: system-ui, sans-serif; }
      #neg-header { position: relative; height: 48px; width: 1024px; }
      #neg-breadcrumb { position: absolute; left: 100px; top: 8px; width: 520px; height: 32px; }
      #neg-actions { position: absolute; left: 560px; top: 8px; width: 220px; height: 32px; }
      #neg-search { width: 26px; height: 32px; box-sizing: border-box; }
      #neg-clipped-menu { position: fixed; left: -40px; top: 80px; width: 180px; height: 120px; background: #fff; }
      #neg-target { position: fixed; left: 300px; top: 200px; width: 120px; height: 36px; }
      #neg-blocker { position: fixed; left: 295px; top: 195px; width: 140px; height: 46px; z-index: 5; background: rgba(0,0,0,0.4); }
      #neg-overflow { width: 1280px; height: 24px; }
    </style>
    <div id="neg-header"><div id="neg-breadcrumb">Long Breadcrumb</div><div id="neg-actions">Actions</div></div>
    <input id="neg-search" type="search">
    <div id="neg-clipped-menu"><button id="neg-menu-btn" type="button">Action</button></div>
    <button id="neg-target" type="button">Primary Save</button>
    <div id="neg-blocker"></div>
    <div id="neg-overflow">Overflowing element</div>
  `);

  await assert.rejects(
    () => assertNoPairwiseOverlap(page, [['#neg-breadcrumb', '#neg-actions']], 'seeded breadcrumb collision'),
    /overlapping controls detected/
  );
  await assert.rejects(
    () => assertMinimumInputWidth(page, '#neg-search', 120, 'seeded crushed search'),
    /unusably narrow/
  );
  await assert.rejects(
    () => assertOverlayContained(page, '#neg-clipped-menu', ['#neg-menu-btn'], 'seeded clipped menu'),
    /clipped horizontally/
  );
  await assert.rejects(
    () => assertNoHorizontalOverflow(page, 'seeded document overflow'),
    /horizontal overflow detected/
  );
  await assert.rejects(
    () => assertActionableByHitTest(page, '#neg-target', 'seeded obscured button'),
    /obscured at center/
  );

  narrateStep('VIS-1 negative', 2, 2,
    'Loading clean fixture with intentional horizontal scroll container, wrapped text, and centered modal overlay.',
    'Intended scrolling, wrapping, and modal overlays must pass without false positives.');

  await page.setContent(`
    <style>
      body { margin: 0; font-family: system-ui, sans-serif; }
      .toolbar { display: flex; gap: 12px; padding: 8px 16px; align-items: center; }
      #clean-search { flex: 1 1 240px; min-width: 180px; height: 36px; }
      .scroll-box { width: 100%; overflow-x: auto; box-sizing: border-box; }
      .scroll-inner { width: 1600px; height: 40px; }
      #clean-modal { position: fixed; left: 312px; top: 180px; width: 400px; padding: 16px; background: #fff; border: 1px solid #cbd5e1; }
      #clean-modal button { min-width: 80px; min-height: 36px; }
    </style>
    <header class="toolbar">
      <div id="clean-title">Classes</div>
      <input id="clean-search" type="search" placeholder="Search classes">
      <button id="clean-create" type="button" style="min-height:36px">Create class</button>
    </header>
    <div class="scroll-box"><div class="scroll-inner">Intentionally scrollable wide timeline</div></div>
    <div id="clean-modal" role="dialog">
      <p>Long wrapped instructional heading text that wraps onto multiple lines inside a bounded modal container.</p>
      <button id="clean-modal-close" type="button">Close</button>
    </div>
  `);

  await assertNoHorizontalOverflow(page, 'intentional scroll-box fixture');
  await assertMinimumInputWidth(page, '#clean-search', 140, 'clean search input');
  await assertNoPairwiseOverlap(page, [['#clean-title', '#clean-search'], ['#clean-search', '#clean-create']], 'clean toolbar');
  await assertOverlayContained(page, '#clean-modal', ['#clean-modal-close'], 'clean modal');
});

test('VIS-1 viewport geometry matrix across signed-out portal, Classes, Libraries, Studio, embedded Authoring, mobile and 200% zoom', {timeout: 240000}, async t => {
  const {teacher, student, ids} = await classroom(t);
  const tPage = teacher.page;
  const sPage = student.page;
  const teacherTracker = attachConsoleTracker(tPage);
  const studentTracker = attachConsoleTracker(sPage);

  // Seed realistic long-title hierarchy on Teacher Classes alongside the enrolled class.
  const longIds = await createClassContent(tPage, {
    className: LONG_CLASS_TITLE,
    unitName: LONG_UNIT_TITLE,
    kind: 'assignment',
    itemName: LONG_ASSIGNMENT_TITLE,
    publish: true,
  });
  await addClassChild(tPage, classRow(tPage, longIds.unitId), 'lesson', 'Lesson 1: Spatial Grammar & Non-Manual Markers Overview');

  // 1. Signed-out portal across all 5 desktop viewports + mobile + 200% zoom
  narrateStep('VIS-1', 1, 6,
    'Checking signed-out portal (/) across 1024–1920px desktop, 390px mobile, and 200% zoom reflow.',
    'Styled landing header and sign-in card with zero horizontal overflow or overlapping nav items.');
  const baseURL = new URL('/', tPage.url()).origin;
  const anonContext = await teacher.context.browser().newContext({baseURL, viewport: {width: 1280, height: 800}});
  t.after(() => anonContext.close());
  const anonPage = await anonContext.newPage();
  const anonTracker = attachConsoleTracker(anonPage);
  await gotoPage(anonPage, '/');
  await anonPage.locator('#login-card').waitFor();

  const portalStyle = await anonPage.evaluate(() => {
    const bodyStyle = getComputedStyle(document.body);
    const barStyle = getComputedStyle(document.querySelector('.portal-topbar'));
    return {fontFamily: bodyStyle.fontFamily, barDisplay: barStyle.display};
  });
  assert.ok(!/times new roman/i.test(portalStyle.fontFamily), `Portal landing page appears unstyled (font: ${portalStyle.fontFamily})`);
  assert.notEqual(portalStyle.barDisplay, 'block', 'Portal topbar must have flex/grid layout applied');

  for (const vp of [...DESKTOP_VIEWPORTS, ZOOM_200_VIEWPORT, MOBILE_VIEWPORT]) {
    await anonPage.setViewportSize({width: vp.width, height: vp.height});
    await assertNoHorizontalOverflow(anonPage, `Portal ${vp.name}`);
    await assertControlsWithinViewport(anonPage, ['.portal-topbar .brand', '#landing-nav', '#login-card'], `Portal ${vp.name}`);
    await assertNoPairwiseOverlap(anonPage, [['.portal-topbar .brand', '#landing-nav']], `Portal ${vp.name}`);
  }

  // 2. Teacher Classes across all 5 desktop viewports + 200% zoom + mobile
  narrateStep('VIS-1', 2, 6,
    'Checking populated Teacher Classes with long titles and active search across 1024–1920px, 200% zoom, and 390px mobile.',
    'Search bar stays wide and usable, toolbar controls do not overlap or clip, and document has no horizontal overflow.');
  await gotoPage(tPage, '/classes');
  await tPage.locator('#add-class:enabled').waitFor();
  await tPage.locator('#class-search').fill('Narrative');
  await contentRow(tPage, longIds.itemId).waitFor();

  for (const vp of DESKTOP_VIEWPORTS) {
    await tPage.setViewportSize({width: vp.width, height: vp.height});
    await assertNoHorizontalOverflow(tPage, `Teacher Classes ${vp.name}`);
    await assertMinimumInputWidth(tPage, '#class-search', 140, `Teacher Classes ${vp.name}`);
    await assertControlsWithinViewport(
      tPage,
      ['#class-search', '#add-class', '#add-class-from-library', '.teaching-menu summary', '#account-menu-host'],
      `Teacher Classes ${vp.name}`
    );
    await assertNoPairwiseOverlap(
      tPage,
      [
        ['#class-search', '#add-class'],
        ['#add-class', '#add-class-from-library'],
        ['#add-class-from-library', '.teaching-menu summary'],
        ['.teaching-menu summary', '#account-menu-host'],
      ],
      `Teacher Classes ${vp.name}`
    );
  }
  for (const vp of [ZOOM_200_VIEWPORT, MOBILE_VIEWPORT]) {
    await tPage.setViewportSize({width: vp.width, height: vp.height});
    await assertNoHorizontalOverflow(tPage, `Teacher Classes ${vp.name}`);
    await assertControlsWithinViewport(tPage, ['#add-class'], `Teacher Classes ${vp.name}`);
  }
  await tPage.setViewportSize({width: 1440, height: 900});
  await tPage.locator('#class-search').fill('');

  // 3. Student Classes across all 5 desktop viewports + mobile
  narrateStep('VIS-1', 3, 6,
    'Checking Student Classes across 1024–1920px and 390px mobile.',
    'Enrolled class list and topbar controls remain contained with zero horizontal overflow.');
  await gotoPage(sPage, '/classes');
  await sPage.locator('.portal-topbar').waitFor();
  for (const vp of [...DESKTOP_VIEWPORTS, MOBILE_VIEWPORT]) {
    await sPage.setViewportSize({width: vp.width, height: vp.height});
    await assertNoHorizontalOverflow(sPage, `Student Classes ${vp.name}`);
    await assertControlsWithinViewport(sPage, ['.portal-topbar .brand', '#account-menu-host'], `Student Classes ${vp.name}`);
  }

  // 4. All 5 Libraries across all 5 desktop viewports
  narrateStep('VIS-1', 4, 6,
    'Checking all five Libraries (lesson, assignment, unit, class, response) across 1024–1920px.',
    'Single compact header bar without multi-row explosion, usable search field, and non-overlapping actions.');
  for (const type of ['lesson', 'assignment', 'unit', 'class']) {
    await gotoPage(tPage, `/library?type=${type}`);
    await tPage.locator('.class-search input[data-search]').waitFor();
    for (const vp of DESKTOP_VIEWPORTS) {
      await tPage.setViewportSize({width: vp.width, height: vp.height});
      await assertNoHorizontalOverflow(tPage, `Library(${type}) ${vp.name}`);
      await assertMinimumInputWidth(tPage, '.class-search input[data-search]', 140, `Library(${type}) ${vp.name}`);
      await assertControlsWithinViewport(
        tPage,
        ['.classes-title h1', '.class-search input[data-search]', '[data-create-template]', 'button.class-library-close'],
        `Library(${type}) ${vp.name}`
      );
      await assertNoPairwiseOverlap(
        tPage,
        [
          ['.classes-title h1', '.class-search input[data-search]'],
          ['.class-search input[data-search]', '[data-create-template]'],
          ['[data-create-template]', 'button.class-library-close'],
        ],
        `Library(${type}) ${vp.name}`
      );
      const headerHeight = await tPage.evaluate(() => {
        const header = document.querySelector('header.portal-topbar');
        return header ? header.getBoundingClientRect().height : 0;
      });
      assert.ok(
        headerHeight > 0 && headerHeight <= 140,
        `Library(${type}) ${vp.name}: header height exploded to ${Math.round(headerHeight)}px (broken multi-row stack)`
      );
    }
  }
  await gotoPage(tPage, '/library?type=response');
  await tPage.locator('#teaching-library-search').waitFor();
  for (const vp of DESKTOP_VIEWPORTS) {
    await tPage.setViewportSize({width: vp.width, height: vp.height});
    await assertNoHorizontalOverflow(tPage, `Library(response) ${vp.name}`);
    await assertMinimumInputWidth(tPage, '#teaching-library-search', 140, `Library(response) ${vp.name}`);
    await assertControlsWithinViewport(
      tPage,
      ['#teaching-library-heading', '#teaching-library-search', '#teaching-library-new-entry', '#teaching-library-close'],
      `Library(response) ${vp.name}`
    );
    await assertNoPairwiseOverlap(
      tPage,
      [
        ['#teaching-library-heading', '#teaching-library-search'],
        ['#teaching-library-search', '#teaching-library-new-entry'],
        ['#teaching-library-new-entry', '#teaching-library-close'],
      ],
      `Library(response) ${vp.name}`
    );
    const headerHeight = await tPage.evaluate(() => {
      const header = document.querySelector('.teaching-library-header');
      return header ? header.getBoundingClientRect().height : 0;
    });
    assert.ok(
      headerHeight > 0 && headerHeight <= 140,
      `Library(response) ${vp.name}: header height exploded to ${Math.round(headerHeight)}px (broken multi-row stack)`
    );
  }

  // 5. Teacher Studio & Student Studio across all 5 desktop viewports
  narrateStep('VIS-1', 5, 6,
    'Checking Teacher Studio and Student Studio across 1024–1920px.',
    'Topbar breadcrumb and right-side actions stay separated with zero horizontal overflow.');
  const teacherStudioUrl = '/studio?' + new URLSearchParams({
    view: 'teaching',
    tab: 'assignments',
    class: ids.classId,
    unit: ids.unitId,
    assignment: ids.assignmentId,
  });
  await gotoPage(tPage, teacherStudioUrl);
  await tPage.locator('body > header.topbar').waitFor();
  for (const vp of DESKTOP_VIEWPORTS) {
    await tPage.setViewportSize({width: vp.width, height: vp.height});
    await assertNoHorizontalOverflow(tPage, `Teacher Studio ${vp.name}`);
    await assertControlsWithinViewport(tPage, ['#classes-link', '#sidebar-toggle', '.top-actions'], `Teacher Studio ${vp.name}`);
    await assertNoPairwiseOverlap(
      tPage,
      [
        ['#video-path', '.top-actions'],
        ['#classes-link', '#sidebar-toggle'],
      ],
      `Teacher Studio ${vp.name}`
    );
  }

  const studentStudioUrl = '/studio?' + new URLSearchParams({
    view: 'participating',
    tab: 'assignments',
    class: ids.classId,
    unit: ids.unitId,
    assignment: ids.assignmentId,
  });
  await gotoPage(sPage, studentStudioUrl);
  await sPage.locator('body > header.topbar').waitFor();
  for (const vp of DESKTOP_VIEWPORTS) {
    await sPage.setViewportSize({width: vp.width, height: vp.height});
    await assertNoHorizontalOverflow(sPage, `Student Studio ${vp.name}`);
    await assertControlsWithinViewport(sPage, ['#classes-link', '.top-actions'], `Student Studio ${vp.name}`);
    await assertNoPairwiseOverlap(sPage, [['#video-path', '.top-actions']], `Student Studio ${vp.name}`);
  }

  // 6. Embedded Authoring from Classes across representative desktop viewports
  narrateStep('VIS-1', 6, 6,
    'Opening Embedded Authoring from Teacher Classes and checking header geometry across 1024–1920px.',
    'Back button, title, and authoring actions stay inside the viewport without overlapping.');
  await tPage.setViewportSize({width: 1440, height: 900});
  await gotoPage(tPage, '/classes?authoring=embedded');
  await tPage.locator('#class-search').fill(LONG_ASSIGNMENT_TITLE);
  const editBtn = contentRow(tPage, longIds.itemId).locator('.classes-edit-in-studio');
  await editBtn.waitFor();
  await editBtn.click();
  await tPage.locator('[data-authoring] [data-authoring-back]').waitFor();

  for (const vp of DESKTOP_VIEWPORTS) {
    await tPage.setViewportSize({width: vp.width, height: vp.height});
    await assertNoHorizontalOverflow(tPage, `Embedded Authoring ${vp.name}`);
    await assertControlsWithinViewport(
      tPage,
      ['[data-authoring] [data-authoring-back]', '[data-authoring] #authoring-title', '[data-authoring] [data-authoring-actions]'],
      `Embedded Authoring ${vp.name}`
    );
    await assertNoPairwiseOverlap(
      tPage,
      [
        ['[data-authoring] [data-authoring-back]', '[data-authoring] #authoring-title'],
        ['[data-authoring] #authoring-title', '[data-authoring] [data-authoring-actions]'],
      ],
      `Embedded Authoring ${vp.name}`
    );
  }
  await tPage.locator('[data-authoring] [data-authoring-back]').click();
  await tPage.locator('[data-authoring] [data-authoring-back]').waitFor({state: 'hidden'});

  assert.deepEqual(anonTracker.pageErrors, [], 'Portal had uncaught page errors');
  assert.deepEqual(teacherTracker.pageErrors, [], 'Teacher session had uncaught page errors');
  assert.deepEqual(studentTracker.pageErrors, [], 'Student session had uncaught page errors');
});
