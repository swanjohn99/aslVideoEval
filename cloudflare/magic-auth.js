import {HttpError} from './lms.js';
import {configuredOrigin,digest,random,normalizeEmail,limit,emailAccount,establishSession} from './auth-shared.js';
import {sendMagicEmail} from './ses-email.js';

export async function handleMagicAuth(request,env,path) {
  const origin=configuredOrigin(request,env),db=env.DB;
  if(path==='/api/auth/magic/request' && request.method==='POST') {
    const body=await request.json(),email=normalizeEmail(body.email);
    await limit(db,'magic-ip',request.headers.get('CF-Connecting-IP') || 'unknown',12);
    await limit(db,'magic-email',email,5);
    if(!env.AWS_ACCESS_KEY_ID || !env.AWS_SECRET_ACCESS_KEY || !env.AWS_SES_REGION || !env.SES_FROM_EMAIL)
      throw new HttpError('Magic links are not configured yet.',503);
    const token=random(),hash=await digest(token),now=Date.now();
    await db.prepare('DELETE FROM magic_links WHERE expires_at<=?').bind(now).run();
    await db.prepare('INSERT INTO magic_links(token_hash,email,expires_at,created_at) VALUES(?,?,?,?)')
      .bind(hash,email,now+600000,now).run();
    try {await sendMagicEmail(env,email,`${origin}/api/auth/magic/verify?token=${encodeURIComponent(token)}`);}
    catch(error) {await db.prepare('DELETE FROM magic_links WHERE token_hash=?').bind(hash).run();throw error;}
    return Response.json({message:'If this email can receive messages, a sign-in link has been sent.'},{headers:{'Cache-Control':'no-store'}});
  }
  if(path==='/api/auth/magic/verify' && request.method==='GET') {
    const token=new URL(request.url).searchParams.get('token') || '';
    if(!/^[a-zA-Z0-9_-]{40,80}$/.test(token)) throw new HttpError('This link is invalid or expired.',400);
    // Explicit confirmation avoids email-security scanners consuming links by GET.
    const html=`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer">
      <meta name="viewport" content="width=device-width,initial-scale=1"><title>ClipResponse sign in</title></head>
      <body style="font:16px system-ui;max-width:30rem;margin:5rem auto;padding:1rem">
      <h1>Sign in to ClipResponse</h1><p>Confirm that you want to sign in on this device.</p>
      <form action="/api/auth/magic/verify" method="POST">
      <input type="hidden" name="token" value="${token}"><button type="submit" style="padding:.8rem 1.5rem">Sign in</button>
      </form></body></html>`;
    return new Response(html,{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"}});
  }
  if(path==='/api/auth/magic/verify' && request.method==='POST') {
    const input=await request.formData();
    const token=String(input.get('token')||'');
    if(!/^[a-zA-Z0-9_-]{40,80}$/.test(token)) throw new HttpError('This link is invalid or expired.',400);
    const record=await db.prepare('DELETE FROM magic_links WHERE token_hash=? RETURNING *').bind(await digest(token)).first();
    if(!record || record.expires_at<=Date.now()) throw new HttpError('This link is invalid or expired.',400);
    const user=await emailAccount(db,record.email);
    return establishSession(db,user,request);
  }
  throw new HttpError('Unknown magic-link route.',404);
}
