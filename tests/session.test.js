import test from 'node:test';
import assert from 'node:assert/strict';
import {actorFor, deleteSession, sessionCookie, sessionToken} from '../cloudflare/session.js';

test('shared sessions preserve cookie attributes and parse valid session tokens', () => {
  assert.equal(sessionCookie('abc-123'), 'still_session=abc-123; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=604800');
  assert.equal(sessionCookie('', 0), 'still_session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0');
  assert.equal(sessionToken(new Request('https://still.test', {headers: {Cookie: 'other=1; still_session=abc-123; last=2'}})), 'abc-123');
  assert.equal(sessionToken(new Request('https://still.test', {headers: {Cookie: 'still_session=INVALID'}})), null);
});

test('shared sessions load active actors and delete the request session', async () => {
  const calls = [];
  const actor = {id: 'user-1'};
  const db = {prepare(sql) {
    const call = {sql, values: []}; calls.push(call);
    return {bind(...values) {call.values = values; return this;}, first: async () => actor, run: async () => ({success: true})};
  }};
  const request = new Request('https://still.test', {headers: {Cookie: 'still_session=abc-123'}});
  assert.equal(await actorFor(request, db), actor);
  assert.equal(calls[0].values[0], 'abc-123');
  assert.equal(Number.isFinite(calls[0].values[1]), true);
  assert.equal(await deleteSession(request, db), 'abc-123');
  assert.equal(calls[1].sql, 'DELETE FROM sessions WHERE id=?');
  assert.deepEqual(calls[1].values, ['abc-123']);
});

test('shared sessions skip database work when no token is present', async () => {
  const db = {prepare() { throw new Error('database should not be called'); }};
  const request = new Request('https://still.test');
  assert.equal(await actorFor(request, db), null);
  assert.equal(await deleteSession(request, db), null);
});
