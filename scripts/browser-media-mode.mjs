export const VALID_MEDIA_MODES = Object.freeze(['upload', 'record', 'camera']);

const CI_ENV_KEYS = Object.freeze([
  'CI', 'GITHUB_ACTIONS', 'GITLAB_CI', 'BUILDKITE', 'CIRCLECI', 'TF_BUILD', 'JENKINS_URL',
]);
const REMOTE_WORKSPACE_KEYS = Object.freeze(['CODESPACES', 'CLOUD_SHELL', 'DEVPOD']);
const FAKE_MEDIA_FLAGS = Object.freeze([
  '--use-fake-device-for-media-stream',
  '--use-fake-ui-for-media-stream',
]);

function isTruthyEnv(value) {
  return value !== undefined && value !== '' && value !== '0' && String(value).toLowerCase() !== 'false';
}

export function parseMediaMode(raw) {
  if (!VALID_MEDIA_MODES.includes(raw)) {
    throw new Error('Invalid --media value "' + raw + '". Expected one of: ' + VALID_MEDIA_MODES.join(', ') + '.');
  }
  return raw;
}

export function resolveMediaMode(env = process.env) {
  if (env.CLIPRESPONSE_MEDIA_MODE === undefined || env.CLIPRESPONSE_MEDIA_MODE === '') return 'upload';
  return parseMediaMode(env.CLIPRESPONSE_MEDIA_MODE);
}

export function assertMediaModeAllowed({mode, target = 'local', headless = true, env = process.env, io} = {}) {
  const resolvedMode = parseMediaMode(mode);
  if ((resolvedMode === 'record' || resolvedMode === 'camera') && target !== 'local') {
    throw new Error('--media=' + resolvedMode + ' only supports --target=local and cannot run against --target=' + target + '.');
  }
  if (resolvedMode !== 'camera') return resolvedMode;

  const ciKey = CI_ENV_KEYS.find(key => isTruthyEnv(env[key]));
  if (ciKey) {
    throw new Error('--media=camera is forbidden in CI (' + ciKey + '=' + env[ciKey] + '). Use --media=record for simulated capture.');
  }
  const remoteKey = REMOTE_WORKSPACE_KEYS.find(key => isTruthyEnv(env[key]));
  if (remoteKey) {
    throw new Error('--media=camera is forbidden in remote/cloud workspace (' + remoteKey + '=' + env[remoteKey] + ').');
  }
  const stdinIsTTY = io ? Boolean(io.stdinIsTTY) : Boolean(process.stdin?.isTTY);
  const stdoutIsTTY = io ? Boolean(io.stdoutIsTTY) : Boolean(process.stdout?.isTTY);
  if (!stdinIsTTY && !stdoutIsTTY) {
    throw new Error('--media=camera requires an interactive local terminal (no TTY detected).');
  }
  if (headless) {
    throw new Error('--media=camera requires a visible browser (--headed or --debug).');
  }
  return resolvedMode;
}

export function mediaBrowserLaunchConfig(env = process.env) {
  const mode = resolveMediaMode(env);
  if (mode === 'record') {
    return {
      mode,
      launchArgs: [...FAKE_MEDIA_FLAGS],
      contextPermissions: ['camera', 'microphone'],
      promptTimeoutMs: 15000,
      allowVisualScreenshots: !isTruthyEnv(env.CLIPRESPONSE_DISABLE_VISUAL_SCREENSHOTS),
    };
  }
  if (mode === 'camera') {
    // Physical camera mode: strictly no fake-device/fake-ui flags, no auto-granted
    // permissions, and no persistent visual screenshot capture of live webcam frames.
    return {
      mode,
      launchArgs: [],
      contextPermissions: [],
      promptTimeoutMs: 60000,
      allowVisualScreenshots: false,
    };
  }
  return {
    mode: 'upload',
    launchArgs: [],
    contextPermissions: [],
    promptTimeoutMs: 15000,
    allowVisualScreenshots: !isTruthyEnv(env.CLIPRESPONSE_DISABLE_VISUAL_SCREENSHOTS),
  };
}
