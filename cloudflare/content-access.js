// Request-scoped SQL projections extend the existing shared-content resolver.
// Physical mutation targets stay physical; all FROM/JOIN reads, including media
// authorization subqueries and INSERT SELECT fences, share publication policy.
export async function contentAccessEnvironment(env,user){
  if(env.contentAccessActor===user.id||!env.sharedContent)return env;
  env=env.contentSystemEnv||env;
  const raw=env.rawContentDB||env.DB;
  const active=await raw.prepare('SELECT active FROM content_lifecycle_policy WHERE singleton=1').bind().first();
  if(!active?.active)return env;
  const actor="'"+String(user.id).replaceAll("'","''")+"'";
  const published=alias=>`${alias}.publication_state='published' AND ${alias}.deleted_at IS NULL`;
  const member=`EXISTS(SELECT 1 FROM class_memberships lm WHERE lm.class_id=lc.id AND lm.user_id=${actor})`;
  const parent=`${published('lc')} AND ${published('lu')}`;
  const sources={
    classes:table=>`SELECT lx.*,1 AS content_lifecycle_active FROM ${table} lx WHERE lx.deleted_at IS NULL AND (lx.owner_id=${actor} OR (${published('lx')} AND EXISTS(SELECT 1 FROM class_memberships lm WHERE lm.class_id=lx.id AND lm.user_id=${actor})))`,
    units:table=>`SELECT lx.*,1 AS content_lifecycle_active FROM ${table} lx JOIN classes lc ON lc.id=lx.class_id WHERE lx.deleted_at IS NULL AND lc.deleted_at IS NULL AND (lc.owner_id=${actor} OR (${published('lc')} AND ${published('lx')} AND ${member}))`,
    assignments:table=>`SELECT lx.*,1 AS content_lifecycle_active,EXISTS(SELECT 1 FROM assignment_student_closures ls JOIN assignment_closures lw ON lw.id=ls.closure_id WHERE lw.assignment_id=lx.id AND ls.student_id=${actor}) AS closure_locked FROM ${table} lx JOIN units lu ON lu.id=lx.unit_id JOIN classes lc ON lc.id=lu.class_id WHERE lx.deleted_at IS NULL AND lu.deleted_at IS NULL AND lc.deleted_at IS NULL AND (lc.owner_id=${actor} OR (${parent} AND ${published('lx')} AND lx.archived_at IS NULL AND ${member}))`,
    unit_lessons:table=>`SELECT lx.*,1 AS content_lifecycle_active FROM ${table} lx JOIN units lu ON lu.id=lx.unit_id JOIN classes lc ON lc.id=lu.class_id WHERE lx.deleted_at IS NULL AND lu.deleted_at IS NULL AND lc.deleted_at IS NULL AND (lc.owner_id=${actor} OR (${parent} AND ${published('lx')} AND lx.archived_at IS NULL AND lx.hidden=0 AND ${member}))`
  };
  const keywords=new Set(['WHERE','JOIN','LEFT','RIGHT','INNER','CROSS','ON','ORDER','GROUP','LIMIT','UNION','SET','RETURNING','HAVING']);
  const temporal=sql=>sql
    .replaceAll("CAST(strftime('%s','now') AS INTEGER)*1000","CAST(ROUND((julianday('now')-2440587.5)*86400000) AS INTEGER)")
    .replaceAll('MIN(COALESCE(a.closes_at,9223372036854775807),COALESCE(c.ends_at,9223372036854775807))','COALESCE(a.closes_at,9223372036854775807)')
    .replaceAll('MIN(COALESCE(a.closes_at,c.ends_at),COALESCE(c.ends_at,a.closes_at))','a.closes_at');
  const rewrite=input=>{const sql=temporal(input);return sql.replace(/\b(FROM|JOIN)\s+((?:effective_)?(?:assignments|unit_lessons)|classes|units)\b/gi,(match,op,table,offset)=>{
    if(/\bDELETE\s*$/i.test(sql.slice(0,offset)))return match;
    const next=/^\s+([A-Za-z_]\w*)/.exec(sql.slice(offset+match.length));
    const alias=!next||keywords.has(next[1].toUpperCase())?` AS ${table}`:'';
    return `${op} (${sources[table.toLowerCase().replace(/^effective_/,'')](table)})${alias}`;
  });};
  const wrap=db=>({prepare:sql=>db.prepare(rewrite(sql)),batch:statements=>db.batch(statements),exec:sql=>db.exec(sql)});
  return {...env,contentSystemEnv:env,lifecycleDB:raw,contentLifecycle:true,contentAccessActor:user.id,DB:wrap(env.DB),rawContentDB:wrap(raw)};
}
