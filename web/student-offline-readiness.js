// A green offline badge is a claim about the currently eligible student media,
// not about network reachability or merely having issued download requests.
// Refuse to claim readiness if any required video lacks cached bytes or a
// signed, current offline permission for the signed-in account.
export async function checkStudentOfflineReadiness({
  storage, assetIds = [], now = () => Date.now(),
} = {}) {
  if (!storage?.isAutomaticMediaAllowed || !storage?.offlineMediaReadiness)
    return {ready:false, count:0, expiresAt:null};
  const eligible=[...new Set(assetIds)].filter(id =>
    typeof id==='string' && id && storage.isAutomaticMediaAllowed(id));
  if (!eligible.length) return {ready:false, count:0, expiresAt:null};
  let earliest=Infinity;
  for (const id of eligible) {
    const permission=await storage.offlineMediaReadiness(id);
    if (!permission?.expiresAt || permission.expiresAt<=now())
      return {ready:false,count:eligible.length,expiresAt:null};
    earliest=Math.min(earliest,permission.expiresAt);
  }
  return {ready:earliest>now(),count:eligible.length,expiresAt:earliest};
}
