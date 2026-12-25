const DEFAULT_LOCAL_DEV_ORIGIN = 'http://127.0.0.1:8787';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const EXPECTED_STUDIO_VIEW = Object.freeze({
  teacher: 'teaching',
  student: 'participating',
});

export function resolveLocalDevOrigin(env = process.env) {
  const raw = env.LOCAL_DEV_ORIGIN?.trim() || DEFAULT_LOCAL_DEV_ORIGIN;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('Invalid LOCAL_DEV_ORIGIN URL.');
  }
  if (parsed.protocol !== 'http:' || !LOOPBACK_HOSTS.has(parsed.hostname)) {
    throw new Error('LOCAL_DEV_ORIGIN must use http:// on a loopback host (127.0.0.1, localhost, or ::1).');
  }
  if (parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw new Error('LOCAL_DEV_ORIGIN must be a bare loopback origin with no path, query, credentials, or fragment.');
  }
  return parsed.origin;
}

export async function logoutLocalDev(context, targetOrigin = resolveLocalDevOrigin()) {
  await context.request.post(targetOrigin + '/__dev/logout', {maxRedirects: 0});
}

export async function authenticateLocalDev(context, role, targetOrigin = resolveLocalDevOrigin()) {
  if (!Object.hasOwn(EXPECTED_STUDIO_VIEW, role)) {
    throw new Error('Expected local dev role "teacher" or "student".');
  }
  const expectedView = EXPECTED_STUDIO_VIEW[role];
  const loginResponse = await context.request.get(targetOrigin + '/__dev/login?as=' + encodeURIComponent(role), {
    maxRedirects: 0,
  });
  if (loginResponse.status() < 300 || loginResponse.status() >= 400) {
    throw new Error(role + ' local dev authentication failed (HTTP ' + loginResponse.status() + ').');
  }
  const statusResponse = await context.request.get(targetOrigin + '/api/auth/status', {maxRedirects: 0});
  if (statusResponse.status() !== 200) {
    throw new Error('Local dev auth status check failed for ' + role + ' (HTTP ' + statusResponse.status() + ').');
  }
  const {user} = await statusResponse.json();
  if (!user?.id) {
    throw new Error('Local dev authentication did not return a user for ' + role + '.');
  }
  if (user.studio_view !== expectedView) {
    await logoutLocalDev(context, targetOrigin).catch(() => {});
    throw new Error(
      'Local dev ' + role + ' account has studio_view="' + String(user.studio_view) + '" instead of expected "' + expectedView + '".'
    );
  }
  return user;
}
