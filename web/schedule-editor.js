import {scheduleDate, scheduleTimestamp, calendarDayDelta, shiftCalendarDays} from './schedule-dates.js';
import {lifecycleDate} from './schedule-summary.js';

const node = (tag, text) => {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  return el;
};

// The dialog owns revisions and requests. The editor owns the initial field
// values, native validation, preview, and wire-compatible schedule patch.
// beforePreview preserves the placement of the dialog's protected-closure note.
export function createScheduleEditor({item, timezone, descendants = [], beforePreview = null}) {
  const element = document.createDocumentFragment();
  const fields = new Map(), original = new Map();
  function field(key, text, value, type = 'date') {
  const label = node('label', text), input = node('input'); input.type = type; input.value = value;
  if (type === 'number') { input.min = '0'; input.max = '3650'; input.step = '1'; input.required = true; }
  label.append(input); element.append(label); fields.set(key, input); original.set(key, input.value); return input;
  }
  const preview = node('div'); preview.setAttribute('role', 'status');
  element.append(node('p', `${timezone}. Empty dates mean no start or Infinity. Scheduling does not publish. Only changed fields are sent; a stored manual cutoff stays unchanged unless due/grace is edited.`));
  field('start', 'Start', scheduleDate(item.starts_at, timezone));
  if (item.kind === 'assignment') {
      field('due', 'Academic due (empty = Infinity)', scheduleDate(item.due_at, timezone, true));
      field('grace_days', 'Grace days', item.grace_days ?? 0, 'number');
  } else field('end', 'End (empty = Infinity)', scheduleDate(item.ends_at, timezone, true));
  if (item.kind === 'class') {
      field('timezone', 'Class timezone', timezone, 'text');
      field('deadline_time', 'Submission deadline time', item.submission_deadline_time || '00:00', 'time');
  }
  const updatePreview = () => {
      preview.replaceChildren();
      try {
        const next = scheduleTimestamp(fields.get('start').value, timezone);
        const delta = item.starts_at != null && next != null ? calendarDayDelta(item.starts_at, next, timezone) : 0;
        preview.append(node('p', delta ? `Parent start moves ${delta} calendar days. Descendant starts and ordinary leaf durations shift in the class timezone. Manual ends stay fixed; unit ends follow the class.` : 'The server validates parent starts, descendant ends, and protected closures before saving.'));
        if (delta) for (const child of descendants) preview.append(node('p', `${child.title || child.name || child.id}: start ${lifecycleDate(shiftCalendarDays(child.starts_at, delta, timezone), timezone, 'Inherited')} · ${child.end_origin === 'manual_close' ? 'manual end stays ' + lifecycleDate(child.ends_at, timezone) : 'stored end ' + lifecycleDate(child.ends_at, timezone)}`));
      } catch (error) { preview.append(node('p', error.message)); }
  };
  for (const input of fields.values()) input.addEventListener('input', updatePreview);
  updatePreview();
  if (beforePreview) element.append(beforePreview);
  element.append(preview);
  return {
    element,
    validate: () => [...fields.values()].every(input => input.checkValidity()),
    changedPatch: (currentItem = item) => {
      const patch = {};
      for (const [key, input] of fields) if (input.value !== original.get(key) || !currentItem.submission_settings_configured && ['timezone', 'deadline_time'].includes(key))
        patch[key] = key === 'grace_days' ? Number(input.value) : input.value || null;
      return patch;
    },
    setDisabled: disabled => {
      for (const input of fields.values()) input.disabled = disabled;
    }
  };
}
