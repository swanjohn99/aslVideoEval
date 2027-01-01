import {defaultSubmissionLabel,openSubmissionSettingsDialog,saveSubmissionDefaults} from './submission-settings.js';
import {canNavigateExistingStudioTab,isAllowedStudioTarget,openStudioTab} from './studio-tab.js';
// Shared signed-in account control for every ClipResponse page.
export function accountIdentity(user) {
  const name = String(user?.display_name || user?.name || '').trim();
  const email = String(user?.email || user?.username || '').trim();
  const parts = (name || email.split('@')[0]).split(/\s+/u).filter(Boolean);
  const initials = (parts.length > 1
    ? Array.from(parts[0])[0] + Array.from(parts.at(-1))[0]
    : Array.from(parts[0] || '?').slice(0, 2).join('')).toLocaleUpperCase();
  return {initials, label: [name, email, !user?.email && user?.role].filter(Boolean).join(' · ')};
}

export async function clearOfflineShells(){
  try{localStorage.removeItem('clipresponse:studio-offline-account');}catch{ /* Offline storage may be unavailable. */ }
  try{localStorage.removeItem('clipresponse:library-offline-account');}catch{ /* Offline storage may be unavailable. */ }
  try{localStorage.removeItem('clipresponse:classes-offline-account');}catch{ /* Continue clearing caches if storage is unavailable. */ }
  try{
    for(const registration of await navigator.serviceWorker.getRegistrations()){
      if(['/classes','/library','/studio'].includes(new URL(registration.scope).pathname))
        await registration.unregister();
    }
  }catch{ /* Offline storage may be unavailable. */ }
  try{for(const key of await caches.keys())if(key.startsWith('clipresponse-studio-shell-')||key.startsWith('clipresponse-library-shell-')||key.startsWith('clipresponse-classes2-shell-'))await caches.delete(key);}catch{ /* Offline storage may be unavailable. */ }
}

export async function signOutAccount() {
  const response = await fetch('/api/auth/logout', {method:'POST', credentials:'same-origin'});
  if (!response.ok) throw new Error('Could not sign out. Please try again.');
  await clearOfflineShells();
  location.assign('/login');
}

export async function persistAccountMode(view, {
  destination = '/studio',
  accountId = null,
  reuseStudioTab = false,
  allowSameTabFallback = true,
  onStatus = null,
  fetchImpl = globalThis.fetch,
  win = globalThis.window,
  locks = globalThis.navigator?.locks,
  BroadcastChannelImpl = globalThis.BroadcastChannel
} = {}) {
  const activeWin = win ?? globalThis.window;
  const baseOrigin = activeWin?.location?.origin || 'https://example.invalid';
  const shouldReuseStudioTab = Boolean(
    reuseStudioTab &&
    accountId &&
    activeWin &&
    isAllowedStudioTarget(destination, baseOrigin)
  );
  if (shouldReuseStudioTab) {
    const canProceed = await canNavigateExistingStudioTab(destination, {
      win: activeWin,
      locks,
      BroadcastChannelImpl,
      accountId,
      onStatus
    });
    if (!canProceed) {
      return {status: 'blocked', switched: false};
    }
  }
  const response = await fetchImpl('/api/lms/studio-view', {
    method: 'PUT',
    credentials: 'same-origin',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({view})
  });
  if (!response.ok) throw new Error('Could not save your mode. Please try again.');
  if (shouldReuseStudioTab) {
    await openStudioTab(destination, {
      win: activeWin,
      locks,
      BroadcastChannelImpl,
      accountId,
      allowSameTabFallback,
      onStatus
    });
    return {status: 'switched', switched: true};
  }
  activeWin?.location?.assign?.(destination);
  return {status: 'navigated', switched: true};
}

export function mountAccountMenu(host, {onSignOut = signOutAccount, actions = [], onSwitchMode = null, onStatus = null, accountId = null, getAccountId = null} = {}) {
  const doc = host.ownerDocument;
  doc.defaultView?.navigator?.serviceWorker?.register?.('/help-offline-sw.js', {
    scope: '/help',
    updateViaCache: 'none',
    type: 'module'
  })?.catch?.(() => {});
  if (!doc.querySelector('link[data-clipresponse-account-menu]')) {
    const link = doc.createElement('link');
    link.rel = 'stylesheet';
    link.href = new URL('./account-menu.css', import.meta.url).href;
    link.dataset.clipresponseAccountMenu = '';
    doc.head.append(link);
  }
  host.hidden = true;
  host.classList.add('account-menu-host');
  const menu = doc.createElement('details');
  menu.className = 'account-menu';
  const summary = doc.createElement('summary');
  summary.setAttribute('aria-label', 'Account options');
  const prototypeTooltip = () => {
    const {prototypeCommit, prototypeDeployed} = doc.body?.dataset || {};
    return prototypeCommit && prototypeDeployed
      ? `PROTOTYPE — Experimental site · Commit ${prototypeCommit} · Deployed ${prototypeDeployed}`
      : '';
  };
  const syncPrototypeTooltip = () => {
    const tip = prototypeTooltip();
    if (tip) summary.title = tip;
    else {
      summary.title = '';
      summary.removeAttribute?.('title');
    }
  };
  syncPrototypeTooltip();
  const panel = doc.createElement('div');
  panel.className = 'account-menu-panel';
  const identity = doc.createElement('div');
  identity.className = 'account-menu-identity';
  const logout = doc.createElement('button');
  logout.type = 'button';
  logout.textContent = 'Sign out';
  logout.className = 'account-menu-signout';
  panel.append(identity);
  const mode = doc.createElement('button');
  mode.type='button';mode.hidden=true;mode.setAttribute('data-testid','switch-account-role');
  let nextMode;
  mode.addEventListener('click',async()=>{
    if(mode.disabled)return;
    mode.disabled=true;menu.open=false;
    try{
      if(typeof onSwitchMode==='function'){
        await onSwitchMode(nextMode);
      }else{
        const resolvedAccount=(typeof getAccountId==='function'?getAccountId():accountId)??activeUser?.id??activeUser?.userId??null;
        await persistAccountMode(nextMode,{
          destination:'/studio?'+new URLSearchParams({view:nextMode}),
          accountId:resolvedAccount,
          reuseStudioTab:true,
          onStatus,
          win:doc.defaultView||globalThis.window
        });
      }
    }catch(error){
      const msg=error.message||'Could not switch modes.';
      if(typeof onStatus==='function')onStatus(msg,{status:'error',isError:true,focused:false,sameTarget:false});
      else doc.defaultView?.alert(msg);
    }finally{mode.disabled=false;}
  });
  panel.append(mode);
  let activeUser=null,activeTeacher=false;
  const defaults=doc.createElement('button');
  defaults.type='button';defaults.hidden=true;defaults.className='account-submission-defaults';defaults.setAttribute('aria-haspopup','dialog');
  defaults.addEventListener('click',()=>{
    close();
    openSubmissionSettingsDialog({universal:true,timezone:activeUser?.default_schedule_timezone||'',deadline:activeUser?.default_submission_deadline_time||'',onSave:async(zone,time)=>{
      const saved=await saveSubmissionDefaults(zone,time);
      Object.assign(activeUser,saved);defaults.textContent=defaultSubmissionLabel(activeUser);
      doc.dispatchEvent(new CustomEvent('submission-defaults-changed',{detail:saved}));
    }});
  });
  panel.append(defaults);
  const actionButtons = [];
  for (const {label, onClick, visible} of actions) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', () => {menu.open = false; onClick();});
    panel.append(button);
    actionButtons.push({button,visible});
  }
  const help = doc.createElement('button');
  help.type = 'button';
  help.textContent = 'Help & Documentation';
  help.className = 'account-menu-help';
  help.dataset.testid = 'account-help';
  help.addEventListener('click', () => {
    close();
    const target = '/help?role=' + (activeTeacher ? 'teacher' : 'student');
    (doc.defaultView || globalThis.window)?.open?.(target, '_blank', 'noopener');
  });
  panel.append(help);
  panel.append(logout);
  menu.append(summary, panel);
  host.replaceChildren(menu);
  const updateDefaults=event=>{if(activeUser){Object.assign(activeUser,event.detail);defaults.textContent=defaultSubmissionLabel(activeUser);}};
  doc.addEventListener('submission-defaults-changed',updateDefaults);
  const close = () => {menu.open = false;};
  const outside = event => {if (!menu.contains(event.target)) close();};
  const escape = event => {
    if (event.key !== 'Escape' || !menu.open) return;
    event.preventDefault();
    event.stopPropagation();
    close();
    summary.focus();
  };
  doc.addEventListener('click', outside);
  menu.addEventListener('keydown', escape);
  logout.addEventListener('click', async () => {
    logout.disabled = true;
    try {await onSignOut(); close();}
    catch (error) {doc.defaultView.alert(error.message || 'Could not sign out. Please try again.');}
    finally {logout.disabled = false;}
  });
  return {
    setUser(user,{teacher=false,allowModeSwitch=true}={}) {
      activeUser=user;
      activeTeacher=Boolean(teacher);
      for(const {button,visible} of actionButtons)button.hidden=!!visible&&!visible(user);
      nextMode=teacher?'participating':'teaching';
      mode.hidden=!user||!allowModeSwitch;
      mode.textContent=teacher?'Switch to Student mode':'Switch to Teacher mode';
      defaults.hidden=!(user&&teacher&&Object.hasOwn(user,'default_schedule_timezone'));
      defaults.textContent=defaultSubmissionLabel(user);
      host.hidden = !user;
      if (!user) {close(); summary.textContent = identity.textContent = ''; summary.setAttribute('aria-label', 'Account options'); summary.title = ''; summary.removeAttribute?.('title'); return;}
      const account = accountIdentity(user);
      summary.textContent = account.initials;
      summary.setAttribute('aria-label', account.initials ? account.initials + ' · Account options' : 'Account options');
      syncPrototypeTooltip();
      identity.textContent = account.label;
    },
    close,
    destroy() {doc.removeEventListener('submission-defaults-changed',updateDefaults);doc.removeEventListener('click', outside); host.replaceChildren(); host.hidden = true;}
  };
}

