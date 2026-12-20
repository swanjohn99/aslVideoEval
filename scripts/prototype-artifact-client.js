const error = document.getElementById('error');
const unlocked = document.getElementById('unlocked');
try {
  const payload = JSON.parse(document.getElementById('login-payload').textContent);
  if (!Number.isFinite(payload.expiresAt) || payload.expiresAt <= Date.now()) throw Error('expired');
  if (!Array.isArray(payload.accounts) || payload.accounts.length !== 4) throw Error('invalid');
  for (const account of payload.accounts) {
    const url = new URL(account.url);
    if (typeof account.name !== 'string' || url.origin !== 'https://clipresponse-prototype.michelle-boruah.workers.dev' ||
        url.pathname !== '/prototype-login' || url.search || !/^#[a-f0-9]{64}$/.test(url.hash)) throw Error('invalid');
  }
  const links = document.createDocumentFragment();
  for (const account of payload.accounts) {
    const item = document.getElementById('account-template').content.cloneNode(true);
    const link = item.querySelector('a');
    link.textContent = 'Sign in as ' + account.name;
    link.href = account.url;
    links.append(item);
  }
  document.getElementById('accounts').replaceChildren(links);
  document.getElementById('expiry').textContent = 'Links expire: ' + new Date(payload.expiresAt).toLocaleString();
  unlocked.hidden = false;
  document.querySelector('#accounts a').focus();
} catch (failure) {
  error.textContent = failure.message === 'expired'
    ? 'These links have expired. Run the GitHub workflow again.'
    : 'Could not read this file. Download a fresh artifact from GitHub Actions.';
  error.hidden = false;
}
