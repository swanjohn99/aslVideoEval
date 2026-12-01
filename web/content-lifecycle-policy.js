// Shared presentation/server policy. Mutations must still validate atomically in D1.
const timestamp = value => value == null ? null : Number(value);
export function effectivePublication(chain) {
  return chain.length > 0 && chain.every(item => item.publication_state === 'published' &&
    item.deleted_at == null && (item.kind === 'class' || item.archived_at == null) && !item.hidden);
}
export function participationPolicy(chain, now) {
  const item = chain.at(-1);
  if (!item || !effectivePublication(chain)) return {can_read:false,can_participate:false,can_comment:false,can_submit:false,reason:'hidden'};
  const starts = chain.map(row => timestamp(row.kind==='assignment'?row.schedule_starts_at??row.starts_at:row.starts_at)).filter(value => value != null);
  const start = starts.length ? Math.max(...starts) : null;
  const ends = (item.kind === 'assignment' ? [item] : chain)
    .map(row => timestamp(row.kind === 'assignment' ? row.closes_at : row.ends_at))
    .filter(value => value != null);
  const end = ends.length ? Math.min(...ends) : null;
  const future = start != null && now < start;
  const closed = end != null && now >= end;
  const participate=!future && !closed && !item.evaluation_locked && !item.closure_locked;
  return {can_read:item.kind !== 'assignment' || !future,
    can_participate:participate,can_comment:item.kind==='lesson'&&participate,can_submit:item.kind==='assignment'&&participate,
    starts_at:start,ends_at:end,reason:future?'future':closed?'closed':
      item.evaluation_locked?'evaluation_locked':item.closure_locked?'closure_locked':null};
}

// Shift is injected so callers use class-local calendar arithmetic, never a
// millisecond approximation across daylight-saving boundaries.
export function moveSchedule(item, shift) {
  const next = {...item};
  if (item.starts_at != null) next.starts_at = shift(item.starts_at);
  const field = item.kind === 'assignment' ? 'closes_at' : 'ends_at';
  if (['lesson','assignment'].includes(item.kind)) {
    if (item.end_origin !== 'manual_close' && item[field] != null) next[field] = shift(item[field]);
    if (item.kind === 'assignment' && item.due_at != null) next.due_at = shift(item.due_at);
  }
  if (next.starts_at != null && next[field] != null && next.starts_at >= next[field]) {
    const error = new Error('The schedule move conflicts with the stored end.');
    error.code = 'INVALID_SCHEDULE';
    error.conflicting_ids = [item.id];
    throw error;
  }
  return next;
}
