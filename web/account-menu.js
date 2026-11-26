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

export async function signOutAccount() {
  const response = await fetch('/api/auth/logout', {method:'POST', credentials:'same-origin'});
  if (!response.ok) throw new Error('Could not sign out. Please try again.');
  location.assign('/login');
}

export function mountAccountMenu(host, {onSignOut = signOutAccount, actions = []} = {}) {
  const doc = host.ownerDocument;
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
  const panel = doc.createElement('div');
  panel.className = 'account-menu-panel';
  const identity = doc.createElement('div');
  identity.className = 'account-menu-identity';
  const logout = doc.createElement('button');
  logout.type = 'button';
  logout.textContent = 'Sign out';
  logout.className = 'account-menu-signout';
  panel.append(identity);
  for (const {label, onClick} of actions) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', () => {menu.open = false; onClick();});
    panel.append(button);
  }
  panel.append(logout);
  menu.append(summary, panel);
  host.replaceChildren(menu);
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
    setUser(user) {
      host.hidden = !user;
      if (!user) {close(); summary.textContent = identity.textContent = ''; return;}
      const account = accountIdentity(user);
      summary.textContent = account.initials;
      identity.textContent = account.label;
    },
    close,
    destroy() {doc.removeEventListener('click', outside); host.replaceChildren(); host.hidden = true;}
  };
}
