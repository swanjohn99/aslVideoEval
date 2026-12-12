import {mediaReferenceSet,referenceUpdateParams} from './media-references.js';
import {validateLibraryDescription} from './library-description.js';

const uid = () => crypto.randomUUID();
const stmt = (env, sql, ...bindings) => env.DB.prepare(sql).bind(...bindings);
const one = (env, sql, ...bindings) => stmt(env, sql, ...bindings).first();
const all = async (env, sql, ...bindings) => (await stmt(env, sql, ...bindings).all()).results || [];
const count = result => Number(result?.meta?.changes || 0);
const safeObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const parseJson = (value, fallback) => { try { return JSON.parse(value || '') ?? fallback; } catch { return fallback; } };

function reject(code, message, status = 409) {
  throw Object.assign(new Error(message), {code, status});
}
function requireId(value, label, max = 100) {
  if (typeof value !== 'string' || !value.trim() || value.length > max)
    reject('BAD_REQUEST', `Invalid ${label}`, 400);
  return value.trim();
}
function string(value, max = 20000) {
  if (typeof value !== 'string' || value.length > max) reject('BAD_REQUEST', 'Invalid text value', 400);
  return value;
}

async function ensureTeacherWorkspaceRow(env, teacherId) {
  await stmt(env,
    "INSERT OR IGNORE INTO workspace_states(user_id,revision,library_json,session_json) VALUES(?,0,'[]','{}')",
    teacherId
  ).run();
  return one(env, 'SELECT * FROM workspace_states WHERE user_id=?', teacherId);
}

/** Read teacher Response Library, Studio session preferences, and optionally own media metadata. */
export async function loadWorkspaceMetadata(env, user, {includeAssets = true,knownRevision=null} = {}) {
  const teacherId = requireId(user?.id, 'teacher');
  const conditional=!includeAssets&&Number.isSafeInteger(knownRevision)&&knownRevision>=0;
  const saved=conditional
    ?await one(env,`SELECT revision,
      CASE WHEN revision<>? THEN library_json END AS library_json,
      CASE WHEN revision<>? THEN session_json END AS session_json
      FROM workspace_states WHERE user_id=?`,knownRevision,knownRevision,teacherId)
    :await one(env,'SELECT revision,library_json,session_json FROM workspace_states WHERE user_id=?',teacherId);
  if(conditional&&Number(saved?.revision||0)===knownRevision)return {revision:knownRevision,unchanged:true};
  const assets = includeAssets ? await all(env, `
    SELECT id,kind,filename,mime,size,metadata_json,archive_expires_at
    FROM assets
    WHERE owner_id=? AND archive_deleted_at IS NULL
      AND kind IN ('correction','reference','evaluated')
      AND NOT EXISTS(SELECT 1 FROM media_workflows w WHERE w.asset_id=assets.id AND w.status<>'committed')
    ORDER BY id
  `, teacherId) : [];
  return {
    revision: Number(saved?.revision || 0),
    state: {
      library: parseJson(saved?.library_json, []),
      session: parseJson(saved?.session_json, {})
    },
    assets: assets.map(row => {
      const meta = parseJson(row.metadata_json, {});
      return {
        id: row.id,
        kind: row.kind,
        filename: row.filename,
        mime: row.mime,
        size: row.size,
        duration: meta.duration ?? 0,
        width: meta.width ?? 0,
        height: meta.height ?? 0,
        archive_expires_at: row.archive_expires_at ?? null,
        url: `/media/${encodeURIComponent(row.id)}`
      };
    })
  };
}

/** Save teacher Response Library and Studio session preferences in workspace_states. */
export async function saveWorkspaceMetadata(env, user, body) {
  const teacherId = requireId(user?.id, 'teacher'), state = body?.state;
  if (!safeObject(state) || !Array.isArray(state.library) || state.library.length > 5000 ||
    !safeObject(state.session ?? {})) reject('BAD_REQUEST', 'Invalid workspace metadata', 400);
  if (!Number.isSafeInteger(body.revision) || body.revision < 0)
    reject('BAD_REQUEST', 'Invalid workspace revision', 400);
  const bytes = JSON.stringify({library: state.library, session: state.session ?? {}});
  if (new TextEncoder().encode(bytes).length > 800000) reject('BAD_REQUEST', 'Workspace metadata too large', 400);
  for (const entry of state.library) {
    requireId(entry.id, 'library entry');
    string(entry.title, 200); string(entry.description ?? '');
    const rich = entry.rich_description === undefined ? null :
      validateLibraryDescription(entry.rich_description, message => { reject('BAD_REQUEST', message, 400); });
    if (!entry.asset_id && rich?.hasContent) continue;
    const valid = await one(env,
      "SELECT 1 FROM assets a WHERE a.id=? AND a.owner_id=? AND a.kind IN ('correction','reference') " +
      'AND a.archived_at IS NULL AND a.archive_deleted_at IS NULL ' +
      "AND NOT EXISTS (SELECT 1 FROM media_workflows w WHERE w.asset_id=a.id AND w.status<>'committed')",
      entry.asset_id, teacherId);
    if (!valid) reject('MEDIA_UNAVAILABLE', 'Library video unavailable', 403);
  }
  await ensureTeacherWorkspaceRow(env, teacherId);
  const library = JSON.stringify(state.library), session = JSON.stringify(state.session ?? {});
  const refs=await mediaReferenceSet(state.library);
  const token = uid(), result = await env.DB.batch([stmt(env,
    'UPDATE workspace_states SET revision=revision+1,library_json=?,session_json=?,write_token=?,asset_set_signature=?,asset_set_pending_ids=CASE WHEN asset_set_signature IS NOT ? THEN ? ELSE NULL END ' +
    'WHERE user_id=? AND revision=? AND (library_json IS NOT ? OR session_json IS NOT ?)',
    library, session, token, ...referenceUpdateParams(refs), teacherId, body.revision, library, session)]);
  if (!count(result[0])) {
    const same = await one(env,
      'SELECT revision FROM workspace_states WHERE user_id=? AND revision=? AND library_json IS ? AND session_json IS ?',
      teacherId, body.revision, library, session);
    if (!same) reject('STALE_WORKSPACE', 'Workspace revision changed', 409);
    return {revision: same.revision};
  }
  return {revision: body.revision + 1};
}
