import {lifecycleScheduleText} from './schedule-summary.js';
import {createScheduleEditor} from './schedule-editor.js';
// Preserve existing public imports for Classes and Studio.
export {lifecycleDate, lifecycleScheduleText} from './schedule-summary.js';

const node = (tag, text) => {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  return el;
};
const button = (text, run) => {
  const el = node('button', text); el.type = 'button'; el.className = 'secondary'; el.onclick = run; return el;
};

// Every command uses the teacher-scoped server snapshot and both revision fences.
// A failed command keeps its form and edits. An uncertain command retries verbatim.
export async function openContentLifecycleAction({kind,id,course,request,onChange,action='schedule',label='Schedule'}) {
  const path=`/api/content/${kind}/${encodeURIComponent(id)}/lifecycle`;
  const snapshot=await request(path);
  openLifecycleDialog({snapshot,path,action,label,timezone:course.schedule_timezone||'UTC',request,onChange});
}
export function contentLifecycleControls({kind, item, course, request, beforeChange = () => true, onChange, onError}) {
  const wrap = node('div'); wrap.className = 'content-lifecycle-controls schedule-controls';
  wrap.dataset.scheduleKind = kind; wrap.dataset.scheduleEntity = item.id;
  wrap.dataset.scheduleCourse = course.id; wrap.dataset.scheduleUnit = item.unit_id || '';
  wrap.onclick = event => event.stopPropagation();
  const timezone = course.schedule_timezone || 'UTC';
  const status = node('span', `${item.publication_state || 'draft'} · ${lifecycleScheduleText({...item, kind}, timezone)}`);
  status.className = 'form-note'; wrap.append(status);
  const menu = node('details'); menu.className = 'row-menu'; menu.append(node('summary', 'Lifecycle ⌄'));
  const choices = node('div'); choices.className = 'row-menu-options'; menu.append(choices); wrap.append(menu);
  for (const [action, label, recursive] of [
    ['publish', 'Publish'], ['draft', 'Change to draft'], ['schedule', 'Schedule'],
    ['close', 'Set to read-only'], ['delete', 'Delete'],
    ...(['class', 'unit'].includes(kind) ? [['publish', 'Publish All', true]] : [])
  ]) choices.append(button(label, async () => {
    menu.open = false;
    try {
      if (!await beforeChange()) return;
      const path = `/api/content/${kind}/${encodeURIComponent(item.id)}/lifecycle`;
      const snapshot = await request(path);
      openLifecycleDialog({snapshot, path, action, label, recursive, timezone, request, onChange});
    } catch (error) { onError?.(error.message); }
  }));
  return wrap;
}

function openLifecycleDialog({snapshot, path, action, label, recursive, timezone, request, onChange}) {
  timezone=snapshot.schedule_timezone||timezone;
  const dialog = node('dialog'); dialog.className = 'lifecycle-dialog'; dialog.setAttribute('aria-label', label);
  const form = node('form'); const item = snapshot.item;
  const heading = node('h2', `${label}: ${item.title || item.name}`);
  const summary = Object.entries(snapshot.subtree_summary).filter(([, count]) => count)
    .map(([kind, count]) => `${count} ${kind}${count === 1 ? '' : 's'}`).join(', ');
  form.append(heading, node('p', lifecycleScheduleText(item, timezone)), node('p', `Branch: ${summary}`));
  const descendants = snapshot.descendants || [];
  if (action === 'publish') form.append(node('p', recursive
    ? 'Publish this branch recursively. Future schedules stay in place. Independently drafted ancestors still block student access.'
    : 'Publish this item with its stored schedule. Draft ancestors still block student access.'));
  if (action === 'draft') form.append(node('p', 'Student online access and new offline grants stop for this branch. Existing downloaded bytes cannot be remotely erased.'));
  if (action === 'close') form.append(node('p', 'Set this item to read-only now. Academic due dates and grace remain unchanged. Already-started independent assignments keep their own cutoffs. The server rejects conflicts with future descendants.'));
  if (action === 'delete') form.append(node('p', 'Delete this branch and end online access, including saved links. Accepted work, feedback, and history are retained. There is no Restore. Downloaded bytes cannot be remotely erased.'));
  const protectedItems = [item, ...descendants].filter(row => row.protected_closure);
  const protectedNote = protectedItems.length ? node('p', 'Protected closures: ' + protectedItems.map(row => row.title || row.id).join(', ') + '. Extensions never reopen these students’ accepted work.') : null;
  const scheduleEditor = action === 'schedule' ? createScheduleEditor({item, timezone, deadlineTime: snapshot.submission_deadline_time, descendants, beforePreview: protectedNote}) : null;
  if (scheduleEditor) form.append(scheduleEditor.element);
  else {
    if (protectedNote) form.append(protectedNote);
    const preview = node('div'); preview.setAttribute('role', 'status'); form.append(preview);
  }
  const replacements = new Map();
  if (action === 'publish') for (const row of recursive ? [item, ...descendants] : [item]) {
    if (row.kind !== 'assignment' || !row.replaces_assignment_id || row.replacement_effective_at != null) continue;
    const label = node('label', `Replacement policy: ${row.title}`), select = node('select');
    for (const [value, text] of [['', 'Choose a policy'], ['accept_existing', 'Accept existing and in-progress work'], ['require_updated', 'Require updated work; retain previous history']]) {
      const option = node('option', text); option.value = value; select.append(option);
    }
    select.required = true; label.append(select); form.append(label); replacements.set(row.id, select);
  }
  const errorBox = node('p'); errorBox.setAttribute('role', 'alert'); form.append(errorBox);
  const actions = node('div'); actions.className = 'actions';
  const cancel = button('Cancel', () => dialog.close()), reload = button('Refresh revisions; retain edits', async () => {
    try { snapshot = await request(path); command = null; errorBox.textContent = 'Revisions refreshed. Your edits are retained; review before saving.'; save.textContent = label; scheduleEditor?.setDisabled(false); for (const input of replacements.values()) input.disabled = false; }
    catch (error) { errorBox.textContent = error.message; }
  }); reload.hidden = true;
  const save = node('button', label); save.type = 'submit'; actions.append(cancel, reload, save); form.append(actions);
  let command = null;
  form.onsubmit = async event => {
    event.preventDefault();
    if (scheduleEditor && !scheduleEditor.validate()) return;
    save.disabled = reload.disabled = cancel.disabled = true;
    try {
      if (!command) {
        const body = {contract_version: 1, client_request_id: crypto.randomUUID(), action,
          expected_revision: snapshot.item.lifecycle_revision, expected_hierarchy_revision: snapshot.hierarchy_revision};
        if (recursive) body.recursive = true;
        if (scheduleEditor) body.schedule = scheduleEditor.changedPatch(snapshot.item);
        if (replacements.size) {
          body.replacement_policies = {};
          for (const [id, input] of replacements) {
            const allocation = await request(`/api/assignments/${encodeURIComponent(id)}/replacements`);
            body.replacement_policies[id] = {policy: input.value, expected_group_revision: allocation.group_revision};
          }
        }
        command = JSON.stringify(body);
      }
      await request(path, {method: 'POST', body: command}); dialog.close(); await onChange?.();
    } catch (error) {
      const ids = error.conflicting_ids || [];
      const names = ids.map(id => {const row=[snapshot.item,...descendants].find(row=>row.id===id);return row?.title||row?.name||id;});
      errorBox.textContent = error.message + (names.length ? ' Conflicting items: ' + names.join(', ') + '.' : '') + ' Your edits are retained.';
      if (error.status) { command = null; reload.hidden = false; }
      else { save.textContent = 'Retry same command'; scheduleEditor?.setDisabled(true); for (const input of replacements.values()) input.disabled = true; }
    } finally { save.disabled = reload.disabled = cancel.disabled = false; }
  };
  dialog.append(form); document.body.append(dialog);
  dialog.addEventListener('close', () => dialog.remove(), {once: true}); dialog.showModal();
}
