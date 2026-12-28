import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';

const require = createRequire(import.meta.url);
const {chromium} = require('playwright');
const {launchBrowser} = require('../../../scripts/browser-launch.cjs');

const readWeb = name => readFileSync(new URL('../../../web/' + name, import.meta.url), 'utf8');

test('Studio main panel fits video and controls without a vertical scrollbar across viewports and aspect ratios', async t => {
  const browser = await launchBrowser(chromium);
  t.after(() => browser.close());
  const page = await browser.newPage({viewport: {width: 1366, height: 768}});

  const styles = [
    readWeb('ui-palette.css'),
    readWeb('style.css').replace(/@import[^;]+;/g, ''),
    readWeb('unit-lesson-view.css'),
    readWeb('video-interface.css'),
    readWeb('teacher-studio-navigation.css'),
    readWeb('studio-authoring.css')
  ].join('\n');

  const html = `<!doctype html>
<html>
<head><meta charset="utf-8"><style>${styles}</style></head>
<body class="sofa">
  <div data-authoring>
    <header class="topbar authoring-header">
      <button type="button" class="secondary" data-authoring-back>← Back to Unit Library</button>
      <div><h1 id="authoring-title">Studio · Edit</h1></div>
      <div class="authoring-stage-meta" data-authoring-stage-meta>
        <header class="stage-heading unit-stage-heading">
          <div class="unit-title-group">
            <span class="unit-header-meta" data-eyebrow>ASSIGNMENT</span>
            <div class="unit-title-row" data-title-row><h1 data-title>Manual Classes Draft Assignment</h1></div>
          </div>
          <span class="unit-stage-author" data-stage-author>Teacher</span>
          <div class="unit-actions stage-actions" data-actions></div>
        </header>
        <div class="studio-quiz-mode-bar" data-quiz-mode-bar="1">
          <label class="studio-quiz-mode-toggle"><input type="checkbox" checked><span>Quiz mode</span></label>
        </div>
      </div>
      <div class="authoring-header-actions" data-authoring-actions>
        <button type="button" class="secondary">Add to Library</button>
        <button type="button" class="secondary">✓ Activity</button>
      </div>
    </header>
    <div class="workspace teacher-right-navigation teacher-library-discussion unit-discussion-active">
      <div id="studio-panel-divider" role="separator"></div>
      <section id="unit-discussion" class="unit-discussion">
        <div class="unit-watch review-stage">
          <div class="unit-player video-shell" style="--studio-video-aspect:1.7778">
            <video data-authoring-player></video>
          </div>
          <div class="unit-timeline teacher-evaluation-timeline">
            <span data-current>00:00</span>
            <input type="range" min="0" max="10" value="0">
            <span data-duration>00:10</span>
            <div class="timeline-markers" data-evaluation-markers><button type="button">00:00</button></div>
          </div>
          <div class="unit-controls transport">
            <div class="playback-main">
              <button class="icon-button" type="button" data-back>‹</button>
              <button class="play-button" type="button" data-play>▶</button>
              <button class="icon-button" type="button" data-forward>›</button>
              <span class="playback-speed-options">
                <button type="button">0.25x</button><button type="button">0.5x</button>
                <button type="button">0.75x</button><button type="button" aria-pressed="true">1x</button>
                <button type="button">1.25x</button><button type="button">1.5x</button>
                <button type="button">2x</button><button type="button">2.5x</button><button type="button">3x</button>
              </span>
              <button class="quiet small" type="button" data-fullscreen>Full screen</button>
              <button class="quiet small" type="button" data-download-video>Download</button>
              <button class="primary small" type="button" data-feedback>Add quiz question</button>
            </div>
          </div>
          <div class="unit-markers" data-markers></div>
        </div>
        <aside class="unit-comments feedback-panel" id="unit-comments-panel"></aside>
      </section>
    </div>
  </div>
</body>
</html>`;

  await page.setContent(html);

  const measure = () => page.evaluate(() => {
    const watch = document.querySelector('.unit-watch');
    const player = document.querySelector('.unit-player');
    return {
      scrollHeight: watch.scrollHeight,
      clientHeight: watch.clientHeight,
      playerHeight: Math.round(player.getBoundingClientRect().height)
    };
  });

  // 1366x768 with 16:9 video + single-row timeline (current time, slider, duration on same row)
  let m = await measure();
  assert.ok(m.scrollHeight <= m.clientHeight, `1366x768 16:9 overflowed: scrollHeight=${m.scrollHeight} > clientHeight=${m.clientHeight}`);
  assert.ok(m.playerHeight >= 250, `player should remain comfortably sized, got ${m.playerHeight}px`);
  const timelineRow = await page.evaluate(() => {
    const cur = document.querySelector('.teacher-evaluation-timeline > [data-current]').getBoundingClientRect();
    const range = document.querySelector('.teacher-evaluation-timeline > input').getBoundingClientRect();
    const dur = document.querySelector('.teacher-evaluation-timeline > [data-duration]').getBoundingClientRect();
    return {curMid: cur.top + cur.height / 2, rangeMid: range.top + range.height / 2, durMid: dur.top + dur.height / 2};
  });
  assert.ok(Math.abs(timelineRow.curMid - timelineRow.rangeMid) < 6, 'current time and slider should share one row');
  assert.ok(Math.abs(timelineRow.durMid - timelineRow.rangeMid) < 6, 'duration and slider should share one row');

  // 1280x720 with 4:3 video
  await page.setViewportSize({width: 1280, height: 720});
  await page.evaluate(() => document.querySelector('.unit-player').style.setProperty('--studio-video-aspect', String(4 / 3)));
  m = await measure();
  assert.ok(m.scrollHeight <= m.clientHeight, `1280x720 4:3 overflowed: scrollHeight=${m.scrollHeight} > clientHeight=${m.clientHeight}`);
  assert.ok(m.playerHeight >= 250, `4:3 player should remain comfortably sized, got ${m.playerHeight}px`);

  // 1366x768 with portrait 9:16 video
  await page.setViewportSize({width: 1366, height: 768});
  await page.evaluate(() => document.querySelector('.unit-player').style.setProperty('--studio-video-aspect', String(9 / 16)));
  m = await measure();
  assert.ok(m.scrollHeight <= m.clientHeight, `1366x768 9:16 overflowed: scrollHeight=${m.scrollHeight} > clientHeight=${m.clientHeight}`);
  assert.ok(m.playerHeight >= 250, `portrait player should remain comfortably sized, got ${m.playerHeight}px`);
});

test('Quiz UI removes the Questions button, uses "Add quiz question", and gates on teacher instruction video', () => {
  const quizJs = readWeb('studio-authoring-quiz.js');
  const unitJs = readWeb('unit-discussion.js');
  const controlsJs = readWeb('studio-question-controls.js');
  const tpl = readWeb('templates/authoring-assessment.html');

  assert.doesNotMatch(quizJs, /data-open-quiz-questions|openQuizQuestions/);
  assert.doesNotMatch(quizJs, /Add Quick Question/);
  assert.doesNotMatch(unitJs, /Add Quick Question/);
  assert.doesNotMatch(controlsJs, /Add Quick Question/);
  assert.doesNotMatch(tpl, /Add Quick Question/);
  assert.match(unitJs, /Add quiz question/);
  assert.match(unitJs, /stageBtn\.hidden=readOnly\|\|!commentVideoId\(selected\)\|\|!hasStageVideo\(\)\|\|!isInstructionVideo\(\)/);
  assert.match(quizJs, /listQuizVideoCandidates\(getItem\(\)\)/);
  assert.match(quizJs, /discussion\.hasInstructionVideo/);
  assert.match(tpl, /Add quiz question/);
});

test('Video and text instructions/comments are authored, stored, and viewed separately', async () => {
  const {hasStudioText} = await import('../../../web/studio-comment-rich-text.js');
  const {saveTeacherLessonComments} = await import('../../../cloudflare/response-comment-blobs.js');
  const unitJs = readWeb('unit-discussion.js');

  assert.equal(hasStudioText({asset_id: 'vid-1', body: 'Caption'}), false);
  assert.equal(hasStudioText({asset_id: null, body: 'Text only'}), true);
  assert.match(unitJs, /companionText/);
  assert.doesNotMatch(unitJs, /Video and text must be posted separately/);
  assert.match(unitJs, /function canEditComment\(item\)\{\s*return Boolean\(item&&!item\.asset_id/);

  // Server rejects combined video + text comment payloads.
  const stubDb = {prepare: () => ({bind: () => ({first: async () => ({ok: 1})})})};
  await assert.rejects(
    () => saveTeacherLessonComments(stubDb, 'teacher-1', 'lesson-1', {
      class_id: 'c1',
      expected_revision: 0,
      client_request_id: 'sep-1',
      comments: [{id: 'c-combined', asset_id: 'asset-1', body: 'Combined text', created_at: 100}]
    }),
    err => err.status === 400 && /stored separately/i.test(err.message)
  );
});
