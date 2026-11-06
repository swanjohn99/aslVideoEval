import {parseLmsPackage} from './lms-import.js';

const $ = id => document.getElementById(id);
const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const fields = form => Object.fromEntries(new FormData(form).entries());
let status, data, turnstileTokens = {};

async function request(path, options = {}) {
  const response = await fetch(path, {credentials: 'same-origin', ...options, headers: {'Content-Type': 'application/json', ...(options.headers || {})}});
  let result = {};
  try { result = await response.json(); } catch {}
  if (!response.ok) throw new Error(result.error || `Request failed (${response.status}).`);
  return result;
}
function message(text, error = false) {
  const box = $('message'); box.hidden = false; box.textContent = text; box.className = error ? 'error' : '';
  clearTimeout(message.timer); message.timer = setTimeout(() => { box.hidden = true; }, 7000);
}
function authMessage(text, error = false) { const box = $('auth-message'); box.textContent = text; box.className = error ? 'status error' : 'status'; }
function showAuth(name) {
  $('auth').hidden = false; $('dashboard').hidden = true; $('account-actions').hidden = true;
  for (const id of ['login-form','signup-form','forgot-form','verify-form','reset-form']) $(id).hidden = id !== `${name}-form`;
}
async function setupTurnstile() {
  if (status.turnstile_test_token) {
    turnstileTokens.signup = turnstileTokens.forgot_password = status.turnstile_test_token;
    document.querySelectorAll('.turnstile').forEach(node => { node.textContent = 'Security check ready'; });
    return;
  }
  if (!status.turnstile_site_key) {
    document.querySelectorAll('.turnstile').forEach(node => { node.textContent = 'Account creation is not configured yet.'; });
    return;
  }
  await new Promise((resolve, reject) => {
    if (window.turnstile) return resolve();
    const script = document.createElement('script'); script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.onload = resolve; script.onerror = reject; document.head.append(script);
  });
  document.querySelectorAll('.turnstile').forEach(node => {
    const action = node.dataset.action;
    node.dataset.widgetId = window.turnstile.render(node, {sitekey: status.turnstile_site_key, action, callback: token => { turnstileTokens[action] = token; },
      'expired-callback': () => { delete turnstileTokens[action]; }});
  });
}
function resetTurnstile(action) {
  delete turnstileTokens[action];
  const id = document.querySelector(`.turnstile[data-action="${action}"]`)?.dataset.widgetId;
  if (id && window.turnstile) window.turnstile.reset(id);
}
function openText(action, parent, title, assignment = false) {
  const form = $('text-form'); form.reset(); form.elements.action.value = action; form.elements.parent.value = parent || '';
  $('text-title').textContent = title; $('instructions-label').hidden = !assignment; $('target-label').hidden = !assignment; $('text-dialog').showModal();
}
function empty(text) { const node = document.createElement('p'); node.className = 'empty-card'; node.textContent = text; return node; }
function assignmentRows(course, unit, view) {
  const fragment = document.createDocumentFragment();
  for (const assignment of unit.assignments) {
    const row = document.createElement('div'); row.className = 'assignment-row';
    const detail = document.createElement('div'); detail.innerHTML = `<strong>${escapeHTML(assignment.title)}</strong><p>${escapeHTML(assignment.instructions || '')}</p>`;
    const link = document.createElement('a'); link.className = 'button'; link.textContent = view === 'teaching' ? 'Review' : assignment.submission ? 'Open submission' : 'Open assignment';
    link.href = `/studio?view=${view}&assignment=${encodeURIComponent(assignment.id)}`;
    row.append(detail, link); fragment.append(row);
  }
  return fragment;
}
function renderTeachingClass(course) {
  const card = document.createElement('article'); card.className = 'cloud-class';
  const head = document.createElement('div'); head.className = 'class-head';
  head.innerHTML = `<div><h3>${escapeHTML(course.name)}</h3><small>${course.members.length} participant${course.members.length === 1 ? '' : 's'}</small></div><div class="class-actions"><button class="secondary add-unit">Add unit</button></div>`;
  head.querySelector('.add-unit').onclick = () => openText('unit', course.id, 'Add unit'); card.append(head);
  const form = document.createElement('form'); form.className = 'member-form';
  form.innerHTML = '<label class="sr-only">Participant email addresses</label><textarea required placeholder="Add email addresses, separated by commas or new lines"></textarea><button>Add to class</button>';
  const note = document.createElement('p'); note.className = 'form-note'; note.textContent = 'No invitation email is sent. Share the ClipResponse signup link with new participants.';
  form.onsubmit = async event => {
    event.preventDefault(); const emails = form.querySelector('textarea').value.split(/[\n,;]+/).map(value => value.trim()).filter(Boolean);
    try { await request(`/api/classes/${course.id}/members`, {method:'POST', body:JSON.stringify({emails})}); await refresh(); message('Class access updated.'); }
    catch (error) { message(error.message, true); }
  };
  card.append(form, note);
  const members = document.createElement('div'); members.className = 'member-list';
  for (const member of course.members) {
    const row = document.createElement('div'); row.className = 'member';
    row.innerHTML = `<span><strong>${escapeHTML(member.display_name || member.email)}</strong><br><small>${escapeHTML(member.email)} · ${member.status}</small></span>`;
    const remove = document.createElement('button'); remove.className = 'quiet'; remove.textContent = member.status === 'pending' ? 'Cancel' : 'Remove';
    remove.onclick = async () => { try { await request(`/api/classes/${course.id}/members/${encodeURIComponent(member.id)}`, {method:'DELETE'}); await refresh(); } catch (error) { message(error.message, true); } };
    row.append(remove); members.append(row);
  }
  if (!course.members.length) members.append(empty('No participants yet. Add an email address when you are ready.')); card.append(members);
  const units = document.createElement('div'); units.className = 'unit-list';
  for (const unit of course.units) {
    const section = document.createElement('section'); section.className = 'cloud-unit';
    const title = document.createElement('div'); title.className = 'unit-title'; title.innerHTML = `<h4>${escapeHTML(unit.title)}</h4><button class="secondary">Add assignment</button>`;
    title.querySelector('button').onclick = () => openText('assignment', unit.id, 'Add assignment', true); section.append(title, assignmentRows(course, unit, 'teaching')); units.append(section);
  }
  card.append(units); return card;
}
function renderParticipatingClass(course) {
  const card = document.createElement('article'); card.className = 'cloud-class'; card.innerHTML = `<div class="class-head"><h3>${escapeHTML(course.name)}</h3></div>`;
  for (const unit of course.units) { const section = document.createElement('section'); section.className = 'cloud-unit'; section.innerHTML = `<h4>${escapeHTML(unit.title)}</h4>`; section.append(assignmentRows(course, unit, 'participating')); card.append(section); }
  return card;
}
function renderDashboard() {
  $('auth').hidden = true; $('dashboard').hidden = false; $('account-actions').hidden = false;
  $('identity').textContent = `${data.user.display_name} · ${data.user.email}`; $('display-name').textContent = data.user.display_name;
  const teaching = $('teaching-classes'); teaching.replaceChildren(...data.classes_teaching.map(renderTeachingClass));
  if (!data.classes_teaching.length) teaching.append(empty('Create a class to start teaching.'));
  const taking = $('participating-classes'); taking.replaceChildren(...data.classes_participating.map(renderParticipatingClass));
  if (!data.classes_participating.length) taking.append(empty('Classes added to your email address will appear here.'));
}
async function refresh() { data = await request('/api/lms/dashboard'); renderDashboard(); }
async function boot() {
  status = await request('/api/auth/status');
  const path = location.pathname;
  if (path === '/verify') { showAuth('verify'); return; }
  if (path === '/reset-password') { showAuth('reset'); return; }
  if (!status.user) { showAuth(path === '/signup' ? 'signup' : path === '/forgot-password' ? 'forgot' : 'login'); await setupTurnstile(); return; }
  if (path === '/' || path === '/login') { location.replace('/studio'); return; }
  await refresh();
}
function submit(form, action, report = error => authMessage(error.message, true)) {
  form.addEventListener('submit', async event => { event.preventDefault(); const button = form.querySelector('button[type=submit],button:not([type])'); button.disabled = true;
    try { await action(fields(form)); } catch (error) { report(error); } finally { button.disabled = false; }
  });
}
submit($('login-form'), async values => { await request('/api/auth/login', {method:'POST',body:JSON.stringify(values)}); location.assign('/studio'); });
submit($('signup-form'), async values => { try { const result = await request('/api/auth/signup', {method:'POST',body:JSON.stringify({...values,turnstile_token:turnstileTokens.signup})}); authMessage(result.message); } finally { resetTurnstile('signup'); } });
submit($('forgot-form'), async values => { try { const result = await request('/api/auth/forgot-password', {method:'POST',body:JSON.stringify({...values,turnstile_token:turnstileTokens.forgot_password})}); authMessage(result.message); } finally { resetTurnstile('forgot_password'); } });
submit($('verify-form'), async values => { await request('/api/auth/verify', {method:'POST',body:JSON.stringify({...values,token:new URLSearchParams(location.search).get('token')})}); location.assign('/studio'); });
submit($('reset-form'), async values => { await request('/api/auth/reset-password', {method:'POST',body:JSON.stringify({...values,token:new URLSearchParams(location.search).get('token')})}); location.assign('/login'); });
$('logout').onclick = async () => { await request('/api/auth/logout', {method:'POST',body:'{}'}); location.assign('/login'); };
$('password-button').onclick = () => $('password-dialog').showModal();
submit($('password-form'), async values => { await request('/api/auth/change-password', {method:'POST',body:JSON.stringify(values)}); $('password-dialog').close(); message('Password changed.'); }, error => message(error.message, true));
$('add-class').onclick = () => openText('class', '', 'Create class');
$('text-form').onsubmit = async event => {
  event.preventDefault(); const values = fields(event.currentTarget); let path, payload;
  if (values.action === 'class') { path='/api/classes'; payload={name:values.name}; }
  else if (values.action === 'unit') { path='/api/units'; payload={class_id:values.parent,title:values.name}; }
  else { path='/api/assignments'; payload={unit_id:values.parent,title:values.name,instructions:values.instructions,target:values.target}; }
  try { await request(path,{method:'POST',body:JSON.stringify(payload)}); $('text-dialog').close(); await refresh(); message('Saved.'); } catch(error) { message(error.message,true); }
};
$('import-course').onclick = () => { $('import-form').reset(); $('import-status').textContent=''; $('import-dialog').showModal(); };
$('import-form').onsubmit = async event => {
  event.preventDefault(); const file=$('import-file').files?.[0]; if(!file)return; const button=$('import-submit'); button.disabled=true;
  try { const imported=await parseLmsPackage(file,text=>{$('import-status').textContent=text;}); await request('/api/classes/import',{method:'POST',body:JSON.stringify(imported)}); $('import-dialog').close(); await refresh(); message('Classes imported.'); }
  catch(error){$('import-status').textContent=error.message;} finally{button.disabled=false;}
};
document.querySelectorAll('[data-close]').forEach(button => { button.onclick = () => button.closest('dialog').close(); });
boot().catch(error => { showAuth('login'); authMessage(error.message, true); });
