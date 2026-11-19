/**
 * Injected service boundary for lifecycle feature handlers (PRs 2–4).
 * No production route imports this adapter until PR9.
 *
 * @typedef {Object} LifecycleServerServices
 * @property {D1Database} db D1 transaction/batch access
 * @property {(actor:object,assignmentId:string,mode:string)=>Promise<object>} authorizeAssignment
 * @property {(actor:object,reviewKind:string,reviewId:string,mode:string)=>Promise<object>} authorizeReview
 * @property {(assetId:string,actor:object)=>Promise<object|null>} lookupAsset
 * @property {(review:object)=>Promise<string>} reviewFingerprint Existing render/version semantics
 * @property {()=>number} now
 * @property {()=>string} newId
 * @property {(sql:string,...args:any[])=>Promise<object|null>} first
 * @property {(sql:string,...args:any[])=>Promise<object[]>} all
 * @property {(sql:string,...args:any[])=>Promise<object>} run
 * @property {(statements:D1PreparedStatement[])=>Promise<object[]>} batch
 */
export function createLifecycleServerServices({
  db,authorizeAssignment,authorizeReview,lookupAsset,reviewFingerprint,
  now = () => Date.now(),newId = () => crypto.randomUUID()
} = {}) {
  if (!db || typeof db.prepare !== 'function' || typeof db.batch !== 'function') {
    throw new TypeError('Lifecycle service requires D1 prepare and batch.');
  }
  for (const [name,fn] of Object.entries({authorizeAssignment,authorizeReview,lookupAsset,reviewFingerprint,now,newId})) {
    if (typeof fn !== 'function') throw new TypeError('Lifecycle service requires injected ' + name + '.');
  }
  return Object.freeze({
    db,authorizeAssignment,authorizeReview,lookupAsset,reviewFingerprint,now,newId,
    first: (sql,...args) => db.prepare(sql).bind(...args).first(),
    all: async (sql,...args) => (await db.prepare(sql).bind(...args).all()).results,
    run: (sql,...args) => db.prepare(sql).bind(...args).run(),
    batch: statements => db.batch(statements)
  });
}
