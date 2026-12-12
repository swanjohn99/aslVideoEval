import {DIGEST_ALG} from '../shared/media-fingerprint.js';

// All fragments accepted here are internal static SQL, never request data.
// The caller supplies its existing owner/session/generation fence and logical
// attachment plus receipt statements. Execute the returned statements in ONE
// D1 batch; never execute the statements individually or await R2 in the batch.
export function canonicalResolutionStatements(db, generation, {authority, attach, finish = () => []}) {
  const {id,key,digestAlg,digest,size,now} = generation;
  if (typeof id !== 'string' || !id ||
      typeof key !== 'string' || !/^objects\/[0-9a-f-]{36}$/.test(key) ||
      digestAlg !== DIGEST_ALG || typeof digest !== 'string' ||
      !/^[0-9a-f]{64}$/.test(digest) || !Number.isSafeInteger(size) || size < 1 ||
      !Number.isSafeInteger(now) || now < 1 ||
      typeof authority?.sql !== 'string' || !authority.sql ||
      !Array.isArray(authority.args) || typeof attach !== 'function')
    throw new TypeError('Invalid verified generation or resolution authority');

  const stmt = (sql,...args) => db.prepare(sql).bind(...args);
  // The temporary queue is a durable fence: a losing generation cannot
  // become a canonical object on a later retry, even after physical cleanup.
  // A generation key already belonging to another registry row is also fenced.
  const guard = {
    sql: '(' + authority.sql + ')' +
      " AND NOT EXISTS(SELECT 1 FROM media_temporary_deletions WHERE object_key=?)" +
      " AND NOT EXISTS(SELECT 1 FROM media_objects WHERE object_key=? AND (id<>? OR digest_alg<>? OR digest<>? OR size<>? OR state<>'ready'))" +
      " AND NOT EXISTS(SELECT 1 FROM media_objects WHERE id=? AND object_key<>?)",
    args:[...authority.args,key,key,id,digestAlg,digest,size,id,key]
  };
  const canonical = {
    sql:"SELECT id FROM media_objects WHERE digest_alg=? AND digest=? AND size=? AND state='ready'",
    args:[digestAlg,digest,size]
  };

  // A size mismatch for the same digest fails closed: no canonical row of
  // the requested size is selected. Never attach by digest alone.
  const insert = stmt(
    "INSERT INTO media_objects(id,digest_alg,digest,size,object_key,state,created_at,updated_at) " +
    "SELECT ?,?,?,?,?,'ready',?,? WHERE " + guard.sql +
    " ON CONFLICT(digest_alg,digest) WHERE state='ready' DO NOTHING",
    id,digestAlg,digest,size,key,now,now,...guard.args);
  const logical = attach({stmt,canonical,guard});
  if (!Array.isArray(logical) || logical.length === 0)
    throw new TypeError('A logical attachment statement is required');

  const clear = stmt("UPDATE media_objects SET unreferenced_at=NULL,updated_at=? " +
    "WHERE id=(" + canonical.sql + ") AND " + guard.sql,now,...canonical.args,...guard.args);

  // Queue only a verified generation that lost to a different ready key.
  // The queue record is retained as a terminal fence, including after deletion.
  // This statement runs before finish(), which may advance the workflow state.
  const queue = stmt("INSERT INTO media_temporary_deletions(object_key,created_at) " +
    "SELECT ?,? WHERE " + guard.sql +
    " AND EXISTS(SELECT 1 FROM media_objects WHERE id=(" + canonical.sql + ") AND object_key<>?)" +
    " AND NOT EXISTS(SELECT 1 FROM media_objects WHERE object_key=?)" +
    " ON CONFLICT(object_key) DO NOTHING",
    key,now,...guard.args,...canonical.args,key,key);

  // The caller MUST guard its logical INSERT and receipt with the same
  // authority and canonical selection; receipt uses the original authority because
  // a losing key has just been fenced by the queue. An INSERT conflict must abort the
  // batch, not be ignored. No physical object deletion happens in this service.
  const receipt = finish({stmt,canonical,guard:{sql:authority.sql,args:authority.args}});
  if (!Array.isArray(receipt)) throw new TypeError('Invalid receipt statements');
  return [insert,...logical,clear,queue,...receipt];
}
