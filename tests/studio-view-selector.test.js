import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const source = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const app = source('web/app.js'), html = source('web/index.html'), css = source('web/style.css');

test('mode switching lives in the account menu, not the Studio header', () => {
  const menu=source('web/account-menu.js');
  assert.doesNotMatch(html,/id="studio-view-toggle"/);
  assert.doesNotMatch(app,/studio-view-(student|teacher|toggle)/);
  assert.match(menu,/Switch to Student mode/);
  assert.match(menu,/Switch to Teacher mode/);
  assert.match(app,/onSwitchMode: switchStudioView/);
});

test('breadcrumb shows classes in the current cloud role without suffixes', () => {
  const breadcrumb = app.slice(app.indexOf('function renderTeacherClassPath()'), app.indexOf('function renderTeacherClassPath()') + 12000);
  assert.match(breadcrumb, /const allClasses = cloudStorage \? lmsClassTree\?\.classes \|\| \[\] : allLmsClasses\(\);/);
  assert.doesNotMatch(breadcrumb, /\.name\} — \$\{/);
  assert.match(app, /select <strong>Switch to Teacher mode<\/strong> in your account menu/);
});

test('switching views is explicit, avoids repeat requests, and saves account preference', () => {
  assert.match(app, /next === storage\.view\) return/);
  assert.match(source('web/account-menu.js'), /if\(mode.disabled\)return/);
  assert.match(app, /storage\.request\('\/api\/lms\/studio-view', \{method: 'PUT'/);
  assert.match(source('web/account-menu.js'), /finally\{mode.disabled=false;\}/);
});

test('new OAuth accounts require onboarding without overwriting returning users preferences', () => {
  for (const path of ['cloudflare/google-auth.js','cloudflare/microsoft-auth.js']) {
    const sql = source(path).match(/INSERT INTO users\([\s\S]*?ON CONFLICT\(id\) DO UPDATE SET[\s\S]*?`/)[0];
    assert.match(sql, /studio_view,submission_defaults_pending,onboarding_pending\)[\s\S]*?'participating',1,1/);
    assert.doesNotMatch(sql.split('DO UPDATE SET')[1], /studio_view|onboarding_pending/);
  }
});

test('no-class welcome uses the same panel in both modes, based on membership rather than assignments', () => {
  const helper = app.slice(app.indexOf('function emptyClassesMode()'), app.indexOf('function syncWrittenReviewPanel()', app.indexOf('function emptyClassesMode()')));
  const getMode = new Function('cloudStorage', 'lmsDashboard', 'isLmsTeacher', 'isLmsStudent', 'studioLibraryEntry', 'studioDraftTarget', helper + '\nreturn emptyClassesMode();');
  const teaching = {classes_teaching: [{units: []}], classes_participating: []};
  const participating = {classes_teaching: [], classes_participating: [{units: []}]};
  assert.equal(getMode(true, teaching, false, true), 'student');
  assert.equal(getMode(true, participating, true, false), 'teacher');
  assert.equal(getMode(true, participating, true, false, {id:'library'}, null), null);
  assert.equal(getMode(true, participating, true, false, null, {id:'draft'}), null);
  assert.equal(getMode(true, teaching, true, false), null);
  assert.equal(getMode(true, participating, false, true), null);
  assert.equal(getMode(true, null, false, true), null);
  assert.equal(getMode(false, participating, true, false), null);
  assert.equal(getMode(true, {classes_teaching: [], classes_participating: []}, false, true), 'student');
  assert.equal(getMode(true, {classes_teaching: [], classes_participating: []}, true, false), 'teacher');
  assert.equal((html.match(/id="teacher-empty-classes"/g) || []).length, 1);
  assert.match(app, /You are currently in Teacher mode\. If you are a teacher, click on <strong>Classes<\/strong> and start creating teaching material\./);
  assert.match(app, /You are currently in Student mode\. You are not part of any class as a student\./);
  assert.match(app, /welcome\.hidden = !emptyMode/);
  assert.match(app, /welcome\.querySelector\('p'\)\.innerHTML = emptyMode === 'teacher'/);
  assert.match(app, /hidden !== !emptyClassesMode\(\)/);
});
