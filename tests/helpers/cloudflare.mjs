import {Miniflare, convertV4MiniflareOptions} from 'miniflare';
import {build} from 'esbuild';
import {readFile, readdir} from 'node:fs/promises';
import {resolve, extname} from 'node:path';
import assert from 'node:assert/strict';

const root = resolve(import.meta.dirname, '../..');
const types = {'.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml'};
export async function cloudflareFixture() {
  const bundle = await build({entryPoints: [resolve(root, 'cloudflare/worker.js')], bundle: true, format: 'esm', write: false});
  const mf = new Miniflare(convertV4MiniflareOptions({modules: true, script: bundle.outputFiles[0].text, compatibilityDate: '2026-11-05',
    cf: false, d1Databases: ['DB'], r2Buckets: ['VIDEOS'], host: '127.0.0.1',
    serviceBindings: {ASSETS: async request => {
      const path = new URL(request.url).pathname;
      if (path === '/runtime-config.js') return new Response("export const mode = 'cloudflare';\nexport const mediaModulesReady = false;\n", {headers: {'Content-Type': 'text/javascript'}});
      const file = resolve(root, 'web', '.' + path);
      if (!file.startsWith(resolve(root, 'web') + '/')) return new Response(null, {status: 404});
      try {return new Response(await readFile(file), {headers: {'Content-Type': types[extname(file)] || 'application/octet-stream'}});}
      catch {return new Response('Not found', {status: 404});}
    }}}));
  const db = await mf.getD1Database('DB'), bucket = await mf.getR2Bucket('VIDEOS');
  const migrations = (await readdir(resolve(root, 'migrations'))).filter(name => name.endsWith('.sql')).sort();
  async function migrate(file) {
    await db.exec((await readFile(resolve(root, 'migrations', file), 'utf8')).replace(/--[^\n]*/g, '').replace(/\n/g, ' '));
  }
  await migrate(migrations.shift());
  const origin = String(await mf.ready).replace(/\/$/, '');
  async function api(path, {cookie, body, method = body === undefined ? 'GET' : 'POST', headers = {}} = {}) {
    const response = await mf.dispatchFetch('https://school.test' + path, {method,
      headers: {...(cookie ? {Cookie: cookie} : {}), ...(body === undefined || body instanceof Uint8Array ? {} : {'Content-Type': 'application/json'}), ...headers},
      body: body === undefined ? undefined : body instanceof Uint8Array ? body : JSON.stringify(body)});
    return response;
  }
  async function ok(path, options, expected = 200) {
    const response = await api(path, options), result = await response.json();
    assert.equal(response.status, expected, `${path}: ${JSON.stringify(result)}`);
    return result;
  }
  const setup = await api('/api/auth/setup', {body: {username: 'admin', display_name: 'Administrator', password: 'administrator password'}});
  assert.equal(setup.status, 201);
  const admin = setup.headers.get('set-cookie').split(';')[0];
  // Upgrade an existing school with a real administrator and live session.
  for (const file of migrations) await migrate(file);
  async function account(username, role) {
    const {id} = await ok('/api/admin/users', {cookie: admin, body: {username, display_name: username, role, password: 'temporary password'}}, 201);
    const login = await api('/api/auth/login', {body: {username, password: 'temporary password'}});
    const cookie = login.headers.get('set-cookie').split(';')[0];
    await ok('/api/auth/change-password', {cookie, body: {current_password: 'temporary password', password: 'permanent password'}});
    return {id, cookie, username, role};
  }
  async function course(teacher, students) {
    const cookie = teacher.cookie;
    const course = await ok('/api/teacher/classes', {cookie, body: {name: 'ASL 1'}}, 201);
    const unit = await ok('/api/teacher/units', {cookie, body: {class_id: course.id, title: 'Unit 1'}}, 201);
    const assignment = await ok('/api/teacher/assignments', {cookie, body: {unit_id: unit.id, title: 'Introductions'}}, 201);
    await ok('/api/teacher/enroll', {cookie, body: {class_id: course.id, student_ids: students.map(student => student.id)}});
    return {class_id: course.id, unit_id: unit.id, assignment_id: assignment.id};
  }
  async function upload(actor, details, bytes = new Uint8Array([0,0,0,24,102,116,121,112,109,112,52,50])) {
    const created = await ok('/api/uploads', {cookie: actor.cookie, body: {...details, filename: details.filename || 'video.mp4', mime: 'video/mp4', size: bytes.length,
      metadata: {duration: 3, width: 160, height: 120}}}, 201);
    await ok(`/api/uploads/${created.id}/parts/1`, {cookie: actor.cookie, method: 'PUT', body: bytes, headers: {'Content-Length': String(bytes.length)}});
    const response = await ok(`/api/uploads/${created.id}/complete`, {cookie: actor.cookie, method: 'POST'}, 201);
    return {...response, upload_id: created.id};
  }
  return {mf, db, bucket, origin, api, ok, admin, account, course, upload, close: () => mf.dispose()};
}
