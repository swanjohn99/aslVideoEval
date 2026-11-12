import {HttpError} from './lms.js';
import {sessionCookie} from './session.js';
import {safeNext} from './app-auth.js';

export const b64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const digest = async value => b64(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
export const random = () => b64(crypto.getRandomValues(new Uint8Array(32)));
export const normalizeEmail = value => {
  const email = String(value || '').trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError('Enter a valid email address.', 400);
  return email;
};
export function configuredOrigin(request, env) {
  if (!env.APP_ORIGIN) throw new HttpError('Sign-in origin is not configured.', 503);
  const origin = new URL(env.APP_ORIGIN);
  if (origin.protocol !== 'https:' || origin.origin !== new URL(request.url).origin) throw new HttpError('Open the configured app address to sign in.', 400);
  return origin.origin;
}
export async function limit(db, scope, identifier, max = 5) {
  const subject = await digest(identifier), window = Math.floor(Date.now() / 3600000) * 3600000;
  const record = await db.prepare(`INSERT INTO rate_limits(scope,subject,window_start,count) VALUES(?,?,?,1)
    ON CONFLICT(scope,subject,window_start) DO UPDATE SET count=count+1 RETURNING count`).bind(scope,subject,window).first();
  if (record.count > max) throw new HttpError('Too many requests. Please try again later.', 429);
}
export async function establishSession(db, user, request, next = '/studio') {
  const session = crypto.randomUUID(), now = Date.now();
  await db.batch([
    db.prepare('UPDATE class_memberships SET user_id=? WHERE email=? COLLATE NOCASE AND user_id IS NULL').bind(user.id, user.email),
    db.prepare('INSERT INTO sessions(id,user_id,expires_at) VALUES(?,?,?)').bind(session,user.id,now+7*86400000),
  ]);
  const headers = new Headers({'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
  headers.append('Set-Cookie',sessionCookie(session));
  headers.set('Location',new URL(safeNext(next) || '/studio',request.url).href);
  return new Response(null,{status:302,headers});
}
export async function emailAccount(db, email, displayName) {
  let user = await db.prepare('SELECT * FROM users WHERE email=? COLLATE NOCASE').bind(email).first();
  if (!user) {
    const id=crypto.randomUUID(), now=Date.now();
    await db.prepare(`INSERT INTO users(id,email,display_name,salt,password_hash,email_verified_at,created_at)
      VALUES(?,?,?,'','',?,?)`).bind(id,email,(displayName || email).slice(0,200),now,now).run();
    user=await db.prepare('SELECT * FROM users WHERE id=?').bind(id).first();
  }
  return user;
}
export function cookie(request,name) {
  const match=request.headers.get('Cookie')?.split(';').map(x=>x.trim()).find(x=>x.startsWith(name+'='));
  return match?.slice(name.length+1) || '';
}
export function authCookie(name,value,maxAge=600) {
  return `${name}=${value}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAge}`;
}
