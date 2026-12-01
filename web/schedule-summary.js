export function lifecycleDate(value, timezone = 'UTC', empty = 'Infinity') {
  return value == null ? empty : new Intl.DateTimeFormat(undefined, {
    timeZone: timezone, dateStyle: 'medium', timeStyle: 'short'
  }).format(new Date(value));
}
export function lifecycleScheduleText(item, timezone) {
  const start = lifecycleDate(item.kind === 'assignment' ? item.schedule_starts_at ?? item.starts_at : item.starts_at, timezone, 'No start');
  const end = lifecycleDate(item.kind === 'assignment' ? item.closes_at : item.ends_at, timezone);
  return item.kind === 'assignment'
    ? `Start: ${start} · Due: ${lifecycleDate(item.due_at, timezone)} · Grace: ${item.grace_days ?? 0} days · Submission closes: ${end}${item.end_origin === 'manual_close' ? ' (manual early cutoff; academic due and grace unchanged)' : ''}`
    : `Start: ${start} · End: ${end}`;
}
