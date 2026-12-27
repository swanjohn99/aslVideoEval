import test from 'node:test';
import assert from 'node:assert/strict';
import AxeBuilder from '@axe-core/playwright';
import {classroomBrowser} from './helpers/classroom-browser.mjs';
import {createClassContent, classRow} from './classroom-functional/support.mjs';

const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

async function assertWcagClean(page, label, {includeBestPracticeHeading = false} = {}) {
  const tags = includeBestPracticeHeading ? [...WCAG_TAGS, 'best-practice'] : WCAG_TAGS;
  const result = await new AxeBuilder({page}).withTags(tags).analyze();
  const violations = includeBestPracticeHeading
    ? result.violations.filter(v => !v.tags.includes('best-practice') || v.id === 'page-has-heading-one')
    : result.violations;
  assert.deepEqual(
    violations.map(v => ({id: v.id, nodes: v.nodes.map(n => n.target)})),
    [],
    `${label}: expected zero WCAG 2.2 A/AA violations`
  );
}

async function assertOpenDialogsNamed(page, label) {
  const unnamed = await page.evaluate(() => {
    return [...document.querySelectorAll('dialog[open]')].filter(dialog => {
      const ariaLabel = (dialog.getAttribute('aria-label') || '').trim();
      if (ariaLabel) return false;
      const labelledBy = (dialog.getAttribute('aria-labelledby') || '').trim();
      if (labelledBy) {
        const text = labelledBy.split(/\s+/).map(id => document.getElementById(id)?.textContent?.trim() || '').join(' ').trim();
        if (text) return false;
      }
      return true;
    }).map(d => d.id || d.className || 'dialog');
  });
  assert.deepEqual(unnamed, [], `${label}: every open <dialog> must have an accessible name`);
}

async function assertNoHorizontalOverflow(page, label) {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  assert.ok(
    metrics.scrollWidth <= metrics.clientWidth + 1,
    `${label}: horizontal overflow detected (${metrics.scrollWidth}px > ${metrics.clientWidth}px)`
  );
}

test('WCAG 2.2 A/AA browser audit: routes, dialogs, quiz semantics, reflow, text spacing, focus, and negative controls', {timeout: 180000}, async t => {
  const {session} = await classroomBrowser(t);

  // 1. Anonymous Login route (desktop + 320px reflow + WCAG 2.5.8 target-size)
  const anon = await session('teacher');
  await anon.context.clearCookies();
  await anon.page.goto('/login');
  await anon.page.waitForLoadState('networkidle').catch(() => {});
  await assertWcagClean(anon.page, 'Login desktop');
  await anon.page.setViewportSize({width: 320, height: 640});
  await assertWcagClean(anon.page, 'Login 320px');
  await assertNoHorizontalOverflow(anon.page, 'Login 320px');

  // 2. Teacher Classes (empty, populated, dialog, 320px reflow, WCAG 1.4.12 text spacing, WCAG 2.4.11 focus not obscured)
  const teacher = await session('teacher');
  const tPage = teacher.page;
  await tPage.goto('/classes');
  await tPage.getByRole('heading', {name: 'Classes', exact: true}).waitFor();
  await tPage.locator('#add-class:not([disabled])').waitFor();
  await assertWcagClean(tPage, 'Teacher Classes empty');

  // Seed class/unit/assignment
  const {classId} = await createClassContent(tPage, {
    className: 'WCAG ASL 101',
    unitName: 'Unit 1',
    kind: 'assignment',
    itemName: 'Greeting Clip',
    publish: true,
  });
  await tPage.locator('[data-organizer-focus="all"]').click().catch(() => {});
  await classRow(tPage, classId).locator('[data-title]').waitFor();
  await assertWcagClean(tPage, 'Teacher Classes populated');

  // WCAG 2.4.11 Focus Not Obscured: check focused interactive controls are not fully covered by topbar
  const obscured = await tPage.evaluate(() => {
    const topbar = document.querySelector('.portal-topbar');
    const barRect = topbar ? topbar.getBoundingClientRect() : null;
    if (!barRect || barRect.height === 0) return [];
    const controls = [...document.querySelectorAll('main a[href], main button:not([disabled]), main summary')].slice(0, 6);
    const hidden = [];
    for (const el of controls) {
      el.focus();
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const fullyUnderBar = r.top >= barRect.top && r.bottom <= barRect.bottom && getComputedStyle(topbar).position !== 'static';
      if (fullyUnderBar) hidden.push(el.textContent?.trim() || el.tagName);
    }
    return hidden;
  });
  assert.deepEqual(obscured, [], 'Focused controls must not be fully obscured by sticky topbar (WCAG 2.4.11)');

  // WCAG 1.4.10 Reflow at 320px
  await tPage.setViewportSize({width: 320, height: 640});
  await assertWcagClean(tPage, 'Teacher Classes 320px');
  await assertNoHorizontalOverflow(tPage, 'Teacher Classes 320px');

  // WCAG 1.4.12 Text Spacing override check
  await tPage.setViewportSize({width: 1440, height: 1000});
  await tPage.addStyleTag({
    content: '* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; } p { margin-bottom: 2em !important; }',
  });
  await assertNoHorizontalOverflow(tPage, 'Teacher Classes text-spacing');

  // 3. Libraries (assignment & response)
  await tPage.goto('/library?type=assignment');
  await tPage.waitForTimeout(500);
  await assertWcagClean(tPage, 'Assignment Library');
  await tPage.goto('/library?type=response');
  await tPage.waitForTimeout(500);
  await assertWcagClean(tPage, 'Teacher Response Library');

  // 4. Shared Dialog accessible names (closing axe-core native <dialog> blind spot)
  await tPage.goto('/classes');
  await tPage.getByRole('heading', {name: 'Classes', exact: true}).waitFor();
  for (const tplId of ['library-impact-dialog-template', 'library-choice-dialog-template']) {
    await tPage.evaluate(id => {
      const tpl = document.getElementById(id);
      const clone = tpl.content.cloneNode(true);
      const dialog = clone.querySelector('dialog');
      const title = dialog.querySelector('[data-choice-title]');
      if (title) title.textContent = 'Add from Library';
      document.body.append(dialog);
      dialog.showModal();
    }, tplId);
    await assertOpenDialogsNamed(tPage, tplId);
    await tPage.evaluate(() => document.querySelector('dialog[open]')?.close());
  }

  // Negative control: unnamed <dialog open> MUST fail assertOpenDialogsNamed
  await tPage.evaluate(() => {
    const d = document.createElement('dialog');
    d.id = 'negative-unnamed-dialog';
    d.textContent = 'Unnamed';
    document.body.append(d);
    d.showModal();
  });
  await assert.rejects(
    () => assertOpenDialogsNamed(tPage, 'negative control'),
    /every open <dialog> must have an accessible name/
  );
  await tPage.evaluate(() => {
    const d = document.getElementById('negative-unnamed-dialog');
    d?.close();
    d?.remove();
  });

  // 5. Student Classes, Student Studio (including h1 check), Quiz semantics, and Rich-text alt
  const student = await session('student');
  const sPage = student.page;
  await sPage.goto('/classes');
  await sPage.getByRole('heading', {name: 'My Classes', exact: true}).waitFor();
  await assertWcagClean(sPage, 'Student Classes empty');

  await sPage.goto('/studio');
  await sPage.waitForTimeout(1000);
  await assertWcagClean(sPage, 'Student Studio', {includeBestPracticeHeading: true});

  // Quiz semantics (1.3.1, 3.3.2, 4.1.3)
  await sPage.goto('/classes');
  await sPage.evaluate(async () => {
    const {mountStudentQuiz} = await import('/quiz-student.js');
    document.body.replaceChildren();
    const main = document.createElement('main');
    const h1 = document.createElement('h1'); h1.textContent = 'Quiz Audit';
    const host = document.createElement('div');
    main.append(h1, host); document.body.append(main);
    await mountStudentQuiz(host, {
      id: 'q-audit', class_id: 'c-audit', class_blobs: true, definition_revision: 'v1', video_asset_id: 'v1', can_submit: true,
      assessment: {
        type: 'quiz',
        questions: [
          {id: 'mc1', timestamp_ms: 0, type: 'multiple_choice', question: 'Select handshape', choices: ['A', 'B']},
          {id: 'wr1', timestamp_ms: 0, type: 'open_ended', question: 'Explain facial grammar'},
        ],
      },
    }, {
      user: {id: 'stu1'},
      studentResponseStore: {
        async getResponse() { return null; },
        async markStarted() {},
        async submitQuizCheckpoint() { return {offline: false}; },
        subscribe() { return () => {}; },
      },
      async bindPlayer() {},
    });
  });
  await sPage.locator('fieldset.student-quiz-fieldset legend').waitFor();
  await sPage.locator('input[type="radio"][name="quiz-answer"]').first().check();
  await sPage.locator('button[type="submit"]').click();
  await sPage.locator('textarea').waitFor();
  const quizDom = await sPage.evaluate(() => {
    const ta = document.querySelector('textarea');
    const status = document.querySelector('[data-status]');
    return {
      hasLabel: Boolean(ta?.id && document.querySelector(`label[for="${ta.id}"]`)),
      statusRole: status?.getAttribute('role'),
      statusLive: status?.getAttribute('aria-live'),
    };
  });
  assert.deepEqual(quizDom, {hasLabel: true, statusRole: 'status', statusLive: 'polite'});

  // Rich-text author-supplied alt (1.1.1)
  const altCheck = await sPage.evaluate(async () => {
    const {renderCommentRichText} = await import('/studio-comment-rich-text.js');
    const div = document.createElement('div');
    renderCommentRichText(div, {
      is_prompt: true,
      description: [
        {type: 'img', alt: 'ASL handshape B palm outward', src: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q=='},
        {type: 'img', alt: '', src: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q=='},
      ],
    });
    return [...div.querySelectorAll('img')].map(img => img.getAttribute('alt'));
  });
  assert.deepEqual(altCheck, ['ASL handshape B palm outward', '']);

  // 6. Forced Colors (Windows High Contrast) smoke scan
  await sPage.emulateMedia({forcedColors: 'active'});
  await sPage.goto('/classes');
  await sPage.getByRole('heading', {name: 'My Classes', exact: true}).waitFor();
  await assertWcagClean(sPage, 'Student Classes forced-colors');
});
