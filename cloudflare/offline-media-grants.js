// D1-backed asymmetric signing key: generated on first use and never sent to
// clients. An online permission decision can be proven offline for at most 24h.
const MAX_GRANT_MS = 24 * 60 * 60 * 1000;
const algorithm = {name:'ECDSA',namedCurve:'P-256'};
const encoder = new TextEncoder();

function base64url(bytes) {
  let text = '';
  for (const byte of new Uint8Array(bytes)) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/g,'');
}

export function grantStatement({accountId,assetId,version,issuedAt,expiresAt}) {
  return JSON.stringify({accountId,assetId,version,issuedAt,expiresAt});
}

async function signingKeys(db, subtle = crypto.subtle) {
  let row = await db.prepare('SELECT private_jwk,public_jwk FROM offline_media_signing_keys WHERE id=1').first();
  if (!row) {
    const pair = await subtle.generateKey(algorithm,true,['sign','verify']);
    const [privateJwk,publicJwk] = await Promise.all([
      subtle.exportKey('jwk',pair.privateKey), subtle.exportKey('jwk',pair.publicKey)]);
    // Concurrent first requests may generate different pairs. The database
    // decides one winner and all callers reload that same winning pair.
    await db.prepare('INSERT OR IGNORE INTO offline_media_signing_keys(id,private_jwk,public_jwk) VALUES(1,?,?)')
      .bind(JSON.stringify(privateJwk),JSON.stringify(publicJwk)).run();
    row = await db.prepare('SELECT private_jwk,public_jwk FROM offline_media_signing_keys WHERE id=1').first();
  }
  if (!row?.private_jwk || !row?.public_jwk) throw new Error('Offline media signing key was not initialized.');
  return {
    privateKey:await subtle.importKey('jwk',JSON.parse(row.private_jwk),algorithm,false,['sign']),
    publicKey:JSON.parse(row.public_jwk),
  };
}

export async function issueOfflineMediaGrant(db,{accountId,assetId,version}, {
  subtle = crypto.subtle,now = Date.now,
} = {}) {
  if (![accountId,assetId,version].every(x=>typeof x==='string' && x.length && x.length<=256))
    throw new TypeError('Offline grant requires account, asset and version.');
  const {privateKey,publicKey}=await signingKeys(db,subtle);
  const issuedAt=now(), expiresAt=issuedAt+MAX_GRANT_MS;
  const statement=grantStatement({accountId,assetId,version,issuedAt,expiresAt});
  const signature=base64url(await subtle.sign({name:'ECDSA',hash:'SHA-256'},privateKey,encoder.encode(statement)));
  return {accountId,assetId,version,issuedAt,expiresAt,publicKey,signature};
}
