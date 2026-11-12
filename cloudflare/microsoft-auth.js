import {HttpError} from './lms.js';
import {configuredOrigin,random,digest,cookie,authCookie,normalizeEmail,limit,establishSession,emailAccount,b64} from './auth-shared.js';
const stateCookie='__Host-still_microsoft_state',callback='/api/auth/microsoft/callback';
const decode=value=>Uint8Array.from(atob(value.replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-value.length%4)%4)),x=>x.charCodeAt(0));
function configuration(request,env) {
  const origin=configuredOrigin(request,env);
  if(!env.MICROSOFT_CLIENT_ID || !env.MICROSOFT_CLIENT_SECRET) throw new HttpError('Microsoft sign-in is not configured yet.',503);
  const tenant=env.MICROSOFT_TENANT_ID || 'organizations';
  if(!/^(common|organizations|consumers|[0-9a-fA-F-]{36})$/.test(tenant)) throw new HttpError('Invalid Microsoft tenant configuration.',503);
  return {origin,tenant,redirect:origin+callback};
}
async function verifyMicrosoft(token,clientId,nonce) {
  try {
    const parts=String(token||'').split('.');
    if(parts.length!==3)throw Error('JWT');
    const head=JSON.parse(new TextDecoder().decode(decode(parts[0])));
    const claims=JSON.parse(new TextDecoder().decode(decode(parts[1])));
    if(head.alg!=='RS256'||!head.kid||!claims.tid||!claims.sub)throw Error('Claims');
    const issuer=`https://login.microsoftonline.com/${claims.tid}/v2.0`;
    if(!/^[0-9a-fA-F-]{36}$/.test(claims.tid)||claims.iss!==issuer||claims.aud!==clientId||
      claims.nonce!==nonce||!Number.isFinite(claims.exp)||claims.exp<=Date.now()/1000||
      !Number.isFinite(claims.iat)||claims.iat>Date.now()/1000+60||claims.iat<Date.now()/1000-3600)throw Error('Claims');
    const metadata=await fetch(`https://login.microsoftonline.com/${claims.tid}/v2.0/.well-known/openid-configuration`,{redirect:'manual'});
    if(!metadata.ok)throw Error('Metadata');
    const doc=await metadata.json();
    // Hardcoded Microsoft endpoint; never trust a token-provided JWK URL.
    if(doc.issuer!==issuer||!doc.jwks_uri?.startsWith('https://login.microsoftonline.com/'))throw Error('Issuer');
    const jwksResponse=await fetch(doc.jwks_uri,{redirect:'manual'});
    if(!jwksResponse.ok)throw Error('Keys');
    const keys=await jwksResponse.json();
    const jwk=keys.keys?.find(k=>k.kid===head.kid&&k.kty==='RSA'&&(!k.use||k.use==='sig'));
    if(!jwk)throw Error('Key');
    const key=await crypto.subtle.importKey('jwk',jwk,{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['verify']);
    if(!await crypto.subtle.verify('RSASSA-PKCS1-v1_5',key,decode(parts[2]),new TextEncoder().encode(parts[0]+'.'+parts[1])))throw Error('Signature');
    // Email claims are not proof of mailbox ownership in Microsoft Entra ID.
    // Do not use email to silently link to an existing account.
    const email=normalizeEmail(claims.email || claims.preferred_username);
    return {issuer,subject:claims.sub,email,name:String(claims.name||email).slice(0,200),tid:claims.tid};
  }catch{throw new HttpError('Microsoft could not verify this sign-in.',401);}
}
export async function handleMicrosoftAuth(request,env,path) {
  if(request.method!=='GET'||!['/api/auth/microsoft/start',callback].includes(path))throw new HttpError('Unknown Microsoft route.',404);
  const {tenant,redirect}=configuration(request,env),db=env.DB,url=new URL(request.url);
  if(path.endsWith('/start')) {
    await limit(db,'microsoft-ip',request.headers.get('CF-Connecting-IP')||'unknown',60);
    const state=random(),verifier=random()+random(),nonce=random(),now=Date.now();
    await db.prepare('DELETE FROM oauth_states WHERE expires_at<=?').bind(now).run();
    await db.prepare('INSERT INTO oauth_states(state_hash,verifier,nonce,expires_at) VALUES(?,?,?,?)')
      .bind(await digest(state),verifier,nonce,now+600000).run();
    const auth=new URL(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`);
    auth.search=new URLSearchParams({client_id:env.MICROSOFT_CLIENT_ID,response_type:'code',redirect_uri:redirect,
      scope:'openid profile email',response_mode:'query',state,nonce,code_challenge:await digest(verifier),
      code_challenge_method:'S256'}).toString();
    return new Response(null,{status:302,headers:{Location:auth.href,'Set-Cookie':authCookie(stateCookie,state),'Cache-Control':'no-store'}});
  }
  const state=url.searchParams.get('state');
  if(!state || state!==cookie(request,stateCookie))throw new HttpError('Sign-in request expired or invalid.',400);
  const record=await db.prepare('DELETE FROM oauth_states WHERE state_hash=? RETURNING *').bind(await digest(state)).first();
  if(!record||record.expires_at<=Date.now())throw new HttpError('Sign-in request expired or invalid.',400);
  if(url.searchParams.has('error'))return Response.redirect(new URL('/login?error=microsoft_cancelled',request.url),302);
  const code=url.searchParams.get('code');
  if(!code)throw new HttpError('Microsoft sign-in did not return a code.',400);
  let tokens;
  try {
    const response=await fetch(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`,{
      method:'POST',redirect:'manual',headers:{'Content-Type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({client_id:env.MICROSOFT_CLIENT_ID,client_secret:env.MICROSOFT_CLIENT_SECRET,
        code,redirect_uri:redirect,grant_type:'authorization_code',code_verifier:record.verifier})});
    if(!response.ok)throw Error('Token');
    tokens=await response.json();
  }catch{throw new HttpError('Microsoft sign-in could not finish.',401);}
  const identity=await verifyMicrosoft(tokens.id_token,env.MICROSOFT_CLIENT_ID,record.nonce);
  if(/^[0-9a-fA-F-]{36}$/.test(tenant)&&identity.tid.toLowerCase()!==tenant.toLowerCase())throw new HttpError('Wrong Microsoft tenant.',403);
  let linked=await db.prepare('SELECT user_id FROM microsoft_identities WHERE issuer=? AND subject=?').bind(identity.issuer,identity.subject).first();
  let user;
  if(linked) {
    user=await db.prepare('SELECT * FROM users WHERE id=?').bind(linked.user_id).first();
    if(!user)throw new HttpError('Linked account is missing.',409);
  } else {
    const existing=await db.prepare('SELECT * FROM users WHERE email=? COLLATE NOCASE').bind(identity.email).first();
    if(existing)throw new HttpError('An account already uses this email. Sign in using its original method.',409);
    user=await emailAccount(db,identity.email,identity.name);
    await db.prepare('INSERT INTO microsoft_identities(issuer,subject,user_id) VALUES(?,?,?)').bind(identity.issuer,identity.subject,user.id).run();
  }
  const response=await establishSession(db,user,request);
  response.headers.append('Set-Cookie',authCookie(stateCookie,'',0));
  return response;
}
