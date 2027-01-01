import {DatabaseSync} from 'node:sqlite';
import {readFileSync, readdirSync} from 'node:fs';
import {gzipSync, gunzipSync} from 'node:zlib';
import {handleClasses} from '../../cloudflare/classes-data/routes.js';
import {saveTeacherClass} from '../../cloudflare/class-blobs.js';
import {validateSingleClass, definitionRevision} from '../../shared/classes-data/model.js';
import {projectStudentClass} from '../../shared/classes-data/class-projection.js';

export const now = 1_900_000_000_000;
export const origin = 'https://authorization.example.invalid';
export const gzip = value => new Uint8Array(gzipSync(JSON.stringify(value)));
export const decode = bytes => JSON.parse(gunzipSync(bytes).toString('utf8'));

export function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  t.mock.method(Date, 'now', () => now);
  const directory = new URL('../../migrations-personal/', import.meta.url);
  for (const file of readdirSync(directory).filter(name => name.endsWith('.sql')).sort()) db.exec(readFileSync(new URL(file, directory), 'utf8'));
  db.exec('PRAGMA foreign_keys=ON');
  const statement = (sql, params = []) => ({
    bind: (...values) => statement(sql, values),
    all: async () => ({results: db.prepare(sql).all(...params)}),
    first: async () => db.prepare(sql).get(...params) ?? null,
    run: async () => ({meta: {changes: Number(db.prepare(sql).run(...params).changes)}}),
    sql, params
  });
  const env = {APP_ORIGIN: origin, CLASSES_DATA_ENABLED: '1', DB: {
    prepare: sql => statement(sql),
    batch: async statements => {
      db.exec('BEGIN IMMEDIATE');
      try {
        const results = [];
        for (const entry of statements) {
          const query = db.prepare(entry.sql);
          results.push(/^\s*(SELECT|WITH)\b/i.test(entry.sql)
            ? {results: query.all(...entry.params), meta: {changes: 0}}
            : {meta: {changes: Number(query.run(...entry.params).changes)}});
        }
        db.exec('COMMIT');
        return results;
      } catch (error) { db.exec('ROLLBACK'); throw error; }
    }
  }};
  const users = {};
  for (const id of ['teacher', 'other-teacher', 'alice', 'bob', 'excluded', 'removed']) {
    const email = id + '@example.invalid';
    db.prepare('INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at) VALUES(?,?,?,?,?,?,?)').run(id, email, id, 'salt', 'hash', now, now);
    users[id] = {id, email, display_name: id, studio_view: id.includes('teacher') ? 'teaching' : 'participating', onboarding_pending: 0};
  }
  const call = (path, user = users.alice, {method = 'GET', body} = {}) => {
    const url = new URL('/api/classes-data' + path, origin);
    const headers = new Headers();
    if (body !== undefined) { headers.set('Content-Type', 'application/json'); headers.set('Origin', origin); }
    return handleClasses(new Request(url, {method, headers, body: body === undefined ? undefined : JSON.stringify(body)}), env, user, url.pathname);
  };
  const enroll = id => db.prepare('INSERT INTO class_blob_memberships(id,class_id,email,user_id,created_at) VALUES(?,?,?,?,?)').run('member-' + id, 'course', users[id].email, id, now);
  // Include all durable student/teacher work bytes and request/revision metadata.
  const snapshot = () => ['assignment_response_blobs', 'lesson_student_comment_blobs', 'lesson_teacher_comment_blobs'].map(table => ({table, rows: db.prepare('SELECT * FROM ' + table + ' ORDER BY 1,2').all()}));
  return {db, env, users, call, enroll, snapshot};
}

const DAY_MS = 86_400_000;

export async function assignment(overrides = {}) {
  const id = overrides.id || 'original';
  const item = {
    id,
    type: 'assignment',
    title: 'Introduce yourself',
    publication_state: 'published',
    starts_at: now - DAY_MS,
    ends_at: now + 30 * DAY_MS,
    closes_at: null,
    close_origin: null,
    grace_days: 0,
    group_id: id,
    version: 1,
    predecessor_id: null,
    comments: [{
      id: `c-inst-${id}`,
      owner: {scope: 'class', classId: 'course', itemId: id},
      authorId: 'teacher',
      authorRole: 'teacher',
      purpose: 'instruction',
      content: {richText: [{type: 'p', children: [{type: 'text', text: 'Original instructions'}]}], videos: []},
      status: 'published',
      parentId: null,
      videoInstanceId: null,
      timestampMs: null,
      createdAt: 1000,
      updatedAt: 1000
    }],
    assessment: {type: 'submission', response_mode: 'written', continuous_recording: false, timed_recording: false, time_limit_seconds: null, max_attempts: null},
    ...overrides
  };
  item.definition_revision = await definitionRevision(item);
  return item;
}

export const courseFor = item => ({id: 'course', title: 'ASL', timezone: 'UTC', deadline_time: '23:59', revision: 1, tags: [], favorite: false, publication_state: 'published', starts_at: now - DAY_MS, ends_at: now + 30 * DAY_MS, units: [{id: 'unit', title: 'Greetings', publication_state: 'published', starts_at: now - DAY_MS, ends_at: now + 30 * DAY_MS, items: [item]}]});

export async function saveCourse(env, course, {base = 0, saveId = 'initial', sync_ops = null, teacher = 'teacher'} = {}) {
  const prepared = structuredClone(course);
  for (const unit of prepared.units || []) {
    for (const item of unit.items || []) {
      for (const rec of [...(item.comments || []), ...(item.annotations || [])]) {
        if (rec?.owner?.scope === 'class') rec.owner = {...rec.owner, classId: prepared.id, itemId: item.id};
      }
      if (item.type === 'assignment') item.definition_revision = await definitionRevision(item);
    }
  }
  const normalized = await validateSingleClass({...prepared, revision: base + 1}, {validateSchedule: false});
  return saveTeacherClass(env.DB, teacher, prepared.id, {base_revision: base, save_id: saveId, active: 1, teacher_data: gzip(normalized), student_data: gzip(projectStudentClass(normalized)), student_asset_ids: [], sync_ops}, now);
}

export const submission = (item, request = 'submit-once', revision = 0, text = 'Accepted original signing response') => ({
  class_id: 'course',
  assignment_version: item.definition_revision,
  expected_student_revision: revision,
  client_request_id: request,
  patch: {
    appendComment: {
      id: 'sub-' + request,
      purpose: 'writtenSubmission',
      content: {richText: [{type: 'p', children: [{type: 'text', text}]}], videos: []},
      parentId: null,
      videoInstanceId: null,
      timestampMs: null
    }
  }
});
