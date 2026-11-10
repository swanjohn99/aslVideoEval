export const SESSION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;

export function sessionCookie(token, maxAge = SESSION_MAX_AGE_SECONDS) {
  return `still_session=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAge}`;
}

export function sessionToken(request) {
  return request.headers.get('Cookie')?.match(/(?:^|;\s*)still_session=([a-f0-9-]+)/)?.[1] || null;
}

export async function actorFor(request, db) {
  const token = sessionToken(request);
  if (!token) return null;
  return await db.prepare('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.id=? AND s.expires_at>?')
    .bind(token, Date.now()).first() || null;
}

export async function deleteSession(request, db) {
  const token = sessionToken(request);
  if (token) await db.prepare('DELETE FROM sessions WHERE id=?').bind(token).run();
  return token;
}
