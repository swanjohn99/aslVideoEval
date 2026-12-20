import {readFile} from 'node:fs/promises';

const PROTOTYPE_ORIGIN = 'https://clipresponse-prototype.michelle-boruah.workers.dev';

export async function renderLoginArtifact(payload) {
  if (!payload || !Number.isFinite(payload.expiresAt) || !Array.isArray(payload.accounts) || payload.accounts.length !== 4) {
    throw Error('Prototype login artifact requires four accounts and a numeric expiration.');
  }
  for (const account of payload.accounts) {
    const url = new URL(account?.url || '');
    if (typeof account?.name !== 'string' || !account.name.trim() || url.origin !== PROTOTYPE_ORIGIN ||
        url.pathname !== '/prototype-login' || url.search || !/^#[a-f0-9]{64}$/.test(url.hash)) {
      throw Error('Prototype login artifact contains an invalid destination link.');
    }
  }
  const serialized = JSON.stringify(payload).replace(/</g, '\\u003c');
  const template = await readFile(new URL('./templates/prototype-logins.html', import.meta.url), 'utf8');
  const client = await readFile(new URL('./prototype-artifact-client.js', import.meta.url), 'utf8');
  return template.replace('LOGIN_PAYLOAD', () => serialized).replace('/* ARTIFACT_CLIENT */', () => client);
}
