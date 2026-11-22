// Browser-side verification of D1-authorized, server-signed offline access.
// Key trust is bootstrapped through the authenticated HTTPS permission endpoint,
// never by a grant loaded from untrusted local storage while offline.
const SIGNED_FIELDS=['accountId','assetId','version','issuedAt','expiresAt'];
const algorithm={name:'ECDSA',namedCurve:'P-256'};
const encoder=new TextEncoder();

function signedMessage(grant) {
  return encoder.encode(JSON.stringify(Object.fromEntries(SIGNED_FIELDS.map(key=>[key,grant[key]]))));
}
function decodeBase64url(value) {
  if (typeof value!=='string' || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('Invalid offline grant signature.');
  const padded=value.replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-value.length%4)%4);
  return Uint8Array.from(atob(padded),x=>x.charCodeAt(0));
}
function samePublicKey(a,b) {
  return !!a && !!b && a.kty==='EC' && b.kty==='EC' && a.crv==='P-256' &&
    b.crv==='P-256' && a.x===b.x && a.y===b.y;
}
export function createOfflineMediaGrantStore({
  storage=globalThis.localStorage, subtle=globalThis.crypto?.subtle,
  origin=globalThis.location?.origin || 'clipresponse',
} = {}) {
  const keyPrefix='clipresponse-offline-grant:'+origin+':';
  const trustedKey='clipresponse-offline-public-key:'+origin;
  function grantKey({accountId,assetId,version}) {
    if (![accountId,assetId,version].every(value=>typeof value==='string'&&value))
      throw new Error('Offline grant is missing an asset identity.');
    return keyPrefix+JSON.stringify([accountId,assetId,version]);
  }
  async function verify(grant,info,{online=false}={}) {
    if (!grant || !subtle || !storage || !grant.signature) return false;
    if (String(grant.accountId)!==info.accountId || String(grant.assetId)!==info.assetId ||
        String(grant.version)!==info.version) return false;
    const issued=Number(grant.issuedAt), expires=Number(grant.expiresAt);
    if (!Number.isSafeInteger(issued) || !Number.isSafeInteger(expires) ||
        expires<=issued || expires-issued>86400000) return false;
    let pinned;
    try {pinned=JSON.parse(storage.getItem(trustedKey) || 'null');} catch {return false;}
    if (!online && !samePublicKey(pinned,grant.publicKey)) return false;
    const key=online ? grant.publicKey : pinned;
    if (!samePublicKey(key,grant.publicKey)) return false;
    try {
      const publicKey=await subtle.importKey('jwk',key,algorithm,false,['verify']);
      const valid=await subtle.verify({name:'ECDSA',hash:'SHA-256'},publicKey,
        decodeBase64url(grant.signature),signedMessage(grant));
      if (valid && online && !samePublicKey(pinned,key)) storage.setItem(trustedKey,JSON.stringify(key));
      return valid;
    } catch {return false;}
  }
  return {
    async saveGrant({grant,...info}) {
      // Only HTTPS-authorized responses may establish or rotate the pinned key.
      if (!await verify(grant,info,{online:true})) return;
      storage.setItem(grantKey(info),JSON.stringify(grant));
    },
    async loadGrant(info) {
      try {return JSON.parse(storage.getItem(grantKey(info))||'null');}
      catch {return null;}
    },
    async verifyOfflineGrant(grant,asset) {
      const info={accountId:String(grant?.accountId||''),assetId:String(asset?.assetId||asset?.id||''),
        version:String(asset?.version||asset?.sourceKey||'')};
      // The playback manager independently checks account and version against
      // its current source before this verifier is called.
      return verify(grant,info);
    },
  };
}
