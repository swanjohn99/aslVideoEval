import {STAGING_TEST_AUTH_ORIGIN as origin} from '../../../cloudflare/staging-test-auth.js';

export {origin};

export function stagingSecret(env = process.env) {
  const secret = env.STAGING_TEST_AUTH_SECRET?.trim();
  if (!secret || secret.length < 32) {
    throw new Error('Set STAGING_TEST_AUTH_SECRET to the configured staging secret.');
  }
  return secret;
}

export function browserMode(args = process.argv.slice(2)) {
  if (args.length > 1 || args.some(arg => !['--headed', '--debug'].includes(arg))) {
    throw new Error('Expected no flag, --headed, or --debug.');
  }
  return {
    launch: {headless: args.length === 0, slowMo: args.length === 0 ? 0 : 250},
    debug: args.includes('--debug'),
  };
}

export async function authenticateStaging(context, role, secret) {
  if (!['teacher', 'student'].includes(role)) {
    throw new Error('Expected a preconfigured staging teacher or student.');
  }
  const response = await context.request.post(origin + '/api/auth/test-session', {
    headers: {Authorization: 'Bearer ' + secret},
    data: {user: role},
    maxRedirects: 0,
  });
  if (response.status() !== 200) {
    throw new Error(role + ' staging authentication failed (HTTP ' + response.status() + ').');
  }
  const {user} = await response.json();
  if (!user?.id) throw new Error('Staging authentication did not return a user.');
  return user;
}

export async function logoutStaging(context) {
  await context.request.post(origin + '/api/auth/logout', {maxRedirects: 0});
}
