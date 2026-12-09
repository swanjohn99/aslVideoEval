import {getAccountStatus} from './submission-settings.js';

const $ = id => document.getElementById(id);
let status;

function authMessage(text, error = false) {
  const node = $('auth-message');
  node.textContent = text || '';
  node.classList.toggle('error', Boolean(error));
}

function showAuth() {
  $('auth').hidden = false;
  document.body.classList.add('landing-mode');
  $('landing-nav').hidden = false;
  const next = new URLSearchParams(location.search).get('next');
  for (const provider of ['google', 'microsoft']) {
    const target = '/api/auth/' + provider + '/start';
    $(provider + '-sign-in').href = next ? target + '?' + new URLSearchParams({next}) : target;
  }
  $('google-sign-in').hidden = !status?.google_configured;
  $('microsoft-sign-in').hidden = !status?.microsoft_configured;
  if (!status?.google_configured && !status?.microsoft_configured) {
    authMessage('Sign-in is not configured yet. Please check back soon.');
  }
}

async function boot() {
  status = await getAccountStatus();
  if (!status.user) {
    showAuth();
    if (['google_cancelled', 'microsoft_cancelled'].includes(new URLSearchParams(location.search).get('error'))) {
      authMessage('Sign-in was cancelled. You can try again.');
    }
    return;
  }
  location.replace('/studio');
}

// The public portal may be served at an application URL by older Workers.
// Only authenticated application controllers need lifecycle verification.
void boot()
  .catch(error => { showAuth(); authMessage(error.message, true); });
