import {Miniflare, convertV4MiniflareOptions} from 'miniflare';
import {build} from 'esbuild';
import {readFile, readdir} from 'node:fs/promises';
import {resolve, extname, sep} from 'node:path';
import assert from 'node:assert/strict';

const root = resolve(import.meta.dirname, '../..');
const types = {'.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml'};
const bytes = new TextEncoder();

async function passwordHash(password, salt) {
  const key = await crypto.subtle.importKey('raw', bytes.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({name: 'PBKDF2', salt: bytes.encode(salt), iterations: 100000, hash: 'SHA-256'}, key, 256);
  return [...new Uint8Array(bits)].map(value => value.toString(16).padStart(2, '0')).join('');
}

export async function personalCloudflareFixture({bindings = {}, outboundService, mediaV2 = false} = {}) {
  const bundle = await build({entryPoints: [resolve(root, 'cloudflare/personal-worker.js')], bundle: true, format: 'esm', write: false});
  const mf = new Miniflare(convertV4MiniflareOptions({modules: true, script: bundle.outputFiles[0].text, compatibilityDate: '2026-11-05',
    cf: false, d1Databases: ['DB'], r2Buckets: ['VIDEOS'], host: '127.0.0.1', bindings,
    ...(outboundService ? {outboundService} : {}),
    serviceBindings: {ASSETS: async request => {
      const path = new URL(request.url).pathname;
      if (path === '/runtime-config.js') return new Response("export const mode = 'cloudflare';\nexport const mediaModulesReady = " + Boolean(mediaV2) + ";\n", {headers: {'Content-Type': 'text/javascript'}});
      const file = resolve(root, 'web', '.' + path);
      if (!file.startsWith(resolve(root, 'web') + sep)) return new Response(null, {status: 404});
      try {return new Response(await readFile(file), {headers: {'Content-Type': types[extname(file)] || 'application/octet-stream'}});}
      catch {return new Response('Not found', {status: 404});}
    }}}));
  const db = await mf.getD1Database('DB');
  const migrations = (await readdir(resolve(root, 'migrations-personal'))).filter(name => name.endsWith('.sql')).sort();
  for (const file of migrations) {
    await db.exec((await readFile(resolve(root, 'migrations-personal', file), 'utf8')).replace(/--[^\n]*/g, '').replace(/\n/g, ' '));
  }
  const origin = String(await mf.ready).replace(/\/$/, '');
  async function api(path, {cookie, body, method = body === undefined ? 'GET' : 'POST', headers = {}, redirect} = {}) {
    return mf.dispatchFetch('https://personal.test' + path, {method, redirect,
      headers: {...(cookie ? {Cookie: cookie} : {}), ...(body === undefined || body instanceof Uint8Array ? {} : {'Content-Type': 'application/json'}), ...headers},
      body: body === undefined ? undefined : body instanceof Uint8Array ? body : JSON.stringify(body)});
  }
  async function ok(path, options, expected = 200) {
    const response = await api(path, options), result = await response.json();
    assert.equal(response.status, expected, `${path}: ${JSON.stringify(result)}`);
    return result;
  }
  async function account(name) {
    const id = crypto.randomUUID(), email = `${name}@example.test`, salt = crypto.randomUUID();
    await db.prepare('INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at) VALUES(?,?,?,?,?,?,?)')
      .bind(id, email, name, salt, await passwordHash('permanent password', salt), Date.now(), Date.now()).run();
    const session = crypto.randomUUID();
    await db.prepare('INSERT INTO sessions(id,user_id,expires_at) VALUES(?,?,?)').bind(session, id, Date.now() + 86400000).run();
    return {id, email, cookie: `still_session=${session}`};
  }
  async function upload(actor, details, content = new Uint8Array([0,0,0,24,102,116,121,112,109,112,52,50])) {
    const created = await ok('/api/uploads', {cookie: actor.cookie, body: {...details, filename: details.filename || 'video.mp4', mime: 'video/mp4', size: content.length,
      metadata: {duration: 3, width: 160, height: 120}}}, 201);
    await ok(`/api/uploads/${created.id}/parts/1`, {cookie: actor.cookie, method: 'PUT', body: content, headers: {'Content-Length': String(content.length)}});
    const completed = await ok(`/api/uploads/${created.id}/complete`, {cookie: actor.cookie, method: 'POST'}, 201);
    return {...completed, upload_id: created.id};
  }
  return {mf, db, origin, api, ok, account, upload, close: () => mf.dispose()};
}
