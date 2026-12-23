import {readFileSync} from 'node:fs';
import {PROTOTYPE_LOGIN_ORIGIN as origin} from '../../../cloudflare/prototype-login.js';

export {origin};

const LOGIN_HASH_PATTERN = /^#[a-f0-9]{64}$/;
const EXPECTED_STUDIO_VIEW = Object.freeze({
  teacher: 'teaching',
  student: 'participating',
});
const ARTIFACT_ACCOUNT_NAME = Object.freeze({
  teacher: 'Teacher',
  student: 'Student 1',
});

export function redactPrototypeSecrets(value, knownTokens = []) {
  let text = value instanceof Error ? value.message : String(value ?? '');
  text = text.replace(/(\/prototype-login)#([a-f0-9]{64})/gi, '$1#[redacted]');
  text = text.replace(/#([a-f0-9]{64})/gi, '#[redacted]');
  for (const token of knownTokens) {
    if (token && typeof token === 'string' && token.length >= 16) {
      text = text.replaceAll(token, '[redacted]');
    }
  }
  return text;
}

export function validatePrototypeLoginUrl(rawUrl, role, expectedOrigin = origin) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new Error('Missing prototype login URL for ' + role + '.');
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid prototype login URL format for ' + role + '.');
  }
  if (parsed.origin !== expectedOrigin || parsed.pathname !== '/prototype-login' || parsed.search) {
    throw new Error('Prototype login URL for ' + role + ' must target ' + expectedOrigin + '/prototype-login with no query string.');
  }
  if (!LOGIN_HASH_PATTERN.test(parsed.hash)) {
    throw new Error('Prototype login URL for ' + role + ' is missing a valid 64-hex token fragment.');
  }
  return parsed.href;
}

export function parsePrototypeLoginsHtml(html, {now = Date.now(), expectedOrigin = origin} = {}) {
  if (typeof html !== 'string' || !html.trim()) {
    throw new Error('Prototype logins HTML file is empty.');
  }
  const match = html.match(/<script\s+id=["']login-payload["']\s+type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/i);
  if (!match) {
    throw new Error('Could not find login-payload JSON in prototype logins HTML file.');
  }
  let payload;
  try {
    payload = JSON.parse(match[1]);
  } catch {
    throw new Error('Could not parse login-payload JSON in prototype logins HTML file.');
  }
  if (!Number.isFinite(payload?.expiresAt)) {
    throw new Error('Prototype logins HTML file has an invalid expiration timestamp.');
  }
  if (payload.expiresAt <= now) {
    throw new Error('Prototype login links in the HTML file have expired. Generate a fresh artifact from GitHub Actions.');
  }
  if (!Array.isArray(payload.accounts) || !payload.accounts.length) {
    throw new Error('Prototype logins HTML file contains no accounts.');
  }
  const result = {};
  for (const [role, displayName] of Object.entries(ARTIFACT_ACCOUNT_NAME)) {
    const account = payload.accounts.find(entry => entry?.name === displayName);
    if (!account) {
      throw new Error('Prototype logins HTML file is missing account "' + displayName + '" for role ' + role + '.');
    }
    result[role] = validatePrototypeLoginUrl(account.url, role, expectedOrigin);
  }
  return result;
}

export function resolvePrototypeLoginUrls(env = process.env, options = {}) {
  const read = options.readFile ?? (filePath => readFileSync(filePath, 'utf8'));
  const expectedOrigin = options.expectedOrigin ?? origin;
  const teacherEnv = env.PROTOTYPE_TEACHER_LOGIN_URL?.trim();
  const studentEnv = env.PROTOTYPE_STUDENT_LOGIN_URL?.trim();
  const filePath = env.PROTOTYPE_LOGINS_FILE?.trim();

  let fromFile = {};
  if (filePath && (!teacherEnv || !studentEnv)) {
    let html;
    try {
      html = read(filePath);
    } catch {
      throw new Error('Could not read PROTOTYPE_LOGINS_FILE at "' + filePath + '".');
    }
    fromFile = parsePrototypeLoginsHtml(html, {now: options.now, expectedOrigin});
  }

  const teacher = teacherEnv || fromFile.teacher;
  const student = studentEnv || fromFile.student;
  if (!teacher || !student) {
    throw new Error(
      'Set PROTOTYPE_TEACHER_LOGIN_URL and PROTOTYPE_STUDENT_LOGIN_URL, or set PROTOTYPE_LOGINS_FILE to a downloaded prototype-logins.html artifact.'
    );
  }
  return {
    teacher: validatePrototypeLoginUrl(teacher, 'teacher', expectedOrigin),
    student: validatePrototypeLoginUrl(student, 'student', expectedOrigin),
  };
}

function sanitizeCaughtError(error, rawToken) {
  const message = redactPrototypeSecrets(error, [rawToken]);
  if (error instanceof Error) {
    error.message = message;
    if (typeof error.stack === 'string') {
      error.stack = redactPrototypeSecrets(error.stack, [rawToken]);
    }
    return error;
  }
  return new Error(message);
}

export async function logoutPrototype(context, targetOrigin = origin) {
  await context.request.post(targetOrigin + '/api/auth/logout', {maxRedirects: 0});
}

export async function authenticatePrototype(context, role, loginUrl, options = {}) {
  const targetOrigin = options.expectedOrigin ?? origin;
  if (!Object.hasOwn(EXPECTED_STUDIO_VIEW, role)) {
    throw new Error('Expected prototype role "teacher" or "student".');
  }
  const validatedUrl = validatePrototypeLoginUrl(loginUrl, role, targetOrigin);
  const rawToken = new URL(validatedUrl).hash.slice(1);
  const expectedView = EXPECTED_STUDIO_VIEW[role];
  const page = await context.newPage();
  try {
    await page.goto(validatedUrl);
    if (page.url() !== targetOrigin + '/prototype-login') {
      throw new Error('Prototype login page did not strip the URL token fragment for ' + role + '.');
    }
    const button = page.getByRole('button', {name: 'Sign in to Prototype'});
    await button.waitFor({state: 'visible'});
    if (await button.isDisabled()) {
      throw new Error('Prototype sign-in button was disabled for ' + role + ' (missing or invalid token).');
    }
    const responsePromise = page.waitForResponse(res => new URL(res.url()).pathname === '/api/auth/prototype-login');
    await button.click();
    const loginResponse = await responsePromise;
    if (loginResponse.status() !== 200) {
      const hint = loginResponse.status() === 401 ? ' (link may be expired or already used)' : '';
      throw new Error(role + ' prototype authentication failed (HTTP ' + loginResponse.status() + ')' + hint + '.');
    }
    const statusResponse = await context.request.get(targetOrigin + '/api/auth/status', {maxRedirects: 0});
    if (statusResponse.status() !== 200) {
      throw new Error('Prototype auth status check failed for ' + role + ' (HTTP ' + statusResponse.status() + ').');
    }
    const {user} = await statusResponse.json();
    if (!user?.id) {
      throw new Error('Prototype authentication did not return a user for ' + role + '.');
    }
    if (user.studio_view !== expectedView) {
      await logoutPrototype(context, targetOrigin).catch(() => {});
      throw new Error(
        'Prototype ' + role + ' account has studio_view="' + String(user.studio_view) + '" instead of expected "' + expectedView + '".'
      );
    }
    return user;
  } catch (error) {
    throw sanitizeCaughtError(error, rawToken);
  } finally {
    await page.close().catch(() => {});
  }
}
