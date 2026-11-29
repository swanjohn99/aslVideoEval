import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const source = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const app = source('web/app.js'), html = source('web/index.html'), css = source('web/style.css');

test('both view choices stay in the header and expose the active view', () => {
  const header = html.match(/<header class="topbar">([\s\S]*?)<\/header>/)[1];
  assert.match(header, /id="studio-view-toggle"[^>]*role="group"/);
  for (const [role, view] of [['student','participating'],['teacher','teaching']]) {
    assert.ok(header.includes('id="studio-view-' + role + '"'));
    assert.ok(app.includes("$('studio-view-" + role + "').setAttribute('aria-pressed', String(storage.view === '" + view + "'))"));
    assert.ok(app.includes("bindClick('studio-view-" + role + "', () => switchStudioView('" + view + "'))"));
  }
  assert.doesNotMatch(app, /welcome\.append\(viewToggle\)/);
  assert.match(css, /button\[aria-pressed=true\]\{background:var\(--mint\);color:var\(--mint-ink\)/);
});

test('breadcrumb shows classes in the current cloud role without suffixes', () => {
  const breadcrumb = app.slice(app.indexOf('function renderTeacherClassPath()'), app.indexOf('function renderTeacherClassPath()') + 12000);
  assert.match(breadcrumb, /const allClasses = cloudStorage \? lmsClassTree\?\.classes \|\| \[\] : allLmsClasses\(\);/);
  assert.doesNotMatch(breadcrumb, /\.name\} — \$\{/);
  assert.match(app, /select <strong>Teacher<\/strong> at the top of the page/);
});

test('switching views is explicit, avoids repeat requests, and saves account preference', () => {
  assert.match(app, /next === storage\.view\) return/);
  assert.match(app, /getAttribute\('aria-busy'\) === 'true'/);
  assert.match(app, /storage\.request\('\/api\/lms\/studio-view', \{method: 'PUT'/);
  assert.match(app, /controls\.forEach\(control => \{control\.disabled = false;\}\)/);
});

test('new OAuth accounts start in Student without overwriting returning users preferences', () => {
  for (const path of ['cloudflare/google-auth.js','cloudflare/microsoft-auth.js']) {
    const sql = source(path).match(/INSERT INTO users\([\s\S]*?ON CONFLICT\(id\) DO UPDATE SET[\s\S]*?`/)[0];
    assert.match(sql, /studio_view(?:,submission_defaults_pending)?\)[\s\S]*?'participating'/);
    assert.doesNotMatch(sql.split('DO UPDATE SET')[1], /studio_view/);
  }
});

test('no-class welcome uses the same panel in both modes, based on membership rather than assignments', () => {
  const helper = app.slice(app.indexOf('function emptyClassesMode()'), app.indexOf('function render() {', app.indexOf('function emptyClassesMode()')));
  const getMode = new Function('cloudStorage', 'lmsDashboard', 'isLmsTeacher', 'isLmsStudent', helper + '\nreturn emptyClassesMode();');
  const teaching = {classes_teaching: [{units: []}], classes_participating: []};
  const participating = {classes_teaching: [], classes_participating: [{units: []}]};
  assert.equal(getMode(true, teaching, false, true), 'student');
  assert.equal(getMode(true, participating, true, false), 'teacher');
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
