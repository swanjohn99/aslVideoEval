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
    assert.match(sql, /studio_view\)[\s\S]*?'participating'/);
    assert.doesNotMatch(sql.split('DO UPDATE SET')[1], /studio_view/);
  }
});
