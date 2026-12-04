import {lifecycleScheduleText,lifecycleDate} from './schedule-summary.js';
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
// Local publication status is not a guarantee of access through ancestors.
export function publicationStatus(item, kind, now = Date.now()) {
  if (item.publication_state !== 'published') return 'Draft';
  const start = kind === 'assignment' ? item.schedule_starts_at ?? item.starts_at : item.starts_at;
  const end = kind === 'assignment' ? item.closes_at : item.ends_at;
  if (end != null && end <= now) return 'Closed for submission';
  if (start != null && start > now) return 'Published · Scheduled';
  return 'Published';
}

export function contentLifecycleControls({kind, item, course, request, beforeChange = () => true, onChange, onError, showSchedule = true, showStatus = true, additionalSecondaryActions = [], onSchedule = null, compact = false}) {
  const wrap = node('div'); wrap.className = 'content-lifecycle-controls schedule-controls';
  wrap.dataset.scheduleKind = kind; wrap.dataset.scheduleEntity = item.id;
  wrap.dataset.scheduleCourse = course.id; wrap.dataset.scheduleUnit = kind === 'unit' ? item.id : item.unit_id || '';
  const name = item.title || item.name || kind;
  wrap.setAttribute('role', 'group'); wrap.setAttribute('aria-label', `Publication controls for ${kind}: ${name}`);
  wrap.onclick = event => event.stopPropagation();
  const timezone = course.schedule_timezone || 'UTC';
  // The status always appears in the action row, even when its schedule summary is hidden.
  const currentStatus = publicationStatus(item, kind);
  const currentAction = currentStatus === 'Draft' ? 'draft'
    : currentStatus === 'Closed for submission' ? 'close' : 'publish';
  if(showStatus){
    const scheduleSummary = node('span', lifecycleScheduleText({...item, kind}, timezone));
    scheduleSummary.className = 'form-note lifecycle-row-status';
    wrap.append(scheduleSummary);
  }
  const menu = node('details'); menu.className = 'row-menu lifecycle-secondary-menu';
  const summary = node('summary', additionalSecondaryActions.length ? 'More options' : 'More actions'); summary.setAttribute('aria-label', additionalSecondaryActions.length ? `More options for ${name}` : `More publication actions for ${name}`);
  menu.append(summary);
  const choices = node('div'); choices.className = 'row-menu-options'; menu.append(choices);
  let opening = false;
  const actionButton = (action, label, recursive = false, secondary = false) => {
    const control = button(label, async () => {
      if (opening) return;
      opening = true;
      try {
        if(action==='schedule'&&onSchedule){const actualMenu=control.closest?.('.row-menu');if(actualMenu){actualMenu.open=false;actualMenu.querySelector('summary')?.focus();}await onSchedule(control);return;}
        if (!await beforeChange()) return;
        const actualMenu=control.closest?.('.row-menu') || (secondary ? menu : null);
        if(actualMenu){actualMenu.open=false;actualMenu.querySelector?.('summary')?.focus();}
        const path = `/api/content/${kind}/${encodeURIComponent(item.id)}/lifecycle`;
        const snapshot = await request(path);
        openLifecycleDialog({snapshot, path, action, label, recursive, timezone, request, onChange});
      } catch (error) { onError?.(error.message); }
      finally { opening = false; }
    });
    control.setAttribute('aria-label', `${label}: ${kind} ${name}`);
    return control;
  };
  const primary = node('div'); primary.className = 'lifecycle-primary-actions';
  for (const [action, label, statusLabel] of [
    ['draft', 'Move to Draft', 'Draft'],
    ['publish', 'Publish', currentStatus === 'Published · Scheduled' ? currentStatus : 'Published'],
    ['close', 'Close for Submission', 'Closed for submission']
  ]) {
    if (action !== currentAction) {
      primary.append(actionButton(action, label));
      continue;
    }
    const indicator = node('span');
    indicator.className = 'lifecycle-state-indicator lifecycle-state-' + action;
    indicator.dataset.lifecycleState = action;
    indicator.title = 'Current publication status of this item; ancestor restrictions may still apply.';
    const check = node('span', '✓'); check.setAttribute('aria-hidden', 'true');
    indicator.append(check, node('span', statusLabel));
    primary.append(indicator);
    // Publishing an already-published but future-scheduled item still has a
    // meaningful effect (start now). Keep that command distinct from status.
    if (action === 'publish' && currentStatus === 'Published · Scheduled') {
      primary.append(actionButton('publish', 'Publish now'));
    }
  }
  if(showSchedule){const schedule=actionButton('schedule','Schedule');schedule.classList.add('schedule-date-button');primary.append(schedule);}
  choices.append(actionButton('delete', 'Delete', false, true));
  for (const [label, run] of additionalSecondaryActions) {
    const control=button(label, async () => {
      if (opening) return;
      opening = true;
      try {
        if (!await beforeChange()) return;
        const actualMenu=control.closest?.('.row-menu') || menu;
        actualMenu.open=false;
        (actualMenu.querySelector?.('summary') || summary).focus();
        await run();
      } catch (error) { onError?.(error.message); }
      finally { opening = false; }
    });
    choices.append(control);
  }
  if (['class', 'unit'].includes(kind)) choices.append(actionButton('publish', 'Publish All', true, true));
  menu.addEventListener('keydown', event => {
    if (event.key === 'Escape' && menu.open) { event.preventDefault(); event.stopPropagation(); menu.open = false; summary.focus(); }
  });
  if(compact){
    wrap.classList.add('compact-lifecycle');
    const publicationMenu=node('details');
    publicationMenu.className='row-menu publication-status-menu';
    const target=node('summary',currentStatus+' ▾');
    target.className='browser-status-target';
    target.dataset.publicationState=currentAction==='close'?'closed':item.publication_state;
    target.setAttribute('aria-label','Publication options for '+name+', currently '+currentStatus);
    const publicationChoices=node('div');publicationChoices.className='row-menu-options';
    publicationMenu.append(target,publicationChoices);
    for(const control of [...primary.children]){
      if(control.classList.contains('lifecycle-state-indicator'))control.replaceWith(publicationMenu);
      else if(control.classList.contains('schedule-date-button'))choices.prepend(control);
      else publicationChoices.append(control);
    }
    publicationMenu.addEventListener('keydown',event=>{
      if(event.key==='Escape'&&publicationMenu.open){event.preventDefault();event.stopPropagation();publicationMenu.open=false;target.focus();}
    });
    if(showSchedule){const label=kind==='assignment'?'Due: '+lifecycleDate(item.due_at,timezone,'No due date'):lifecycleDate(item.ends_at,timezone,'No end date');const date=actionButton('schedule',label);date.className='schedule-date-button browser-text-target';primary.prepend(date);}
    summary.textContent='⋯';summary.setAttribute('aria-label','All actions for '+name);
    wrap.querySelector('.lifecycle-row-status')?.remove();
  }
  primary.append(menu); wrap.append(primary);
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
    ? 'Publish this item and all descendants. The selected item starts now (one server timestamp). Existing descendant starts stay unchanged; missing starts inherit their effective parent start, including future scheduled ancestors. Draft or future ancestors outside this branch can still block student access.'
    : 'Publish this item starting now (one server timestamp). Existing descendant starts stay unchanged; missing starts inherit their effective parent start, including future scheduled ancestors. Independently drafted descendants remain drafts. Draft or future ancestors can still block student access.'));
  if (action === 'draft') form.append(node('p', 'Student online access and new offline grants stop for this branch. Existing downloaded bytes cannot be remotely erased.'));
  if (action === 'close') form.append(node('p', 'Close this item for submission now by setting its end to the server timestamp. Assignment academic due dates and grace periods remain unchanged. Independent assignment cutoffs and protected submission history are preserved when closing an ancestor. The server rejects conflicting schedules.'));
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

/** Class settings coordinate schedule saves from their footer. Other editors
 * retain their independent schedule action. */
export function mountEmbeddedSchedule({host,kind,id,course,request,onChange}){
  host.dataset.embeddedSchedule='true';host.classList.add('shared-schedule-fields');
  const owner=node('form');owner.id='embedded-schedule-'+crypto.randomUUID();owner.hidden=true;document.body.append(owner);
  const heading=node('h3','Schedule'),detail=node('p'),status=node('p','Loading schedule…'),fields=node('div'),actions=node('div');
  heading.tabIndex=-1;detail.className='form-note';if(kind==='class')detail.textContent=publicationStatus(course,kind)+' · '+lifecycleScheduleText({...course,kind},course.schedule_timezone||'UTC');status.setAttribute('role','status');actions.className='embedded-schedule-actions';actions.style.display='flex';actions.style.flexWrap='wrap';actions.style.gap='8px';
  const parentSave=kind==='class'||kind==='assignment'||kind==='lesson';
  const parentSaveLabel=kind==='class'?'Save class':'Save changes';
  const save=parentSave?null:button('Save schedule',()=>void submit()),reset=parentSave?null:button('Reload schedule',()=>void load(true)),revise=parentSave?null:button('Refresh revisions; retain edits',()=>void revisions());
  if(!parentSave){save.disabled=true;reset.disabled=true;revise.hidden=true;actions.append(reset,revise,save);}
  host.replaceChildren(heading,...(parentSave?[detail]:[]),fields,status,...(parentSave?[]:[actions]));
  const path='/api/content/'+kind+'/'+encodeURIComponent(id)+'/lifecycle';
  let snapshot=null,editor=null,command=null,busy=false,disposed=false,baseline='',needsRevisions=false,needsRefresh=false,committed=false;
  const currentValues=()=>JSON.stringify([...fields.querySelectorAll('input,select')].map(input=>input.value));
  const dirty=()=>!!editor&&currentValues()!==baseline;
  function setBusy(value){busy=value;if(save)save.disabled=value||!editor;if(reset)reset.disabled=value||!!command;if(revise)revise.disabled=value||!!command;editor?.setDisabled(value||!!command||needsRefresh);}
  async function load(ask=false){
    if(disposed||busy||command)return false;
    if(ask&&dirty()&&!confirm('Discard unsaved schedule edits and reload?'))return false;
    setBusy(true);
    try{
      const next=await request(path);if(disposed)return false;
      const descendants=next.descendants||[],protectedItems=[next.item,...descendants].filter(row=>row.protected_closure);
      const note=protectedItems.length?node('p','Protected closures: '+protectedItems.map(row=>row.title||row.id).join(', ')+'. Extensions never reopen accepted work.'):null;
      editor=createScheduleEditor({item:next.item,timezone:next.schedule_timezone||course.schedule_timezone||'UTC',deadlineTime:next.submission_deadline_time,descendants,beforePreview:note});
      snapshot=next;detail.textContent=publicationStatus(next.item,kind)+' · '+lifecycleScheduleText({...next.item,kind},next.schedule_timezone||course.schedule_timezone||'UTC');fields.replaceChildren(editor.element);
      for(const input of fields.querySelectorAll('input,select,button'))input.setAttribute('form',owner.id);
      baseline=currentValues();status.textContent=parentSave?'':'Save schedule separately from other edits. Scheduling does not publish.';if(save)save.textContent='Save schedule';if(revise)revise.hidden=true;return true;
    }catch(error){if(!disposed)status.textContent=error.message;return false;}
    finally{if(!disposed)setBusy(false);}
  }
  async function revisions(){
    if(busy||command||disposed)return;setBusy(true);
    try{snapshot=await request(path);needsRevisions=false;status.textContent=parentSave?'Revisions refreshed. Review your retained schedule edits, then click '+parentSaveLabel+' again.':'Revisions refreshed. Review retained edits before saving.';if(revise)revise.hidden=true;}
    catch(error){status.textContent=error.message;}
    finally{if(!disposed)setBusy(false);}
  }
  async function refreshCommittedSchedule(){
    const loaded=await load();
    if(disposed)return false;
    if(!loaded){status.textContent='Schedule saved, but its updated dates could not be loaded. Click '+parentSaveLabel+' to retry.';return false;}
    setBusy(true);
    try{await onChange?.();needsRefresh=false;status.textContent='';return true;}
    catch(error){status.textContent='Schedule saved, but refreshing the list failed: '+error.message+'. Click '+parentSaveLabel+' to retry.';return false;}
    finally{if(!disposed)setBusy(false);}
  }
  async function submit(){
    if(disposed||busy)return false;
    if(parentSave&&needsRefresh)return refreshCommittedSchedule();
    if(parentSave&&needsRevisions){await revisions();return false;}
    if(!editor){if(parentSave){await load();status.textContent=editor?'Review the loaded schedule, then click '+parentSaveLabel+' again.':status.textContent;}return false;}
    if(!command&&!editor.validate()){status.textContent='Choose valid schedule dates and submission settings.';return false;}
    if(!command){
      const patch=editor.changedPatch(snapshot.item);
      if(!Object.keys(patch).length){status.textContent=parentSave?'':'No schedule changes.';baseline=currentValues();return true;}
      command=JSON.stringify({contract_version:1,client_request_id:crypto.randomUUID(),action:'schedule',expected_revision:snapshot.item.lifecycle_revision,expected_hierarchy_revision:snapshot.hierarchy_revision,schedule:patch});
    }
    setBusy(true);
    try{await request(path,{method:'POST',body:command});command=null;baseline=currentValues();if(parentSave){committed=true;needsRefresh=true;}}
    catch(error){
      if(disposed)return;
      const names=(error.conflicting_ids||[]).map(id=>[snapshot.item,...(snapshot.descendants||[])].find(row=>row.id===id)?.title||id);
      status.textContent=error.message+(names.length?' Conflicting items: '+names.join(', ')+'.':'')+' Your edits are retained.';
      if(error.status){command=null;if(parentSave){needsRevisions=true;status.textContent+=' Click '+parentSaveLabel+' to refresh revisions and review before retrying.';}else{save.textContent='Save schedule';revise.hidden=false;}}
      else if(parentSave)status.textContent+=' Click '+parentSaveLabel+' to retry the same schedule request.';
      else save.textContent='Retry same command';
      setBusy(false);return false;
    }
    if(disposed)return false;
    setBusy(false);
    if(parentSave)return refreshCommittedSchedule();
    editor=null;fields.replaceChildren();
    const loaded=await load();
    if(disposed)return;setBusy(true);
    try{await onChange?.();}catch(error){status.textContent='Schedule saved, but refreshing the list failed: '+error.message;return;}
    finally{if(!disposed)setBusy(false);}
    if(!disposed)status.textContent=loaded?'Schedule saved. Other edits remain separate.':'Schedule saved. Reload to view updated dates.';
  }
  owner.onsubmit=event=>{event.preventDefault();if(parentSave)host.closest('form')?.requestSubmit();else void submit();};
  void load();
  return {
    focus(){heading.focus();heading.scrollIntoView({block:'nearest'});},
    canLeave(){if(busy||command){status.textContent='Finish or retry the schedule save first.';return false;}return !dirty()||confirm('Discard unsaved schedule changes?');},
    ...(parentSave?{async saveForParent(){const ok=await submit();if(!ok)host.scrollIntoView({block:'nearest'});return ok;},hasCommitted:()=>committed}:{canSaveOther(){if(busy||command||dirty()){status.textContent='Save or reload schedule changes before saving other settings.';host.scrollIntoView({block:'nearest'});return false;}return true;}}),
    dispose(){disposed=true;owner.remove();}
  };
}
