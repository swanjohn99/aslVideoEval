import {STAGING_TEST_AUTH_ORIGIN as origin} from '../../../cloudflare/staging-test-auth.js';
import browserLaunch from '../../../scripts/browser-launch.cjs';

const {getSlowMo, isDebugMode, isHeadless, launchBrowser} = browserLaunch;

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

export function resolveStagingLaunch(args = process.argv.slice(2), env = process.env) {
  const mode = browserMode(args);
  const childEnv = {...env};
  const hasCliFlag = args.length > 0;
  if (hasCliFlag && childEnv.HEADED === undefined) {
    childEnv.HEADED = '1';
  }
  if (args.includes('--debug') && childEnv.PWDEBUG === undefined) {
    childEnv.PWDEBUG = '1';
  }
  const slowMo = childEnv.BROWSER_SLOW_MO !== undefined ? getSlowMo(childEnv) : mode.launch.slowMo;
  const debug = args.includes('--debug') || isDebugMode(childEnv);
  isHeadless(childEnv);
  return {
    env: childEnv,
    options: slowMo > 0 ? {slowMo} : {},
    debug,
  };
}

export function launchStagingBrowser(engine, args = process.argv.slice(2), env = process.env) {
  const resolved = resolveStagingLaunch(args, env);
  return {
    debug: resolved.debug,
    browserPromise: launchBrowser(engine, resolved.options, resolved.env),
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
