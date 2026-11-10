import test from 'node:test';
import assert from 'node:assert/strict';

import worker from '../cloudflare/worker.js';

const originalCrypto = globalThis.crypto;
let uuid = 0;
let maximumIterations = 100000;
const observedIterations = [];

Object.defineProperty(globalThis, 'crypto', {
  configurable: true,
  value: {
    randomUUID() {
      uuid += 1;
      return `00000000-0000-4000-8000-${String(uuid).padStart(12, '0')}`;
    },
    subtle: {
      async importKey(_format, bytes) {
        return new Uint8Array(bytes);
      },
      async deriveBits(options, key, length) {
        observedIterations.push(options.iterations);
        if (options.iterations > maximumIterations) throw new Error('iteration count exceeds runtime limit');
        const salt = new Uint8Array(options.salt);
        const output = new Uint8Array(length / 8);
        for (let index = 0; index < output.length; index += 1) {
          output[index] = (key[index % key.length] + salt[index % salt.length] + index) % 256;
        }
        return output.buffer;
      },
    },
  },
});

test.after(() => {
  Object.defineProperty(globalThis, 'crypto', {configurable: true, value: originalCrypto});
});

class Statement {
  constructor(database, sql) {
    this.database = database;
    this.sql = sql.replace(/\s+/g, ' ').trim();
    this.values = [];
  }

  bind(...values) {
    this.values = values;
    return this;
  }

  first() {
    return this.database.execute(this, 'first');
  }

  run() {
    return this.database.execute(this, 'run');
  }

  all() {
    return this.database.execute(this, 'all');
  }
}

class FakeD1 {
  constructor({schema = true} = {}) {
    this.schema = schema;
    this.setupLocked = false;
    this.users = new Map();
    this.sessions = new Map();
    this.lastChanges = 0;
    this.failNextSetup = false;
    this.batchQueue = Promise.resolve();
  }

  prepare(sql) {
    return new Statement(this, sql);
  }

  snapshot() {
    return {
      setupLocked: this.setupLocked,
      users: new Map([...this.users].map(([key, value]) => [key, {...value}])),
      sessions: new Map([...this.sessions].map(([key, value]) => [key, {...value}])),
      lastChanges: this.lastChanges,
    };
  }

  restore(snapshot) {
    Object.assign(this, snapshot);
  }

  batch(statements) {
    const executeBatch = async () => {
      this.requireSchema();
      const snapshot = this.snapshot();
      try {
        const results = [];
        for (const statement of statements) results.push(await this.execute(statement, 'run'));
        return results;
      } catch (error) {
        this.restore(snapshot);
        throw error;
      }
    };
    const result = this.batchQueue.then(executeBatch, executeBatch);
    this.batchQueue = result.catch(() => {});
    return result;
  }

  requireSchema() {
    if (!this.schema) throw new Error('D1_ERROR: no such table: users');
  }

  findUserByName(username) {
    return [...this.users.values()].find(user => user.username.toLowerCase() === String(username).toLowerCase());
  }

  async execute(statement, mode) {
    this.requireSchema();
    const {sql, values} = statement;

    if (sql === 'SELECT COUNT(*) AS n FROM users') return {n: this.users.size};
    if (sql.startsWith('SELECT u.* FROM sessions s JOIN users u')) {
      const [token, now] = values;
      const saved = this.sessions.get(token);
      return saved && saved.expires_at > now ? {...this.users.get(saved.user_id)} : null;
    }
    if (sql === 'SELECT * FROM users WHERE username=? COLLATE NOCASE') return this.findUserByName(values[0]) || null;
    if (sql === 'SELECT * FROM users WHERE id=?') return this.users.get(values[0]) || null;
    if (sql.startsWith('SELECT id,username,display_name,role,must_change_password FROM users')) {
      return {results: [...this.users.values()].sort((a, b) => a.display_name.localeCompare(b.display_name))};
    }
    if (sql === 'INSERT OR IGNORE INTO setup_lock(id) VALUES(1)') {
      this.lastChanges = this.setupLocked ? 0 : 1;
      this.setupLocked = true;
      return {meta: {changes: this.lastChanges}};
    }
    if (sql.startsWith('INSERT INTO users') && sql.includes('WHERE changes()=1')) {
      if (this.failNextSetup) {
        this.failNextSetup = false;
        throw new Error('simulated D1 write failure');
      }
      if (this.lastChanges !== 1) return {meta: {changes: 0}};
      this.insertUser(values, 0);
      this.lastChanges = 1;
      return {meta: {changes: 1}};
    }
    if (sql.startsWith('INSERT INTO sessions') && sql.includes('WHERE changes()=1')) {
      if (this.lastChanges !== 1) return {meta: {changes: 0}};
      const [id, user_id, expires_at] = values;
      this.sessions.set(id, {id, user_id, expires_at});
      this.lastChanges = 1;
      return {meta: {changes: 1}};
    }
    if (sql === 'INSERT INTO sessions(id,user_id,expires_at) VALUES(?,?,?)') {
      const [id, user_id, expires_at] = values;
      this.sessions.set(id, {id, user_id, expires_at});
      return {meta: {changes: 1}};
    }
    if (sql.startsWith('INSERT INTO users')) {
      this.insertUser(values, 1);
      return {meta: {changes: 1}};
    }
    if (sql.startsWith('UPDATE users SET salt=?,password_hash=?,must_change_password=0')) {
      const [salt, password_hash, id] = values;
      const user = this.users.get(id);
      if (!user) return {meta: {changes: 0}};
      Object.assign(user, {salt, password_hash, must_change_password: 0});
      return {meta: {changes: 1}};
    }
    if (sql.startsWith('UPDATE users SET salt=?,password_hash=?,must_change_password=1')) {
      const [salt, password_hash, id] = values;
      const user = this.users.get(id);
      if (!user) return {meta: {changes: 0}};
      Object.assign(user, {salt, password_hash, must_change_password: 1});
      return {meta: {changes: 1}};
    }
    if (sql === 'DELETE FROM sessions WHERE user_id=?') {
      let count = 0;
      for (const [key, session] of this.sessions) if (session.user_id === values[0]) {this.sessions.delete(key); count++;}
      return {meta: {changes: count}};
    }
    if (sql === 'DELETE FROM sessions WHERE id=?') {
      return {meta: {changes: this.sessions.delete(values[0]) ? 1 : 0}};
    }
    throw new Error(`Unsupported fake D1 ${mode} statement: ${sql}`);
  }

  insertUser(values, must_change_password) {
    const [id, username, display_name, role, salt, password_hash] = values;
    if (this.findUserByName(username)) throw new Error('UNIQUE constraint failed: users.username');
    this.users.set(id, {id, username, display_name, role, salt, password_hash, must_change_password});
  }
}

function request(path, {body, cookie} = {}) {
  const headers = {};
  if (body) headers['Content-Type'] = 'application/json';
  if (cookie) headers.Cookie = cookie;
  return new Request(`https://example.test${path}`, {
    method: body ? 'POST' : 'GET',
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
}

async function api(db, path, options) {
  return worker.fetch(request(path, options), {DB: db});
}

async function withoutExpectedErrorLog(action) {
  const originalError = console.error;
  console.error = () => {};
  try {
    return await action();
  } finally {
    console.error = originalError;
  }
}

function sessionCookie(response) {
  return response.headers.get('Set-Cookie').split(';', 1)[0];
}

async function setup(db, username = 'admin') {
  return api(db, '/api/auth/setup', {body: {username, display_name: 'Administrator', password: 'correct horse battery staple'}});
}

test('both public hostnames serve the homepage at root and retain direct studio access', async () => {
  for (const host of ['lms.hudsongetaways.com', 'asl-video-eval.bronxfragrance.workers.dev']) {
    for (const [path, expected] of [['/', '/lms.html'], ['/?source=home', '/lms.html'], ['/login/', '/lms.html'], ['/index.html', '/index.html'], ['/student', '/index.html']]) {
      let requestedUrl;
      const response = await worker.fetch(new Request(`https://${host}${path}`), {
        ASSETS: {fetch: async request => {requestedUrl = new URL(request.url); return new Response('asset');}},
      });
      assert.equal(response.status, 200);
      assert.equal(requestedUrl.pathname, expected);
      assert.equal(requestedUrl.hostname, host);
    }
  }
});

test('administrator setup stays within the Cloudflare PBKDF2 limit and creates a usable session', async () => {
  const db = new FakeD1();
  observedIterations.length = 0;
  maximumIterations = 100000;

  const response = await setup(db);
  assert.equal(response.status, 201);
  assert.match(response.headers.get('Set-Cookie'), /Max-Age=604800/);
  assert.match(response.headers.get('Set-Cookie'), /HttpOnly/);
  assert.match(response.headers.get('Set-Cookie'), /Secure/);
  assert.deepEqual(observedIterations, [100000]);
  assert.equal(db.users.size, 1);
  assert.equal(db.sessions.size, 1);

  const status = await api(db, '/api/auth/status', {cookie: sessionCookie(response)});
  assert.equal(status.status, 200);
  assert.deepEqual(await status.json(), {
    setup_required: false,
    user: {id: [...db.users.keys()][0], username: 'admin', display_name: 'Administrator', role: 'admin', must_change_password: false},
  });

  const logout = await api(db, '/api/auth/logout', {cookie: sessionCookie(response), body: {}});
  assert.equal(logout.status, 204);
  assert.match(logout.headers.get('Set-Cookie'), /^still_session=;.*Max-Age=0/);
  assert.equal(db.sessions.size, 0);
  assert.equal((await (await api(db, '/api/auth/status', {cookie: sessionCookie(response)})).json()).user, null);
});

test('concurrent setup requests create exactly one administrator', async () => {
  const db = new FakeD1();
  const [first, second] = await Promise.all([setup(db, 'first'), setup(db, 'second')]);
  assert.deepEqual([first.status, second.status].sort(), [201, 409]);
  assert.equal(db.users.size, 1);
  assert.equal(db.sessions.size, 1);
  assert.equal((await (first.status === 409 ? first : second).json()).error, 'Setup already completed.');
});

test('a failed setup batch rolls back the lock and permits retry', async () => {
  const db = new FakeD1();
  db.failNextSetup = true;
  const failed = await withoutExpectedErrorLog(() => setup(db));
  assert.equal(failed.status, 500);
  assert.equal((await failed.json()).error, 'Database request failed.');
  assert.equal(db.setupLocked, false);
  assert.equal(db.users.size, 0);
  assert.equal(db.sessions.size, 0);

  const retried = await setup(db);
  assert.equal(retried.status, 201);
  assert.equal(db.users.size, 1);
});

test('login, account creation, password changes, resets, and duplicate usernames use the shared hash settings', async () => {
  const db = new FakeD1();
  observedIterations.length = 0;
  const setupResponse = await setup(db);
  const adminCookie = sessionCookie(setupResponse);

  const created = await api(db, '/api/admin/users', {cookie: adminCookie, body: {username: 'student', display_name: 'Student', role: 'student', password: 'temporary password'}});
  assert.equal(created.status, 201);
  const studentId = (await created.json()).id;

  const duplicate = await api(db, '/api/admin/users', {cookie: adminCookie, body: {username: 'STUDENT', display_name: 'Other', role: 'student', password: 'temporary password'}});
  assert.equal(duplicate.status, 409);
  assert.equal((await duplicate.json()).error, 'Username already exists.');

  const login = await api(db, '/api/auth/login', {body: {username: 'student', password: 'temporary password'}});
  assert.equal(login.status, 200);
  const studentCookie = sessionCookie(login);

  const changed = await api(db, '/api/auth/change-password', {cookie: studentCookie, body: {current_password: 'temporary password', password: 'student replacement'}});
  assert.equal(changed.status, 200);
  const newLogin = await api(db, '/api/auth/login', {body: {username: 'student', password: 'student replacement'}});
  assert.equal(newLogin.status, 200);

  const reset = await api(db, '/api/admin/reset-password', {cookie: adminCookie, body: {user_id: studentId, password: 'administrator reset'}});
  assert.equal(reset.status, 200);
  const resetLogin = await api(db, '/api/auth/login', {body: {username: 'student', password: 'administrator reset'}});
  assert.equal(resetLogin.status, 200);
  assert.ok(observedIterations.length >= 8);
  assert.ok(observedIterations.every(iterations => iterations === 100000));
});

test('configuration, schema, and hashing failures return distinct actionable errors', async () => {
  const missingBinding = await worker.fetch(request('/api/auth/status'), {});
  assert.equal(missingBinding.status, 503);
  assert.match((await missingBinding.json()).error, /binding DB is not configured/);

  const missingSchema = await withoutExpectedErrorLog(() => setup(new FakeD1({schema: false})));
  assert.equal(missingSchema.status, 503);
  assert.match((await missingSchema.json()).error, /Apply the D1 migrations/);

  maximumIterations = 99999;
  const hashingFailure = await withoutExpectedErrorLog(() => setup(new FakeD1()));
  maximumIterations = 100000;
  assert.equal(hashingFailure.status, 500);
  assert.equal((await hashingFailure.json()).error, 'Password processing failed. Please try again.');
});
