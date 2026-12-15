// Shared wire contract: SHA-256 of UTF-8 JSON for the sorted, unique ID list.
// The browser prepares the canonical set; the server verifies it before use.
/** @param {unknown} id @returns {id is string} */
export const validClassAssetId=id=>typeof id==='string'&&id.length>0&&id.length<=128;

/** @param {unknown} ids @returns {string[]} */
export function canonicalClassAssetIds(ids){
  return [...new Set((Array.isArray(ids)?ids:[]).filter(validClassAssetId))].sort();
}

/** @param {unknown} ids @returns {boolean} */
export function isCanonicalClassAssetIds(ids){
  return Array.isArray(ids)&&ids.every((id,i)=>validClassAssetId(id)&&(i===0||ids[i-1]<id));
}

/** @param {readonly string[]} ids @returns {Promise<string>} */
export async function classAssetSetDigest(ids){
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(ids)));
  return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
}
